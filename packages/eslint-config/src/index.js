import { todoRequiresIssue } from './todo-requires-issue.js';

/**
 * The `amicus` ESLint plugin: shared, suite-specific rules (#756).
 *
 * @type {import('eslint').ESLint.Plugin}
 */
export const amicusPlugin = {
  rules: {
    'todo-requires-issue': todoRequiresIssue,
  },
};

/**
 * Flat-config block that registers the `amicus` plugin and turns on the
 * TODO(#nn) enforcement rule (#756). Spread this into each app/package
 * `eslint.config.js` so the whole suite shares one source of truth:
 *
 * ```js
 * import { amicusConventions } from '@amicus/eslint-config';
 * export default [ ...otherConfig, amicusConventions ];
 * ```
 *
 * @type {import('eslint').Linter.Config}
 */
export const amicusConventions = {
  plugins: { amicus: amicusPlugin },
  rules: {
    'amicus/todo-requires-issue': 'error',
  },
};
