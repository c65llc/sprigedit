import { defineConfig } from 'vitest/config';
import { quarantinedVitestPattern } from '../../tests/test-policy.ts';

export default defineConfig({
  test: {
    testNamePattern: quarantinedVitestPattern('packages/markdown-editor'),
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['src/**/*.test.ts'],
    exclude: ['node_modules/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/index.ts',
        // Pure re-export barrel of the shared Rust table model (#722) bridged
        // through `@sprigedit/editor`/`@sprigedit/editor-wasm`; the model is covered
        // by `@sprigedit/editor`'s table.test.ts + the crate's tests/golden
        // vectors, and the wasm core can't instantiate under jsdom here.
        'src/gfm-table.ts',
        // A one-line dynamic `import('mermaid')` (B4 #1670), exercised only
        // against the real 3 MB library inside the sandboxed browser frame /
        // the export pass; every consumer injects a fake, so the logic is
        // covered without pulling mermaid into the jsdom test bundle.
        'src/mermaid-loader.ts',
        // The same shape, and excluded for the same reason (design 014 · 3): a
        // one-line dynamic `import('katex')` + its stylesheet, exercised only
        // against the real library in a browser. `math-render.ts` injects a
        // fake, so the failure policy that actually matters is fully tested
        // without pulling KaTeX into the jsdom bundle — which would also make
        // the lazy-load this module exists to protect meaningless.
        'src/katex-loader.ts',
      ],
      thresholds: {
        // The same bar as the suite's UI package, which most of this code comes from:
        // branches stay at 90 there for the reasons its config records (#1794).
        lines: 95,
        functions: 95,
        statements: 95,
        branches: 90,
      },
    },
  },
});
