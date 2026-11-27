import { describe, it, expect } from 'vitest';
import { BLOCK_MODE_AVAILABLE, modeShortcut } from './block-mode';

describe('modeShortcut', () => {
  it('gives the prose slot ⌘1 and Source ⌘3, whichever mode holds the prose slot', () => {
    expect(modeShortcut({ rich: true, visual: false, source: true }, 'rich')).toBe('Mod-1');
    expect(modeShortcut({ rich: true, visual: false, source: true }, 'source')).toBe('Mod-3');
    // Block replaces Visual and inherits its key, never ⌘2 (#2435).
    expect(modeShortcut({ rich: false, visual: true, source: true }, 'visual')).toBe('Mod-1');
  });

  it('has no key for a mode the set does not offer', () => {
    expect(modeShortcut({ rich: true, visual: false, source: true }, 'visual')).toBeUndefined();
    expect(modeShortcut({ rich: true, visual: false, source: false }, 'source')).toBeUndefined();
  });
});

describe('BLOCK_MODE_AVAILABLE', () => {
  it('is the bundler’s development flag', () => {
    expect(BLOCK_MODE_AVAILABLE).toBe(import.meta.env.DEV);
  });
});
