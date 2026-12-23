import { defineConfig } from 'vitest/config';
import { quarantinedVitestPattern } from '../../tests/test-policy.ts';

export default defineConfig({
  test: {
    testNamePattern: quarantinedVitestPattern('packages/editor'),
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    exclude: ['node_modules/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        // The barrel wires the wasm core (`@sprigedit/editor-wasm` segment/init),
        // which can't instantiate under node; its glue is exercised in the apps'
        // Playwright e2e. The pure offset adapter (offset.ts) is gated below.
        'src/index.ts',
        // Test-only synchronous wasm bootstrap (#722).
        'src/test-init.ts',
        // Test-only shared vitest setup helpers (#746) — consumed by the apps'
        // `tests/setup.ts`, not by this package's own suite.
        'src/test-preset.ts',
      ],
      thresholds: {
        lines: 95,
        functions: 95,
        statements: 95,
        // Restored to the 95 standard (#1794): the 90 relaxation was copied
        // from siblings without cause — measured 100 on 2026-07-06.
        branches: 95,
      },
    },
  },
});
