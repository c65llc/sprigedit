# @sprigedit/eslint-config

Shared ESLint building blocks for the suite — see #756.

## Purpose

CONTRIBUTING.md requires every `TODO`/`FIXME` marker to reference a GitHub issue
(`TODO(#42)`), but nothing enforced it — it relied on reviewer vigilance. This
package ships the `sprigedit/todo-requires-issue` rule and a ready-to-spread
flat-config block so every app and package enforces the convention in CI from
one source of truth.

The rule reports any `TODO`/`FIXME` in a comment that is **not** immediately
followed by an issue reference `(#<digits>)`. `TODO(#42)` and `FIXME (#7):`
pass; bare `TODO`, `TODO:`, `TODO foo`, and `TODO(later)` fail.

## Usage

```js
// eslint.config.js
import { sprigeditConventions } from '@sprigedit/eslint-config';

export default [
  // …your existing flat-config blocks
  sprigeditConventions,
];
```

`sprigeditConventions` registers the `sprigedit` plugin and turns on
`sprigedit/todo-requires-issue` as an error. To police a custom marker set:

```js
import { sprigeditPlugin } from '@sprigedit/eslint-config';

export default [
  { plugins: { sprigedit: sprigeditPlugin } },
  // Markers are matched case-sensitively — use the uppercase forms you want flagged.
  { rules: { 'sprigedit/todo-requires-issue': ['error', { terms: ['TODO', 'FIXME', 'HACK'] }] } },
];
```

## Development

```bash
pnpm run lint
pnpm run test
pnpm run ci
```
