import { defineConfig } from 'vitest/config';
import { quarantinedVitestPattern } from '../../tests/test-policy.ts';

export default defineConfig({
  test: { testNamePattern: quarantinedVitestPattern('packages/eslint-config') },
});
