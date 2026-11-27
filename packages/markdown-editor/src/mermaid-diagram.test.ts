import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  configureMermaidFrame,
  mermaidFrameUrl,
  enhanceMermaidBlocks,
  MermaidIsland,
  MAX_MERMAID_HEIGHT_PX,
  MAX_MERMAID_ISLANDS,
  MAX_MERMAID_SOURCE_BYTES,
} from './mermaid-diagram';
import { MERMAID_READY, MERMAID_RESULT, type MermaidResultMessage } from './mermaid-frame-runtime';

const FRAME = '/edit/mermaid-frame.html';

/** A rendered ` ```mermaid ` fence, as markdown-it emits it. */
const mermaidBlock = (source: string): HTMLElement => {
  const root = document.createElement('div');
  root.innerHTML = `<pre><code class="language-mermaid">${source}</code></pre>`;
  return root;
};

afterEach(() => {
  configureMermaidFrame(null);
  document.body.replaceChildren();
});

describe('configureMermaidFrame', () => {
  it('round-trips the frame url and defaults to null', () => {
    expect(mermaidFrameUrl()).toBeNull();
    configureMermaidFrame(FRAME);
    expect(mermaidFrameUrl()).toBe(FRAME);
    configureMermaidFrame(null);
    expect(mermaidFrameUrl()).toBeNull();
  });
});

describe('enhanceMermaidBlocks', () => {
  it('is a no-op until an app configures a frame url', () => {
    const root = mermaidBlock('flowchart LR\n A-->B');
    enhanceMermaidBlocks(root);
    expect(root.querySelector('pre > code.language-mermaid')).not.toBeNull();
    expect(root.querySelector('.au-mermaid')).toBeNull();
  });

  it('replaces a mermaid fence with a diagram island carrying the source', () => {
    configureMermaidFrame(FRAME);
    const root = mermaidBlock('flowchart LR\n A-->B');
    document.body.append(root);
    enhanceMermaidBlocks(root);
    const island = root.querySelector<HTMLElement>('.au-mermaid');
    expect(island).not.toBeNull();
    expect(island?.dataset.mermaidSource).toBe('flowchart LR\n A-->B');
    const iframe = island?.querySelector('iframe');
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe?.getAttribute('src')).toBe(FRAME);
    expect(root.querySelector('pre > code.language-mermaid')).toBeNull();
  });

  it('leaves non-mermaid code fences untouched', () => {
    configureMermaidFrame(FRAME);
    const root = document.createElement('div');
    root.innerHTML = `<pre><code class="language-rust">fn main(){}</code></pre>`;
    enhanceMermaidBlocks(root);
    expect(root.querySelector('.au-mermaid')).toBeNull();
    expect(root.querySelector('code.language-rust')).not.toBeNull();
  });

  it('is idempotent (an already-enhanced tree is not re-processed)', () => {
    configureMermaidFrame(FRAME);
    const root = mermaidBlock('graph TD; A-->B');
    document.body.append(root);
    enhanceMermaidBlocks(root);
    const first = root.querySelector('.au-mermaid');
    enhanceMermaidBlocks(root);
    expect(root.querySelectorAll('.au-mermaid')).toHaveLength(1);
    expect(root.querySelector('.au-mermaid')).toBe(first);
  });

  it('leaves an oversized diagram as readable source', () => {
    configureMermaidFrame(FRAME);
    const source = `flowchart LR\n${'A'.repeat(MAX_MERMAID_SOURCE_BYTES)}`;
    const root = mermaidBlock(source);
    enhanceMermaidBlocks(root);
    expect(root.querySelector('.au-mermaid')).toBeNull();
    expect(root.querySelector('code.language-mermaid')?.textContent).toBe(source);
  });

  it('limits the number of live diagram islands in one rendered tree', () => {
    configureMermaidFrame(FRAME);
    const root = document.createElement('div');
    for (let index = 0; index < MAX_MERMAID_ISLANDS + 2; index += 1) {
      // Rich mode enhances each CodeMirror block while its root is detached.
      // The budget therefore has to span calls, not merely query one subtree.
      const block = mermaidBlock(`flowchart LR\n A${index}-->B${index}`);
      enhanceMermaidBlocks(block);
      root.append(block);
    }
    document.body.append(root);
    expect(root.querySelectorAll('.au-mermaid')).toHaveLength(MAX_MERMAID_ISLANDS);
    expect(root.querySelectorAll('pre > code.language-mermaid')).toHaveLength(2);
  });
});

describe('MermaidIsland', () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
  });

  const mounted = (source = 'flowchart LR\n A-->B'): MermaidIsland => {
    const island = new MermaidIsland(container, source, FRAME);
    island.mount();
    return island;
  };

  it('builds a sandboxed iframe + a status overlay', () => {
    const island = mounted();
    expect(container.classList.contains('au-mermaid')).toBe(true);
    expect(container.dataset.auMermaid).toBe('true');
    expect(island.iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(island.iframe.getAttribute('scrolling')).toBe('no');
    expect(container.querySelector('.au-mermaid-status')?.textContent).toBe('Rendering diagram…');
  });

  it('builds a render request with the source + a base-theme config', () => {
    const island = mounted('sequenceDiagram\n A->>B: hi');
    const req = island.buildRequest();
    expect(req.id).toBe(island.id);
    expect(req.source).toBe('sequenceDiagram\n A->>B: hi');
    expect(req.theme.theme).toBe('base');
  });

  it('sizes the iframe to the diagram on a successful result', () => {
    const island = mounted();
    island.applyResult({ type: MERMAID_RESULT, id: island.id, ok: true, svg: '<svg/>', height: 220 });
    expect(island.iframe.style.height).toBe('220px');
    const status = container.querySelector<HTMLElement>('.au-mermaid-status');
    expect(status?.hidden).toBe(true);
    expect(container.classList.contains('au-mermaid-error')).toBe(false);
  });

  it('does not set a height when the measured height is zero', () => {
    const island = mounted();
    island.applyResult({ type: MERMAID_RESULT, id: island.id, ok: true, svg: '<svg/>', height: 0 });
    expect(island.iframe.style.height).toBe('');
  });

  it('caps a successful diagram height and ignores non-finite measurements', () => {
    const island = mounted();
    island.applyResult({
      type: MERMAID_RESULT,
      id: island.id,
      ok: true,
      svg: '<svg/>',
      height: MAX_MERMAID_HEIGHT_PX + 500,
    });
    expect(island.iframe.style.height).toBe(`${MAX_MERMAID_HEIGHT_PX}px`);

    island.iframe.style.height = '';
    island.applyResult({ type: MERMAID_RESULT, id: island.id, ok: true, svg: '<svg/>', height: Number.NaN });
    expect(island.iframe.style.height).toBe('');
  });

  it('shows a calm error message on a parse failure', () => {
    const island = mounted();
    island.applyResult({ type: MERMAID_RESULT, id: island.id, ok: false, error: 'Parse error on line 1' });
    expect(container.classList.contains('au-mermaid-error')).toBe(true);
    const status = container.querySelector<HTMLElement>('.au-mermaid-status');
    expect(status?.hidden).toBe(false);
    expect(status?.textContent).toBe('Parse error on line 1');
  });

  it('falls back to a default message when the error text is missing', () => {
    const island = mounted();
    island.applyResult({ type: MERMAID_RESULT, id: island.id, ok: false });
    expect(container.querySelector('.au-mermaid-status')?.textContent).toBe('Could not render diagram');
  });

  it('re-posts the request when the frame signals ready', () => {
    const island = mounted();
    const post = vi.spyOn(island, 'post');
    island.receive({ type: MERMAID_READY }, null);
    expect(post).toHaveBeenCalledOnce();
  });

  it('applies a result addressed to this island', () => {
    const island = mounted();
    const apply = vi.spyOn(island, 'applyResult');
    const msg: MermaidResultMessage = { type: MERMAID_RESULT, id: island.id, ok: true, svg: '<svg/>', height: 10 };
    island.receive(msg, null);
    expect(apply).toHaveBeenCalledWith(msg);
  });

  it('ignores a message from a different frame window', () => {
    const island = mounted();
    const apply = vi.spyOn(island, 'applyResult');
    island.receive({ type: MERMAID_RESULT, id: island.id, ok: true }, {} as MessageEventSource);
    expect(apply).not.toHaveBeenCalled();
  });

  it('ignores a result for a different island id, and non-object data', () => {
    const island = mounted();
    const apply = vi.spyOn(island, 'applyResult');
    island.receive({ type: MERMAID_RESULT, id: 'someone-else', ok: true }, null);
    island.receive('nope', null);
    island.receive({ type: 'unrelated' }, null);
    expect(apply).not.toHaveBeenCalled();
  });

  it('routes a real window message event through receive', () => {
    const island = mounted();
    const apply = vi.spyOn(island, 'applyResult');
    window.dispatchEvent(
      new MessageEvent('message', { data: { type: MERMAID_RESULT, id: island.id, ok: false, error: 'x' } }),
    );
    expect(apply).toHaveBeenCalled();
    island.dispose();
  });

  it('re-themes on an appearance change', () => {
    const listeners: Record<string, () => void> = {};
    const mql = {
      matches: false,
      addEventListener: (ev: string, fn: () => void) => {
        listeners[ev] = fn;
      },
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => mql),
    );
    const island = mounted();
    const post = vi.spyOn(island, 'post');
    listeners.change?.();
    expect(post).toHaveBeenCalled();
    island.dispose();
    expect(mql.removeEventListener).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('post() is safe to call and does not throw', () => {
    const island = mounted();
    expect(() => island.post()).not.toThrow();
  });

  it('kicks the first render when the frame iframe loads', () => {
    const island = mounted();
    const post = vi.spyOn(island, 'post');
    island.iframe.dispatchEvent(new Event('load'));
    expect(post).toHaveBeenCalled();
  });
});
