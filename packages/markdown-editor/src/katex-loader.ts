// The single dynamic import of the TeX runtime (design 014 · 3, wave 3) — the
// same discipline `mermaid-loader.ts` applies to diagrams, and for the same
// reason: exactly one place pays the code-split boundary, and tests inject a
// fake instead of pulling the real library.
//
// ## Why this is a lazy import and not a bundle entry
//
// A TeX renderer is the second committed runtime in this repo, and it is real
// weight to carry for a feature most documents never use. So it is never
// fetched until a document actually contains math: `renderMath` calls this on
// first use and every later call reuses the resolved singleton. A document with
// no formulas pays nothing, on any platform.
//
// ## Why there is no CSP island here, unlike mermaid
//
// Mermaid needed a sandboxed same-origin iframe (#1668) because it interprets a
// diagram DSL at runtime and builds SVG from it — a real script surface. KaTeX
// is a pure `string → HTML` function with `trust: false`, designed to be safe on
// untrusted input; there is no interpreter to isolate.
//
// The decisive argument is inline math. A document may carry fifty `$…$` spans
// in a paragraph, and fifty iframes is not a rendering strategy — the island
// model does not survive contact with the inline half of this feature at all.
// So the output is sanitized at the same boundary every other rendered fragment
// crosses (DOMPurify, see `math-render.ts`), which is where the guarantee
// actually belongs.
//
// Coverage-excluded (see vitest.config.ts): a one-line dynamic import exercised
// only against the real library in a browser; everything that consumes it is
// tested with an injected fake.

/** The narrow slice of KaTeX the platform uses. */
export interface KatexApi {
  renderToString: (tex: string, options?: Record<string, unknown>) => string;
}

/**
 * Lazy-load the real KaTeX runtime AND its stylesheet.
 *
 * The CSS is imported here rather than from `math-render.css` deliberately. A
 * static `@import` would fold KaTeX's ~23KB of styles and its whole `@font-face`
 * table into every app's main stylesheet, so a document with no math would
 * still pay for the ones that do — which is precisely the cost this module
 * exists to avoid. Both halves of the runtime arrive together, or neither does.
 */
export const loadKatex = async (): Promise<KatexApi> => {
  const [mod] = await Promise.all([import('katex'), import('katex/dist/katex.min.css')]);
  return mod.default;
};
