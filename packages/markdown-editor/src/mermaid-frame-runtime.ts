// The mermaid render runtime that runs **inside the sandboxed island frame**
// (B4 #1670). Per the CSP spike (#1668, outcome b), a ` ```mermaid ` diagram is
// never rendered in the app document: the parent (`mermaid-diagram.ts`) mounts a
// `<iframe sandbox="allow-scripts">` pointing at a same-origin `mermaid-frame.html`
// that carries its OWN scoped `<meta>` CSP (`default-src 'none'; connect-src
// 'none'` — no network). That frame runs `startMermaidFrame()` from here.
//
// Why the split: a diagram body is *untrusted document content* handed to a
// large DOM-mutating renderer. Running mermaid in a network-less opaque-origin
// frame contains any future mermaid regression (an XSS sink, a `foreignObject`
// HTML-label escape) at zero cost to the production CSP — the same isolation
// model as native's WKWebView island (#1671).
//
// The protocol is a tiny `postMessage` request/response keyed by an `id` (many
// diagrams share one frame class instance, but each mounts its own frame; the
// id still guards against a stale reply): parent → frame `{ source, theme }`,
// frame → parent `{ svg, height }` or `{ error }`. The Daylight theme crosses as
// **data** (a `MermaidThemeConfig` the parent computed from the live tokens) and
// is handed straight to `mermaid.initialize` — never injected as CSS.
//
// This module is pure of the heavy library: `renderDiagram` takes the mermaid
// API as a parameter and `startMermaidFrame` takes an injectable loader, so the
// render/measure/message logic unit-tests with a fake mermaid and a fake window
// (no real DOM layout, no 3 MB dependency). The one real `import('mermaid')`
// lives in `mermaid-loader.ts` (coverage-excluded), used only by the frame entry.

import type { MermaidThemeConfig } from './mermaid-theme';

/** The `type` tag on the parent → frame render request. */
export const MERMAID_RENDER = 'au-mermaid-render' as const;
/** The `type` tag on the frame → parent result. */
export const MERMAID_RESULT = 'au-mermaid-result' as const;
/** The `type` tag the frame posts once its listener is wired (parent may
 * post before `load` fires; the ready ping lets it (re)send safely). */
export const MERMAID_READY = 'au-mermaid-ready' as const;

/** Parent → frame: render `source` under `theme`, tagged with `id`. */
export interface MermaidRenderRequest {
  readonly type: typeof MERMAID_RENDER;
  readonly id: string;
  readonly source: string;
  readonly theme: MermaidThemeConfig;
}

/** Frame → parent: the rendered diagram (`ok`) or a parse error. */
export interface MermaidResultMessage {
  readonly type: typeof MERMAID_RESULT;
  readonly id: string;
  readonly ok: boolean;
  /** Sanitized SVG markup (present when `ok`). */
  readonly svg?: string;
  /** Content height in CSS px the parent sizes the iframe to (when `ok`). */
  readonly height?: number;
  /** A calm, human-readable parse error (present when `!ok`). */
  readonly error?: string;
}

/** Frame → parent: the render listener is live. */
export interface MermaidReadyMessage {
  readonly type: typeof MERMAID_READY;
}

/**
 * The subset of the mermaid API the frame uses. Kept minimal so the runtime
 * never pins a mermaid version's full type surface and so a fake satisfies it in
 * tests. `render` returns the SVG string (mermaid runs DOMPurify internally).
 */
export interface MermaidApi {
  // Property (not method) signatures so a reference to `mermaid.initialize` in a
  // test assertion is not flagged as an unbound method.
  readonly initialize: (config: Record<string, unknown>) => void;
  readonly render: (id: string, source: string) => Promise<{ svg: string }>;
}

/** The outcome of a single `renderDiagram` call (mirrors the result message). */
export type MermaidRenderOutcome =
  { readonly ok: true; readonly svg: string } | { readonly ok: false; readonly error: string };

/** A monotonic counter so each `render` call gets a unique element id (mermaid
 * requires one and reuses the DOM node it names). */
let renderSeq = 0;

/** Normalize a thrown value into a one-line, human-readable message. */
const errorMessage = (err: unknown): string => {
  const raw = err instanceof Error ? err.message : String(err);
  const line = raw.split('\n').find((l) => l.trim() !== '') ?? raw;
  return line.trim() === '' ? 'Could not render diagram' : line.trim();
};

/**
 * Render one mermaid `source` to sanitized SVG under the Daylight `theme`
 * (pure of any global — `mermaid` is passed in). Initializes mermaid on the
 * `base` theme with our variables + a strict security level (mermaid runs its
 * own DOMPurify), then renders. A parse/render throw degrades to
 * `{ ok: false, error }` so the parent shows the message, never a crash.
 */
export const renderDiagram = async (
  mermaid: MermaidApi,
  source: string,
  theme: MermaidThemeConfig,
): Promise<MermaidRenderOutcome> => {
  try {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: theme.theme,
      darkMode: theme.darkMode,
      fontFamily: theme.fontFamily,
      themeVariables: theme.themeVariables,
    });
    renderSeq += 1;
    const { svg } = await mermaid.render(`au-mermaid-svg-${renderSeq}`, source);
    return { ok: true, svg };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
};

/**
 * How the frame measures rendered content height. Injectable so the wiring
 * tests without real layout; the default reads the mount's `scrollHeight` (a
 * ceil so a fractional SVG never clips), falling back to `0` outside a DOM.
 */
export type MeasureHeight = (mount: HTMLElement) => number;

const defaultMeasure: MeasureHeight = (mount) => Math.ceil(mount.getBoundingClientRect().height) || mount.scrollHeight;

/** The default lazy loader: the real `import('mermaid')` behind the code-split
 * boundary in `mermaid-loader.ts`. Injectable so tests never touch it. */
const defaultLoadMermaid = (): Promise<MermaidApi> => import('./mermaid-loader').then((m) => m.loadMermaid());

/** Options for {@link startMermaidFrame} (all injectable for tests). */
export interface StartMermaidFrameOptions {
  /** The frame's own window (defaults to the ambient `window`). */
  readonly win?: Window;
  /** The element the frame renders the SVG into (defaults to `#au-mermaid-mount` or `body`). */
  readonly mount?: HTMLElement;
  /** Lazy mermaid loader (defaults to the real `import('mermaid')`). */
  readonly loadMermaid?: () => Promise<MermaidApi>;
  /** Height measurement (defaults to a layout read). */
  readonly measure?: MeasureHeight;
}

/** A non-null, non-array object (a `theme` config is a plain record). */
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A parsed render request is a `MERMAID_RENDER` message with the right shape.
 * `theme` must be a genuine (non-null, non-array) object: `typeof null` is
 * `'object'`, so a `theme: null` (or an array) would otherwise slip the guard
 * and throw deeper inside `renderDiagram` with a less direct error — this
 * rejects the malformed message at the boundary instead.
 */
const isRenderRequest = (data: unknown): data is MermaidRenderRequest =>
  isPlainObject(data) &&
  data.type === MERMAID_RENDER &&
  typeof data.id === 'string' &&
  typeof data.source === 'string' &&
  isPlainObject(data.theme);

/**
 * Wire the island frame: listen for parent render requests, render each in this
 * (network-less, sandboxed) document, inject the sanitized SVG into the mount,
 * measure it, and post the result (svg + height, or error) back to the parent.
 * Posts a `ready` ping first so a request that raced the frame's `load` can be
 * re-sent. Returns a disposer (used only in tests).
 */
export const startMermaidFrame = (options: StartMermaidFrameOptions = {}): (() => void) => {
  const win = options.win ?? (globalThis as unknown as { window: Window }).window;
  const doc = win.document;
  const mount = options.mount ?? doc.getElementById('au-mermaid-mount') ?? doc.body;
  const loadMermaid = options.loadMermaid ?? defaultLoadMermaid;
  const measure = options.measure ?? defaultMeasure;

  const post = (message: MermaidResultMessage | MermaidReadyMessage): void => {
    win.parent.postMessage(message, '*');
  };

  const onMessage = (event: MessageEvent): void => {
    const data: unknown = event.data;
    if (!isRenderRequest(data)) return;
    const { id, source, theme } = data;
    void loadMermaid()
      .then((mermaid) => renderDiagram(mermaid, source, theme))
      .then((outcome) => {
        if (outcome.ok) {
          // The SVG is DOMPurify-sanitized inside mermaid.render (securityLevel
          // 'strict'), and this runs in the sandboxed, opaque-origin island frame
          // with a `connect-src 'none'` CSP — no network, no app-origin authority
          // — so even a mermaid regression is contained. audited-sink
          mount.innerHTML = outcome.svg;
          post({ type: MERMAID_RESULT, id, ok: true, svg: outcome.svg, height: measure(mount) });
        } else {
          post({ type: MERMAID_RESULT, id, ok: false, error: outcome.error });
        }
      })
      .catch((err: unknown) => {
        post({ type: MERMAID_RESULT, id, ok: false, error: errorMessage(err) });
      });
  };

  win.addEventListener('message', onMessage);
  post({ type: MERMAID_READY });
  return () => win.removeEventListener('message', onMessage);
};
