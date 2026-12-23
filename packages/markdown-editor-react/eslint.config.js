import js from '@eslint/js';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';
import reactPlugin from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import { sprigeditConventions } from '@sprigedit/eslint-config';

export default [
  // Config files run in Node and live outside the typed src/tests project.
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**', '*.config.ts', 'eslint.config.js'] },
  js.configs.recommended,
  // Suite-wide #756 rule: markers must reference an issue.
  sprigeditConventions,
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        project: ['./tsconfig.json'],
        ecmaVersion: 2022,
        sourceType: 'module',
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
      react: reactPlugin,
      'react-hooks': reactHooks,
    },
    rules: {
      ...tsPlugin.configs['recommended-type-checked'].rules,
      ...reactPlugin.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'react/react-in-jsx-scope': 'off',
      // TypeScript's type checker covers undefined references; no-undef is
      // redundant and false-fires on built-in globals (URL, etc.).
      'no-undef': 'off',
    },
    settings: { react: { version: '19.0' } },
  },
  {
    files: ['**/*.test.ts', '**/*.test.tsx', 'tests/**'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
];
