/**
 * **The editor mode contract** — which modes a build may offer, which of them a
 * reader has switched on, and what each of ⌘1 / ⌘2 / ⌘3 selects (#2435/#2436).
 *
 * It lives HERE, in the editor core, rather than in `@amicus/edit-store`, because
 * two apps need it and only one of them has a store: Sprig Edit rides
 * `edit-store`, Pigeonpile Wiki keeps its own settings seam and depends on the suite's
 * core package (which re-exports this module) but not on Edit's. #2435's rule is that the mode
 * vocabulary is not a per-app decision, so it cannot live in one app's package.
 * One contract, two settings layers.
 *
 * Everything here is **pure and flavour-agnostic**: `available` is always passed in,
 * never read from `import.meta.env`. That keeps this module legible to Node (the
 * conformance harness imports the suite's core package, which re-exports it, outside a
 * bundler) and leaves exactly one place where the web decides what flavour it is —
 * `BLOCK_MODE_AVAILABLE` in `../block-mode.ts`, which is browser-only and therefore
 * free to read the bundler's flag.
 *
 * ## ⚠️ The mode this module hides is called `visual`
 *
 * | UI label   | Persisted id | Shortcut before #2435 | Now                |
 * | ---------- | ------------ | --------------------- | ------------------ |
 * | **Visual** | `rich`       | ⌘1 / Ctrl+1           | ⌘1 / Ctrl+1        |
 * | **Block**  | `visual`     | ⌘2 / Ctrl+2           | ⌘1 when it replaces Visual |
 * | **Source** | `source`     | ⌘3 / Ctrl+3           | ⌘3 / Ctrl+3        |
 *
 * The ids are older than the labels and were never renamed. `visual` is Block.
 *
 * The "before" column is here because every #2435 ticket quotes it and because
 * it is what the rest of the tree still says out loud — but ⌘2 is **nobody's**
 * now. Block inherits Visual's slot and therefore Visual's key; Source does not
 * slide down to fill the gap. {@link modeForDigit} is the rule, and this table
 * is only a map of the vocabulary. (On Apple the same rule rides ⌃⌘, because
 * #2354 gave the plain digits to the tab strip.)
 */

/** Editor mode the document opens in (ADR 0014 + #626's third, Rich mode). */
export type EditorModePreference = 'source' | 'visual' | 'rich';

/** The set of modes a user can switch between, keyed by internal id (#690).
 *  Presented as Visual (`rich`) / Block (`visual`) / Source (`source`).
 *
 *  Since #2435 this set can never hold `rich` and `visual` at the same time:
 *  Block REPLACES Visual, it does not join it. {@link normalizeEnabledModes} is
 *  the one place that invariant is enforced, and every read and write path in
 *  `@amicus/edit-store`, in Wiki's settings seam and in the apps goes through it. */
export interface EnabledModes {
  readonly rich: boolean;
  readonly visual: boolean;
  readonly source: boolean;
}

/** Fixed presentation order — Visual · Block · Source (#688/#690). Block sits in
 *  Visual's place when it replaces it, so the enabled list is never three long. */
export const MODE_ORDER: readonly EditorModePreference[] = ['rich', 'visual', 'source'];

/** Default enabled set (#690): Visual + Source on, Block off. Unchanged by
 *  #2435 — Block was already off by default; what changed is that it can no
 *  longer be turned on by a user, or be on at the same time as Visual. */
export const DEFAULT_ENABLED_MODES: EnabledModes = { rich: true, visual: false, source: true };

/** Is one mode enabled? A typed accessor so callers never dynamically index the
 *  set (keeps the `security/detect-object-injection` lint quiet in the apps). */
export const isModeEnabled = (enabled: EnabledModes, mode: EditorModePreference): boolean => {
  switch (mode) {
    case 'rich':
      return enabled.rich;
    case 'visual':
      return enabled.visual;
    case 'source':
      return enabled.source;
  }
};

/** True iff at least one mode is enabled — the invariant the store/UI keep. */
export const hasAnyEnabledMode = (enabled: EnabledModes): boolean => enabled.rich || enabled.visual || enabled.source;

/**
 * **The one enforcement point for #2435's rule.** Every load, every save and
 * every toggle funnels through here, which is why the type can no longer
 * represent "Visual and Block both enabled" in practice.
 *
 * Three things happen, in this order:
 *
 * 1. **Release coercion.** When `available` is false, Block is stripped. This is
 *    a real population — the web shipped a user-facing toggle — so it must be a
 *    load-time conversion, not a runtime filter over a set that still says
 *    `visual: true`.
 * 2. **Block restores Visual.** Turning Block off — whether by the dev toggle or
 *    by the coercion above — puts `rich` back on. Block took Visual's slot; when
 *    it leaves, the slot is Visual's again. Nobody is stranded in Source-only.
 * 3. **Block replaces Visual.** With Block on in a dev build, `rich` is cleared.
 *    That is what "replaces, not adds" means in data, and it is what keeps the
 *    picker at two entries rather than three.
 *
 * The ≥1-enabled invariant is defended last, against a corrupt store.
 */
export const normalizeEnabledModes = (enabled: EnabledModes, available: boolean): EnabledModes => {
  if (available && enabled.visual) return { rich: false, visual: true, source: enabled.source };
  // Block off (or not offerable): Visual comes back if Block held its slot.
  const next: EnabledModes = { rich: enabled.visual || enabled.rich, visual: false, source: enabled.source };
  return hasAnyEnabledMode(next) ? next : DEFAULT_ENABLED_MODES;
};

/** The enabled modes as a list in the fixed Visual · Block · Source order.
 *  Never longer than two entries once {@link normalizeEnabledModes} has run. */
export const enabledModeList = (enabled: EnabledModes): EditorModePreference[] =>
  MODE_ORDER.filter((mode) => isModeEnabled(enabled, mode));

/** The first enabled mode in Visual · Block · Source order. Callers guarantee
 *  at least one is enabled, so the `?? 'rich'` is only a type-level backstop. */
export const firstEnabledMode = (enabled: EnabledModes): EditorModePreference =>
  MODE_ORDER.find((mode) => isModeEnabled(enabled, mode)) ?? 'rich';

/** Constrain a default mode to an enabled one: if the requested mode is
 *  disabled, fall back to the first enabled mode (Visual · Block · Source).
 *  With Block stripped, a persisted `mode: 'visual'` therefore lands on `'rich'`
 *  — #2435's migration clause, expressed as one rule rather than a special case. */
export const constrainMode = (mode: EditorModePreference, enabled: EnabledModes): EditorModePreference =>
  isModeEnabled(enabled, mode) ? mode : firstEnabledMode(enabled);

/**
 * **What ⌘1 / ⌘2 / ⌘3 (Ctrl on Windows/Linux) select**, given the enabled set.
 *
 * The digits are STABLE, not positional: Visual has always been ⌘1 and Source
 * has always been ⌘3, and #2435 does not move either. What it does is give ⌘1 to
 * whichever mode holds the prose slot — Visual normally, Block in a development
 * build that has switched Block on — and leave **⌘2 permanently unbound**. ⌘2
 * was Block's own digit, and Block does not get to keep a digit of its own: it
 * inherits Visual's slot, and a slot is one key.
 *
 * Stable rather than positional matters because muscle memory is the whole point
 * of a digit shortcut. If the digits closed up as modes came and went, turning a
 * development flag on would move Source from ⌘3 to ⌘2 under someone's fingers,
 * and every screenshot and manual that says ⌘3 would quietly become wrong.
 *
 * Returns `null` for an unbound digit; callers must not swallow the key event in
 * that case — an unbound ⌘2 belongs to the browser, not to us.
 */
export const modeForDigit = (enabled: EnabledModes, digit: string): EditorModePreference | null => {
  switch (digit) {
    case '1':
      // The prose slot. `normalizeEnabledModes` guarantees at most one occupant.
      if (enabled.visual) return 'visual';
      return enabled.rich ? 'rich' : null;
    case '3':
      return enabled.source ? 'source' : null;
    default:
      return null;
  }
};

/**
 * **Who holds the prose slot** — the offered mode that is not Source.
 *
 * Visual normally; Block where a development build has put Block in Visual's
 * place (#2435). Never both: {@link normalizeEnabledModes} guarantees the
 * exclusion, which is what lets this be a lookup rather than a policy.
 *
 * Every two-position surface needs it — the phone's Visual ⇄ Source toggle, the
 * drafts bar's compacted pair, the Mac's `slotOneMode`. Each of those used to
 * name `'rich'` outright, and each would have silently collapsed to a
 * ONE-position control the moment Block took the slot: `'rich'` is not offered
 * then, so filtering by "is it enabled" drops the prose half entirely and leaves
 * a toggle with nothing to toggle to.
 */
export const proseMode = (enabled: EnabledModes): EditorModePreference => (enabled.visual ? 'visual' : 'rich');

/**
 * The inverse of {@link modeForDigit}: **which digit a mode currently answers
 * to**, 1-based, or `null` when it is not offered and therefore has no
 * shortcut. Menus render their own hint text, so they need to ask this rather
 * than quote the static keymap — the whole point of #2435 is that Block's
 * shortcut is not a constant. When Block has replaced Visual it answers to 1,
 * and nothing answers to 2 except Source.
 */
export const digitForMode = (enabled: EnabledModes, mode: EditorModePreference): number | null => {
  if (!isModeEnabled(enabled, mode)) return null;
  // Source is 3, and the prose slot's occupant — Visual, or Block when it has
  // replaced Visual — is 1. Nothing is ever 2.
  return mode === 'source' ? 3 : 1;
};

/**
 * Flip one mode on/off while keeping every invariant (#690 + #2435): never clear
 * the last enabled mode, keep Block and Visual mutually exclusive, and re-pin the
 * default mode to the first enabled one when the current default gets disabled.
 * Returns the next `{ enabledModes, mode }` (the same identity-preserving shape
 * the host stores). Pure — no dynamic indexing leaks to the app layer.
 *
 * Toggling `visual` on when `available` is false is a **no-op**: the release
 * build has no path to Block, including this one.
 */
export const toggleEnabledMode = (
  current: EnabledModes,
  defaultMode: EditorModePreference,
  mode: EditorModePreference,
  available: boolean,
): { enabledModes: EnabledModes; mode: EditorModePreference } => {
  if (mode === 'visual' && !available) return { enabledModes: current, mode: defaultMode };
  const flipped = !isModeEnabled(current, mode);
  // Block and Visual share one slot, so THIS toggle is really "which of the two
  // holds it" — flipping Block on takes Visual's place, flipping it off hands
  // the place back. Writing both bits here rather than leaning on
  // `normalizeEnabledModes` is deliberate: by the time the set is normalized the
  // fact that Block WAS on is gone, and a reader who turns it off would land in
  // Source-only instead of back in Visual.
  const requested: EnabledModes =
    mode === 'visual'
      ? { rich: !flipped, visual: flipped, source: current.source }
      : {
          rich: mode === 'rich' ? flipped : current.rich,
          visual: current.visual,
          source: mode === 'source' ? flipped : current.source,
        };
  // Never clear the last remaining mode — the toggle is a no-op there.
  if (!hasAnyEnabledMode(requested)) return { enabledModes: current, mode: defaultMode };
  const enabledModes = normalizeEnabledModes(requested, available);
  return { enabledModes, mode: constrainMode(defaultMode, enabledModes) };
};

/**
 * Read a persisted mode id, coercing anything unknown — and, in a release build,
 * Block — to a mode this build can actually render. `fallback` is the app's
 * default mode (Visual everywhere).
 */
export const coerceStoredMode = (
  stored: string | null,
  enabled: EnabledModes,
  fallback: EditorModePreference = 'rich',
): EditorModePreference => {
  const parsed = stored === 'visual' || stored === 'rich' || stored === 'source' ? stored : fallback;
  return constrainMode(parsed, enabled);
};
