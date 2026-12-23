import { todoRequiresIssue } from './todo-requires-issue.js';

/**
 * The `sprigedit` ESLint plugin: shared, suite-specific rules (#756).
 *
 * @type {import('eslint').ESLint.Plugin}
 */
export const sprigeditPlugin = {
  rules: {
    'todo-requires-issue': todoRequiresIssue,
  },
};

/**
 * Flat-config block that registers the `sprigedit` plugin and turns on the
 * TODO(#nn) enforcement rule (#756). Spread this into each app/package
 * `eslint.config.js` so the whole suite shares one source of truth:
 *
 * ```js
 * import { sprigeditConventions } from '@sprigedit/eslint-config';
 * export default [ ...otherConfig, sprigeditConventions ];
 * ```
 *
 * @type {import('eslint').Linter.Config}
 */
export const sprigeditConventions = {
  plugins: { sprigedit: sprigeditPlugin },
  rules: {
    'sprigedit/todo-requires-issue': 'error',
  },
};
