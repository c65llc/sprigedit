// Parent-side of the mermaid render island (B4 #1670). Turns a rendered
// ` ```mermaid ` fence (`<pre><code class="language-mermaid">`) into a live
// diagram — rendered inside a **sandboxed same-origin iframe** per the CSP spike
// (#1668). This module owns the app-document side: it finds mermaid code blocks
// in freshly rendered markdown, swaps each for an island `<iframe
// sandbox="allow-scripts">` pointing at the app-served `mermaid-frame.html`
// (which carries its own scoped `<meta>` CSP), computes the Daylight theme from
// the live tokens, and drives the `postMessage` protocol. It imports **no**
// mermaid — the heavy runtime lives only inside the frame (see
// `mermaid-frame-runtime.ts`), so `enhanceRenderedMarkdown` stays lightweight
// and mermaid never enters the initial bundle.
//
// Wiring: `enhanceMermaidBlocks` runs from `enhanceRenderedMarkdown` — the one
// pass every rendered-markdown surface calls (the `<Markdown>` read view and the
// Visual/Rich block widgets). It is a **no-op until an app calls
// `configureMermaidFrame(url)`** (Edit + Wiki do, in `main.tsx`), so surfaces
// that never opt in keep a mermaid fence as a plain code block (which still
// degrades to readable source). In Rich mode the widget shows the diagram; the
// source stays the fenced block and reveal-on-caret shows it, per the editor's
// existing code-fence conceal policy.

import { mermaidThemeConfig, readDaylightTokens } from './mermaid-theme';
import {
  MERMAID_READY,
  MERMAID_RENDER,
  MERMAID_RESULT,
  type MermaidRenderRequest,
  type MermaidResultMessage,
} from './mermaid-frame-runtime';
import { attachScrollblock } from './scrollblock';
import './mermaid-diagram.css';

/**
 * The same-origin URL of the app-served island frame. `null` until an app opts
 * in via {@link configureMermaidFrame}; while `null`, {@link enhanceMermaidBlocks}
 * is a no-op so a mermaid fence stays a code block.
 */
let frameUrl: string | null = null;

/** Resource ceilings shared in spirit with the native renderers. Source that
 * exceeds either document budget remains a readable code fence: rendering is
 * enhancement, never a reason to make authored content disappear. */
export const MAX_MERMAID_SOURCE_BYTES = 64 * 1024;
export const MAX_MERMAID_ISLANDS = 16;
export const MAX_MERMAID_HEIGHT_PX = 2_000;

/**
 * Point the mermaid renderer at this app's `mermaid-frame.html` (a same-origin
 * URL, e.g. `` `${import.meta.env.BASE_URL}mermaid-frame.html` ``). Call once at
 * app boot in an app that renders diagrams (Edit + Wiki). Pass `null` to disable
 * (used by tests to restore the default).
 */
export const configureMermaidFrame = (url: string | null): void => {
  frameUrl = url;
};

/** The configured island-frame URL, or `null` when diagrams are not enabled. */
export const mermaidFrameUrl = (): string | null => frameUrl;

/** Unique id per island, correlating a render request with its frame's reply. */
let islandSeq = 0;

/** The mermaid source carried by a rendered code block, or `null` if not one. */
const mermaidSource = (code: HTMLElement): string | null => {
  const lang = /(?:^|\s)language-([\w#+.-]+)/.exec(code.className)?.[1];
  return lang !== undefined && lang.toLowerCase() === 'mermaid' ? (code.textContent ?? '') : null;
};

/**
 * A single mermaid diagram island: an `<iframe>` plus a status/error overlay,
 * mounted in place of the source code block. The class is deliberately thin and
 * method-seamed (`buildRequest` / `applyResult` / `receive`) so its logic tests
 * without a live iframe navigation (which jsdom does not perform).
 */
export class MermaidIsland {
  readonly id = `au-mermaid-${(islandSeq += 1)}`;
  readonly container: HTMLElement;
  readonly iframe: HTMLIFrameElement;
  private readonly status: HTMLElement;
  private readonly source: string;
  /** Element whose computed tokens theme the diagram (per-app accent + appearance). */
  private readonly themeAnchor: HTMLElement;
  private readonly win: Window;
  private readonly onWindowMessage: (event: MessageEvent) => void;
  private appearance: MediaQueryList | null = null;
  private readonly onAppearanceChange: () => void;

  constructor(container: HTMLElement, source: string, url: string) {
    this.container = container;
    this.source = source;
    this.themeAnchor = container;
    const doc = container.ownerDocument;
    this.win = doc.defaultView ?? (globalThis as unknown as { window: Window }).window;

    container.classList.add('au-mermaid');
    container.dataset.auMermaid = 'true';

    const iframe = doc.createElement('iframe');
    iframe.className = 'au-mermaid-frame';
    iframe.title = 'Diagram';
    // Sandboxed island (spike outcome b): scripts run, but the frame gets an
    // opaque origin — it cannot navigate the top frame or touch app storage —
    // and the frame doc's own `<meta>` CSP forbids all network. `allow-same-origin`
    // is intentionally omitted.
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('scrolling', 'no');
    iframe.setAttribute('loading', 'lazy');
    iframe.src = url;
    this.iframe = iframe;

    const status = doc.createElement('div');
    status.className = 'au-mermaid-status';
    status.textContent = 'Rendering diagram…';
    this.status = status;

    container.replaceChildren(iframe, status);

    this.onWindowMessage = (event: MessageEvent): void => this.receive(event.data, event.source);
    this.onAppearanceChange = (): void => this.post();
  }

  /** Wire the message bus and kick the first render once the frame loads. */
  mount(): void {
    this.win.addEventListener('message', this.onWindowMessage);
    this.iframe.addEventListener('load', () => this.post());
    if (typeof this.win.matchMedia === 'function') {
      this.appearance = this.win.matchMedia('(prefers-color-scheme: dark)');
      this.appearance.addEventListener('change', this.onAppearanceChange);
    }
  }

  /** The render request for this island: the source + the live Daylight theme. */
  buildRequest(): MermaidRenderRequest {
    return {
      type: MERMAID_RENDER,
      id: this.id,
      source: this.source,
      theme: mermaidThemeConfig(readDaylightTokens(this.themeAnchor)),
    };
  }

  /** Post the (re-themed) render request to the frame. Safe before load / when
   * the frame window is not yet reachable. */
  post(): void {
    this.iframe.contentWindow?.postMessage(this.buildRequest(), '*');
  }

  /** Handle one window message: ignore anything not from *this* frame, re-send
   * on the frame's ready ping, and apply a matching result. */
  receive(data: unknown, source: MessageEventSource | null): void {
    if (source !== null && source !== this.iframe.contentWindow) return;
    if (typeof data !== 'object' || data === null) return;
    const type = (data as { type?: unknown }).type;
    if (type === MERMAID_READY) {
      this.post();
      return;
    }
    if (type !== MERMAID_RESULT) return;
    const result = data as MermaidResultMessage;
    if (result.id !== this.id) return;
    this.applyResult(result);
  }

  /** Size the iframe to the diagram (success) or show a calm error (failure). */
  applyResult(result: MermaidResultMessage): void {
    if (result.ok) {
      this.container.classList.remove('au-mermaid-error');
      if (typeof result.height === 'number' && Number.isFinite(result.height) && result.height > 0) {
        this.iframe.style.height = `${Math.min(result.height, MAX_MERMAID_HEIGHT_PX)}px`;
      }
      this.status.hidden = true;
      this.status.textContent = '';
    } else {
      this.container.classList.add('au-mermaid-error');
      this.status.hidden = false;
      this.status.textContent = result.error ?? 'Could not render diagram';
    }
  }

  /** Tear down listeners (called if a widget disposes the DOM). */
  dispose(): void {
    this.win.removeEventListener('message', this.onWindowMessage);
    this.appearance?.removeEventListener('change', this.onAppearanceChange);
  }
}

interface RegisteredIsland {
  readonly island: MermaidIsland;
  pendingAttachment: boolean;
}

interface MermaidRegistry {
  readonly islands: Set<RegisteredIsland>;
  readonly observer: MutationObserver | null;
}

const registries = new WeakMap<Document, MermaidRegistry>();

const pruneDetachedIslands = (registry: MermaidRegistry): void => {
  for (const entry of registry.islands) {
    if (entry.pendingAttachment || entry.island.container.isConnected) continue;
    entry.island.dispose();
    registry.islands.delete(entry);
  }
};

const registryFor = (doc: Document): MermaidRegistry => {
  const existing = registries.get(doc);
  if (existing !== undefined) {
    pruneDetachedIslands(existing);
    return existing;
  }
  const islands = new Set<RegisteredIsland>();
  const MutationObserverClass = doc.defaultView?.MutationObserver;
  const registry: MermaidRegistry = {
    islands,
    observer:
      MutationObserverClass === undefined
        ? null
        : new MutationObserverClass(() => {
            pruneDetachedIslands(registry);
          }),
  };
  registry.observer?.observe(doc, { childList: true, subtree: true });
  registries.set(doc, registry);
  return registry;
};

const registerIsland = (island: MermaidIsland): void => {
  const registry = registryFor(island.container.ownerDocument);
  const entry: RegisteredIsland = { island, pendingAttachment: true };
  registry.islands.add(entry);
  queueMicrotask(() => {
    entry.pendingAttachment = false;
    pruneDetachedIslands(registry);
  });
};

/**
 * Replace every rendered ` ```mermaid ` fence under `root` with a live diagram
 * island. Idempotent (an enhanced block is marked `data-au-mermaid`) and a
 * no-op until {@link configureMermaidFrame} is called — so it is safe to run on
 * every rendered surface. The original `<pre>` is swapped for the island
 * container, which keeps the source in `data-mermaid-source` for export /
 * copy / round-trip.
 */
export const enhanceMermaidBlocks = (root: HTMLElement): void => {
  const url = frameUrl;
  if (url === null) return;
  const registry = registryFor(root.ownerDocument);
  for (const code of Array.from(root.querySelectorAll<HTMLElement>('pre > code'))) {
    const source = mermaidSource(code);
    if (source === null) continue;
    const pre = code.parentElement as HTMLElement;
    if (pre.dataset.auMermaid === 'true') continue;
    if (registry.islands.size >= MAX_MERMAID_ISLANDS) continue;
    if (
      source.length > MAX_MERMAID_SOURCE_BYTES ||
      new TextEncoder().encode(source).byteLength > MAX_MERMAID_SOURCE_BYTES
    ) {
      continue;
    }

    const container = root.ownerDocument.createElement('div');
    container.dataset.mermaidSource = source;
    const island = new MermaidIsland(container, source, url);
    pre.replaceWith(container);
    registerIsland(island);
    island.mount();
    // Scrollblock (013 · 2b): a diagram wider than the measure scrolls inside
    // its own bounds with the same fade + track as a fence, rather than being
    // the one block that silently clips. Attached after mount so the island has
    // published its class and the first sync measures the real island.
    attachScrollblock(container, container);
  }
};
