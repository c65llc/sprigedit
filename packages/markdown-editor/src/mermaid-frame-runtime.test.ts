import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  renderDiagram,
  startMermaidFrame,
  MERMAID_RENDER,
  MERMAID_RESULT,
  MERMAID_READY,
  type MermaidApi,
} from './mermaid-frame-runtime';
import type { MermaidThemeConfig } from './mermaid-theme';

// The default lazy loader (`import('./mermaid-loader')`) is exercised via this
// mock so the real 3 MB mermaid never loads under jsdom.
const mockMermaid: MermaidApi = {
  initialize: vi.fn(),
  render: vi.fn((_id: string, _src: string) => Promise.resolve({ svg: '<svg data-from="mock"></svg>' })),
};
vi.mock('./mermaid-loader', () => ({ loadMermaid: () => Promise.resolve(mockMermaid) }));

const theme: MermaidThemeConfig = {
  theme: 'base',
  darkMode: true,
  fontFamily: 'Iowan',
  themeVariables: { primaryColor: '#abc' },
};

/** A fake mermaid whose render resolves to `svg` (or rejects with `throwErr`). */
const fakeMermaid = (svg: string, throwErr?: unknown): MermaidApi => ({
  initialize: vi.fn(),
  render: vi.fn((): Promise<{ svg: string }> =>
    // The test intentionally rejects with a non-Error in one case to exercise
    // renderDiagram's `String(err)` fallback.
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    throwErr !== undefined ? Promise.reject(throwErr) : Promise.resolve({ svg }),
  ),
});

describe('renderDiagram', () => {
  it('initializes mermaid on the base theme with the Daylight variables, then renders', async () => {
    const mermaid = fakeMermaid('<svg id="ok"></svg>');
    const outcome = await renderDiagram(mermaid, 'flowchart LR\n A-->B', theme);
    expect(outcome).toEqual({ ok: true, svg: '<svg id="ok"></svg>' });
    expect(mermaid.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'base',
        darkMode: true,
        fontFamily: 'Iowan',
        themeVariables: { primaryColor: '#abc' },
      }),
    );
  });

  it('gives each render a unique element id', async () => {
    const mermaid = fakeMermaid('<svg/>');
    await renderDiagram(mermaid, 'a', theme);
    await renderDiagram(mermaid, 'b', theme);
    const calls = (mermaid.render as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0]![0]).not.toBe(calls[1]![0]);
  });

  it('degrades a parse error to a one-line message, never a throw', async () => {
    const outcome = await renderDiagram(fakeMermaid('', new Error('Parse error on line 2:\n  detail')), 'bad', theme);
    expect(outcome).toEqual({ ok: false, error: 'Parse error on line 2:' });
  });

  it('handles a non-Error throw', async () => {
    const outcome = await renderDiagram(fakeMermaid('', 'boom'), 'x', theme);
    expect(outcome).toEqual({ ok: false, error: 'boom' });
  });

  it('falls back to a friendly message for an empty error', async () => {
    const outcome = await renderDiagram(fakeMermaid('', new Error('   ')), 'x', theme);
    expect(outcome).toEqual({ ok: false, error: 'Could not render diagram' });
  });
});

/** An isolated fake frame window so message listeners never leak across tests
 * (the shared jsdom `window` would accumulate listeners from every call). */
interface FakeWin {
  win: Window;
  posted: unknown[];
  fire: (data: unknown) => void;
}

const makeFakeWin = (mount?: HTMLElement): FakeWin => {
  const listeners = new Set<(e: MessageEvent) => void>();
  const posted: unknown[] = [];
  const doc = mount ? mount.ownerDocument : document;
  const win = {
    document: doc,
    parent: { postMessage: (msg: unknown) => posted.push(msg) },
    addEventListener: (_type: string, fn: EventListenerOrEventListenerObject) =>
      listeners.add(fn as (e: MessageEvent) => void),
    removeEventListener: (_type: string, fn: EventListenerOrEventListenerObject) =>
      listeners.delete(fn as (e: MessageEvent) => void),
  } as unknown as Window;
  return { win, posted, fire: (data) => listeners.forEach((fn) => fn({ data } as MessageEvent)) };
};

const flush = async (): Promise<void> => {
  // A macrotask hop covers the dynamic `import('./mermaid-loader')` in the
  // default-loader path plus the render microtask chain.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
  await Promise.resolve();
};

describe('startMermaidFrame', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    mount = document.createElement('div');
    mount.id = 'au-mermaid-mount';
    document.body.replaceChildren(mount);
  });

  it('posts a ready ping on start', () => {
    const { win, posted } = makeFakeWin(mount);
    const stop = startMermaidFrame({ win, mount, loadMermaid: () => Promise.resolve(mockMermaid), measure: () => 0 });
    expect(posted).toContainEqual({ type: MERMAID_READY });
    stop();
  });

  it('renders a request and posts svg + measured height', async () => {
    const { win, posted, fire } = makeFakeWin(mount);
    const stop = startMermaidFrame({ win, mount, loadMermaid: () => Promise.resolve(mockMermaid), measure: () => 128 });
    fire({ type: MERMAID_RENDER, id: 'x1', source: 'flowchart', theme });
    await flush();
    expect(mount.innerHTML).toBe('<svg data-from="mock"></svg>');
    expect(posted).toContainEqual({
      type: MERMAID_RESULT,
      id: 'x1',
      ok: true,
      svg: '<svg data-from="mock"></svg>',
      height: 128,
    });
    stop();
  });

  it('posts an error result when rendering fails', async () => {
    const { win, posted, fire } = makeFakeWin(mount);
    const bad: MermaidApi = { initialize: vi.fn(), render: vi.fn(() => Promise.reject(new Error('nope'))) };
    const stop = startMermaidFrame({ win, mount, loadMermaid: () => Promise.resolve(bad), measure: () => 0 });
    fire({ type: MERMAID_RENDER, id: 'e1', source: 's', theme });
    await flush();
    expect(posted.find((m) => (m as { id?: string }).id === 'e1')).toMatchObject({
      type: MERMAID_RESULT,
      ok: false,
      error: 'nope',
    });
    stop();
  });

  it('posts an error result when the loader rejects', async () => {
    const { win, posted, fire } = makeFakeWin(mount);
    const stop = startMermaidFrame({
      win,
      mount,
      loadMermaid: () => Promise.reject(new Error('load failed')),
      measure: () => 0,
    });
    fire({ type: MERMAID_RENDER, id: 'l1', source: 's', theme });
    await flush();
    expect(posted.find((m) => (m as { id?: string }).id === 'l1')).toMatchObject({
      type: MERMAID_RESULT,
      ok: false,
      error: 'load failed',
    });
    stop();
  });

  it('ignores non-render messages', async () => {
    const { win, posted, fire } = makeFakeWin(mount);
    const stop = startMermaidFrame({ win, mount, loadMermaid: () => Promise.resolve(mockMermaid), measure: () => 0 });
    posted.length = 0;
    fire({ type: 'other' });
    fire(null);
    fire({ type: MERMAID_RENDER, id: 1, source: 's', theme });
    await flush();
    expect(posted).toHaveLength(0);
    stop();
  });

  it('rejects a malformed message with a null or array theme at the boundary', async () => {
    // `typeof null === 'object'`, so a `theme: null` (or an array) must be
    // rejected explicitly — otherwise it slips the guard and throws deeper
    // inside renderDiagram with a less direct error.
    const { win, posted, fire } = makeFakeWin(mount);
    const stop = startMermaidFrame({ win, mount, loadMermaid: () => Promise.resolve(mockMermaid), measure: () => 0 });
    posted.length = 0;
    fire({ type: MERMAID_RENDER, id: 'n1', source: 's', theme: null });
    fire({ type: MERMAID_RENDER, id: 'a1', source: 's', theme: [] });
    fire({ type: MERMAID_RENDER, id: 'm1', source: 42, theme });
    await flush();
    expect(mount.innerHTML).toBe('');
    expect(posted).toHaveLength(0);
    stop();
  });

  it('uses the default mount + measure + loader when omitted', async () => {
    // No mount/measure/loader → resolves #au-mermaid-mount, the layout measure,
    // and the mocked default loader (`import('./mermaid-loader')`).
    const { win, posted, fire } = makeFakeWin(mount);
    const stop = startMermaidFrame({ win });
    fire({ type: MERMAID_RENDER, id: 'd1', source: 's', theme });
    await flush();
    const result = posted.find((m) => (m as { id?: string }).id === 'd1') as { ok: boolean; height: number };
    expect(result.ok).toBe(true);
    expect(typeof result.height).toBe('number');
    expect(mount.innerHTML).toBe('<svg data-from="mock"></svg>');
    stop();
  });

  it('stops listening after dispose', async () => {
    const { win, posted, fire } = makeFakeWin(mount);
    const stop = startMermaidFrame({ win, mount, loadMermaid: () => Promise.resolve(mockMermaid), measure: () => 0 });
    stop();
    posted.length = 0;
    fire({ type: MERMAID_RENDER, id: 'z', source: 's', theme });
    await flush();
    expect(posted).toHaveLength(0);
  });
});
