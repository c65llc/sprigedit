// Export-to-image leg of B4 (#1672). The B5 Rust HTML exporter degrades a
// ` ```mermaid ` fence to a `<pre class="mermaid">` island (the mermaid.js
// auto-render convention — draws where a runtime is present, shows source
// otherwise). This pass upgrades that for an HTML **export**: it renders each
// island to a real inline `<svg>` so the exported file *shows the picture* even
// where no mermaid runtime exists.
//
// It reuses the frame runtime's `renderDiagram` (source → sanitized SVG), so the
// export and the live island share one render path and one Daylight theme. The
// heavy mermaid library is injected (default: the lazy `mermaid-loader`), so it
// never enters the initial bundle and the transform unit-tests with a fake.
//
// Markdown targets are untouched by design — the portable ` ```mermaid ` fence
// is the source of truth and round-trips verbatim (see the Rust serializer). A
// diagram that fails to render is left as its `<pre class="mermaid">` island, so
// a broken diagram still degrades to readable source in the export.

import { mermaidThemeConfig, readDaylightTokens } from './mermaid-theme';
import { renderDiagram, type MermaidApi } from './mermaid-frame-runtime';
import type { MermaidThemeConfig } from './mermaid-theme';

/** Options for {@link rasterizeMermaidHtml} (all injectable for tests). */
export interface RasterizeOptions {
  /** The Daylight theme for the exported diagrams (defaults to the live tokens
   * off `document.body`, so an export wears the current appearance + accent). */
  readonly theme?: MermaidThemeConfig;
  /** Lazy mermaid loader (defaults to the real `import('mermaid')`). */
  readonly loadMermaid?: () => Promise<MermaidApi>;
  /** A live `Document` whose computed styles supply the Daylight theme tokens
   * for the default (unspecified-`theme`) case (defaults to the ambient one).
   * The HTML itself is parsed with a fresh `DOMParser`, not this document. */
  readonly doc?: Document;
}

/** The default lazy loader: the real `import('mermaid')`. Injectable for tests. */
const defaultLoadMermaid = (): Promise<MermaidApi> => import('./mermaid-loader').then((m) => m.loadMermaid());

/** Read the live Daylight theme off `document.body` (export-time default). */
const liveTheme = (doc: Document): MermaidThemeConfig =>
  mermaidThemeConfig(readDaylightTokens(doc.body ?? doc.documentElement));

/** Whether an HTML string contains at least one mermaid export island. */
export const hasMermaidIsland = (html: string): boolean => /<pre[^>]*class=["'][^"']*\bmermaid\b/i.test(html);

/**
 * Replace every `<pre class="mermaid">…</pre>` island in `html` with an inline
 * `<figure class="au-mermaid-export"><svg>…</svg></figure>`, rendered through
 * mermaid under the Daylight theme. Returns the HTML unchanged when it has no
 * islands (cheap fast-path: mermaid is never loaded). A diagram that fails to
 * render keeps its source island. The rest of the document is preserved
 * *semantically* — only the mermaid islands are replaced — but the HTML is
 * round-tripped through `DOMParser` + serialization, so incidental byte-level
 * details (whitespace, attribute quoting, entity escaping) may be normalized.
 */
export const rasterizeMermaidHtml = async (html: string, options: RasterizeOptions = {}): Promise<string> => {
  if (!hasMermaidIsland(html)) return html;

  const doc = options.doc ?? (globalThis as unknown as { document: Document }).document;
  const theme = options.theme ?? liveTheme(doc);
  const load = options.loadMermaid ?? defaultLoadMermaid;

  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const islands = Array.from(parsed.querySelectorAll<HTMLElement>('pre.mermaid'));
  if (islands.length === 0) return html;

  const mermaid = await load();
  for (const pre of islands) {
    const source = pre.textContent ?? '';
    const outcome = await renderDiagram(mermaid, source, theme);
    if (!outcome.ok) continue; // keep the readable source island on failure
    const figure = parsed.createElement('figure');
    figure.className = 'au-mermaid-export';
    // The SVG is DOMPurify-sanitized inside mermaid.render (renderDiagram,
    // securityLevel 'strict'); it is injected into a detached export document
    // (never the live app DOM) purely to serialize a self-contained vector
    // image into the downloaded HTML file. audited-sink
    figure.innerHTML = outcome.svg;
    pre.replaceWith(figure);
  }

  // Re-serialize. A full-document export (has <html>) round-trips the whole
  // doc; a fragment export (body-only) re-emits just the body's inner HTML.
  return /<html[\s>]/i.test(html) ? `<!doctype html>\n${parsed.documentElement.outerHTML}` : parsed.body.innerHTML;
};
