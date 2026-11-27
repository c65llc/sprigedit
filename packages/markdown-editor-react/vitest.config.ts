import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { quarantinedVitestPattern } from '../../tests/test-policy.ts';

export default defineConfig({
  plugins: [react()],
  test: {
    testNamePattern: quarantinedVitestPattern('packages/markdown-editor-react'),
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    exclude: ['node_modules/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts', 'src/**/*.tsx'],
      exclude: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'src/index.ts'],
      thresholds: {
        // The same bar as the suite's UI package, which this code comes from: branches
        // stay at 90 there for the reasons its config records (#1794).
        lines: 95,
        functions: 95,
        statements: 95,
        branches: 90,
      },
    },
  },
});
