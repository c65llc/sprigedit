import { digitForMode, type EditorModePreference, type EnabledModes } from './shared/editor-modes';

/**
 * **May this build offer Block mode at all?** (#2435 / #2436)
 *
 * Ruled 2026-08-22: **every build distributed to another person, through any
 * channel, counts as RELEASE.** "Development build" means a build you compiled
 * yourself — nothing distributed to another person, by any channel, may offer
 * Block.
 *
 * On the web that is exactly `import.meta.env.DEV`: true under `vite dev` and
 * under Vitest, false for every `vite build` output — and a `vite build` output
 * is the only artefact anyone else can be handed, whether it is deployed, on a
 * preview channel, or in someone's `dist/`. A host's channel flag is
 * deliberately NOT consulted: a preview channel is release.
 *
 * ## Why it is written exactly like this
 *
 * A bare `const` over the literal `import.meta.env.DEV` expression, and nothing
 * else. Vite substitutes `false` into production builds **textually**, so this
 * folds to `const BLOCK_MODE_AVAILABLE = false` and Rollup then drops every
 * branch guarded by it — including {@link visualMode}'s only call site in
 * `editor-extensions.ts`. The Block surface is therefore **absent** from the
 * release bundle, not merely unreachable inside it. Wrapping the expression in a
 * function, a `??`, or an optional chain would defeat that substitution and turn
 * a compile-time deletion back into a runtime `if`.
 *
 * It lives in the editor because that is the lowest layer both web apps
 * already depend on AND is browser-only. `./shared/editor-modes` holds the mode
 * *contract* but is also imported by Node —
 * the conformance harness, `better-sqlite3` — where `import.meta.env` does not
 * exist, so the flavour question cannot be answered there.
 *
 * Native hosts that embed the same editor core answer the same question with
 * a predicate of their own, under the same ruling.
 */
export const BLOCK_MODE_AVAILABLE: boolean = import.meta.env.DEV;

/**
 * **The shortcut hint a mode's menu row should render**, derived from the live
 * enabled set rather than quoted from the registry above (#2435).
 *
 * The registry is a static vocabulary, and the one thing #2435 makes dynamic is
 * WHO holds the prose slot. Ordinarily that is Visual, so the hints read `Mod-1`
 * for Visual and `Mod-3` for Source. In a development build with Block on, Block
 * takes `Mod-1`, Source still reads `Mod-3` — the digits do not close up — and
 * Visual, which is not offered, gets `undefined` and renders no hint at all.
 * `Mod-2` is nobody's: it was Block's, and Block inherits a slot, not a key.
 *
 * Returns `undefined` for a mode this set does not offer, which is exactly what
 * a menu row wants: no hint, because there is no key.
 */
export const modeShortcut = (enabled: EnabledModes, mode: EditorModePreference): string | undefined => {
  const digit = digitForMode(enabled, mode);
  return digit === null ? undefined : `Mod-${String(digit)}`;
};
