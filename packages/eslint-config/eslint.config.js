import js from '@eslint/js';
import { sprigeditConventions } from './src/index.js';

export default [
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'eslint.config.js'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
    rules: {
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
    },
  },
  // Dogfood the suite's own TODO(#nn) convention (#756).
  sprigeditConventions,
  {
    // This package IS the TODO(#nn) rule: its source documents the marker words
    // (e.g. the `TODO(#nn)` placeholder in JSDoc) and its tests use bare
    // TODO/FIXME comments as fixtures. Those are not real, un-tracked markers,
    // so the rule does not police its own home.
    files: ['src/**'],
    rules: { 'sprigedit/todo-requires-issue': 'off' },
  },
  {
    files: ['**/*.test.js'],
    languageOptions: { globals: { describe: 'readonly', it: 'readonly', expect: 'readonly' } },
  },
];
