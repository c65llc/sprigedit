import { defineConfig } from 'vitest/config';
import { quarantinedVitestPattern } from '../../tests/test-policy.ts';

export default defineConfig({
  test: {
    testNamePattern: quarantinedVitestPattern('packages/markdown-editor-preact'),
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['src/**/*.test.ts'],
    exclude: ['node_modules/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      thresholds: {
        // The same bar as the core and the React package.
        lines: 95,
        functions: 95,
        statements: 95,
        branches: 90,
      },
    },
  },
});
