import { describe, it, expect } from 'vitest';
import {
  DEFAULT_ENABLED_MODES,
  MODE_ORDER,
  coerceStoredMode,
  constrainMode,
  enabledModeList,
  firstEnabledMode,
  hasAnyEnabledMode,
  isModeEnabled,
  digitForMode,
  modeForDigit,
  normalizeEnabledModes,
  proseMode,
  toggleEnabledMode,
  type EnabledModes,
} from './editor-modes';

// The two build flavours, named rather than boolean-literal at every call site.
const DEV = true;
const RELEASE = false;

const set = (rich: boolean, visual: boolean, source: boolean): EnabledModes => ({ rich, visual, source });

describe('normalizeEnabledModes', () => {
  it('strips Block in a release build and gives the slot back to Visual (#2435 migration)', () => {
    expect(normalizeEnabledModes(set(false, true, true), RELEASE)).toEqual(set(true, false, true));
  });

  it('strips Block even when Visual was somehow also on', () => {
    expect(normalizeEnabledModes(set(true, true, true), RELEASE)).toEqual(set(true, false, true));
  });

  it('lets Block REPLACE Visual in a dev build — never join it', () => {
    expect(normalizeEnabledModes(set(true, true, true), DEV)).toEqual(set(false, true, true));
  });

  it('cannot represent Visual and Block both enabled, under either flavour', () => {
    for (const available of [DEV, RELEASE]) {
      for (const rich of [true, false]) {
        for (const visual of [true, false]) {
          for (const source of [true, false]) {
            const result = normalizeEnabledModes(set(rich, visual, source), available);
            expect(result.rich && result.visual).toBe(false);
            expect(hasAnyEnabledMode(result)).toBe(true);
          }
        }
      }
    }
  });

  it('leaves a Block-free set alone', () => {
    expect(normalizeEnabledModes(set(true, false, false), RELEASE)).toEqual(set(true, false, false));
    expect(normalizeEnabledModes(set(false, false, true), DEV)).toEqual(set(false, false, true));
  });

  it('falls back to the defaults when a corrupt store enabled nothing', () => {
    expect(normalizeEnabledModes(set(false, false, false), DEV)).toEqual(DEFAULT_ENABLED_MODES);
  });

  it('is symmetric — normalizing an already-normal set changes nothing', () => {
    for (const available of [DEV, RELEASE]) {
      for (const start of [set(true, false, true), set(false, true, true), set(false, false, true)]) {
        const once = normalizeEnabledModes(start, available);
        expect(normalizeEnabledModes(once, available)).toEqual(once);
      }
    }
  });
});

describe('enabledModeList', () => {
  it('offers exactly two entries with Block on — Block · Source, never three', () => {
    expect(enabledModeList(normalizeEnabledModes(set(true, true, true), DEV))).toEqual(['visual', 'source']);
  });

  it('offers Visual · Source in a release build even when Block was persisted on', () => {
    expect(enabledModeList(normalizeEnabledModes(set(false, true, true), RELEASE))).toEqual(['rich', 'source']);
  });

  it('keeps the fixed Visual · Block · Source order', () => {
    expect(MODE_ORDER).toEqual(['rich', 'visual', 'source']);
  });
});

describe('modeForDigit', () => {
  it('binds ⌘1 to Visual and ⌘3 to Source by default; ⌘2 is unbound', () => {
    const enabled = DEFAULT_ENABLED_MODES;
    expect(modeForDigit(enabled, '1')).toBe('rich');
    expect(modeForDigit(enabled, '2')).toBeNull();
    expect(modeForDigit(enabled, '3')).toBe('source');
  });

  it('gives Block ⌘1 when it has replaced Visual, and leaves Source on ⌘3', () => {
    const enabled = normalizeEnabledModes(set(true, true, true), DEV);
    expect(modeForDigit(enabled, '1')).toBe('visual');
    expect(modeForDigit(enabled, '2')).toBeNull();
    expect(modeForDigit(enabled, '3')).toBe('source');
  });

  it("keeps ⌘2 unbound under every set, because ⌘2 was Block's", () => {
    for (const available of [DEV, RELEASE]) {
      for (const start of [set(true, false, true), set(false, true, true), set(false, false, true)]) {
        expect(modeForDigit(normalizeEnabledModes(start, available), '2')).toBeNull();
      }
    }
  });

  it('never resolves Block from any digit in a release build', () => {
    const enabled = normalizeEnabledModes(set(false, true, true), RELEASE);
    for (const digit of ['1', '2', '3', '4', '9']) expect(modeForDigit(enabled, digit)).not.toBe('visual');
  });

  it("is unbound for a disabled mode's digit", () => {
    expect(modeForDigit(set(true, false, false), '3')).toBeNull();
    expect(modeForDigit(set(false, false, true), '1')).toBeNull();
  });

  it('is unbound for a non-digit or a zero', () => {
    expect(modeForDigit(DEFAULT_ENABLED_MODES, '0')).toBeNull();
    expect(modeForDigit(DEFAULT_ENABLED_MODES, 'a')).toBeNull();
    expect(modeForDigit(DEFAULT_ENABLED_MODES, '')).toBeNull();
    expect(modeForDigit(DEFAULT_ENABLED_MODES, '1.5')).toBeNull();
  });
});

describe('proseMode', () => {
  it('is Visual by default and Block when Block has taken the slot', () => {
    expect(proseMode(DEFAULT_ENABLED_MODES)).toBe('rich');
    expect(proseMode(normalizeEnabledModes(set(true, true, true), DEV))).toBe('visual');
  });

  it('always names an OFFERED mode, so a two-position control never collapses', () => {
    for (const available of [DEV, RELEASE]) {
      for (const start of [set(true, false, true), set(false, true, true), set(true, true, true)]) {
        const enabled = normalizeEnabledModes(start, available);
        expect(isModeEnabled(enabled, proseMode(enabled))).toBe(true);
      }
    }
  });
});

describe('digitForMode', () => {
  it('is the inverse of modeForDigit under both flavours', () => {
    for (const enabled of [DEFAULT_ENABLED_MODES, normalizeEnabledModes(set(true, true, true), DEV)]) {
      for (const mode of enabledModeList(enabled)) {
        const digit = digitForMode(enabled, mode);
        expect(digit).not.toBeNull();
        expect(modeForDigit(enabled, String(digit))).toBe(mode);
      }
    }
  });

  it("gives Block ⌘1 when it holds Visual's slot, and Visual none", () => {
    const enabled = normalizeEnabledModes(set(true, true, true), DEV);
    expect(digitForMode(enabled, 'visual')).toBe(1);
    expect(digitForMode(enabled, 'rich')).toBeNull();
    // Source does NOT close up to 2 — a digit shortcut is muscle memory.
    expect(digitForMode(enabled, 'source')).toBe(3);
  });

  it('gives Block no digit at all in a release build', () => {
    expect(digitForMode(normalizeEnabledModes(set(false, true, true), RELEASE), 'visual')).toBeNull();
  });
});

describe('toggleEnabledMode', () => {
  it('refuses to turn Block on in a release build', () => {
    const before = DEFAULT_ENABLED_MODES;
    expect(toggleEnabledMode(before, 'rich', 'visual', RELEASE)).toEqual({ enabledModes: before, mode: 'rich' });
  });

  it('turning Block on in a dev build clears Visual and moves the default onto Block', () => {
    expect(toggleEnabledMode(DEFAULT_ENABLED_MODES, 'rich', 'visual', DEV)).toEqual({
      enabledModes: set(false, true, true),
      mode: 'visual',
    });
  });

  it('turning Block off restores Visual and moves the default back', () => {
    expect(toggleEnabledMode(set(false, true, true), 'visual', 'visual', DEV)).toEqual({
      enabledModes: set(true, false, true),
      mode: 'rich',
    });
  });

  it('still refuses to clear the last enabled mode', () => {
    const only = set(false, false, true);
    expect(toggleEnabledMode(only, 'source', 'source', DEV)).toEqual({ enabledModes: only, mode: 'source' });
  });

  it('leaves the Visual/Source toggles working as before', () => {
    expect(toggleEnabledMode(DEFAULT_ENABLED_MODES, 'rich', 'source', RELEASE)).toEqual({
      enabledModes: set(true, false, false),
      mode: 'rich',
    });
    expect(toggleEnabledMode(DEFAULT_ENABLED_MODES, 'rich', 'rich', RELEASE)).toEqual({
      enabledModes: set(false, false, true),
      mode: 'source',
    });
  });

  it('is its own inverse for Block — on then off is back where it started', () => {
    const on = toggleEnabledMode(DEFAULT_ENABLED_MODES, 'rich', 'visual', DEV);
    expect(toggleEnabledMode(on.enabledModes, on.mode, 'visual', DEV)).toEqual({
      enabledModes: DEFAULT_ENABLED_MODES,
      mode: 'rich',
    });
  });
});

describe('coerceStoredMode', () => {
  it("turns a persisted mode:'visual' into Visual in a release build", () => {
    const enabled = normalizeEnabledModes(set(false, true, true), RELEASE);
    expect(coerceStoredMode('visual', enabled)).toBe('rich');
  });

  it('keeps Block when the build offers it', () => {
    const enabled = normalizeEnabledModes(set(false, true, true), DEV);
    expect(coerceStoredMode('visual', enabled)).toBe('visual');
  });

  it('falls back for an unknown or missing id', () => {
    expect(coerceStoredMode(null, DEFAULT_ENABLED_MODES)).toBe('rich');
    expect(coerceStoredMode('outline', DEFAULT_ENABLED_MODES)).toBe('rich');
    expect(coerceStoredMode(null, DEFAULT_ENABLED_MODES, 'source')).toBe('source');
  });
});

describe('the accessors #2435 did not change', () => {
  it('isModeEnabled reads each field without dynamic indexing', () => {
    const enabled = set(true, false, true);
    expect(isModeEnabled(enabled, 'rich')).toBe(true);
    expect(isModeEnabled(enabled, 'visual')).toBe(false);
    expect(isModeEnabled(enabled, 'source')).toBe(true);
  });

  it('firstEnabledMode and constrainMode follow the fixed order', () => {
    expect(firstEnabledMode(set(false, true, true))).toBe('visual');
    expect(firstEnabledMode(set(false, false, false))).toBe('rich');
    expect(constrainMode('visual', set(true, false, true))).toBe('rich');
    expect(constrainMode('source', set(true, false, true))).toBe('source');
  });
});
