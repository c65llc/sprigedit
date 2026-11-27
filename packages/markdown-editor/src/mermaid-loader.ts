// The single dynamic import of the heavy mermaid runtime (B4 #1670). Isolated
// in its own module so exactly one place pays the code-split boundary and the
// frame runtime / export path can inject a fake in tests without ever pulling
// the real 3 MB library. `import('mermaid')` runs only inside the sandboxed
// island frame (or the one-shot export pass), so mermaid never enters any app's
// initial bundle — the same discipline as the lazy fence grammars.
//
// Coverage-excluded (see vitest.config.ts): a one-line dynamic import exercised
// only against the real library in a browser; the logic that consumes it
// (`renderDiagram`, `startMermaidFrame`, `rasterizeMermaidHtml`) is fully tested
// with an injected fake.
import type { MermaidApi } from './mermaid-frame-runtime';

/** Lazy-load the real mermaid runtime, narrowed to the {@link MermaidApi} the
 * platform uses. mermaid's ESM default export is its singleton API object. */
export const loadMermaid = (): Promise<MermaidApi> => import('mermaid').then((m) => m.default as unknown as MermaidApi);
