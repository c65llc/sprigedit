import { describe, expect, it } from 'vitest';
import { FENCE_LANGUAGE_CHOICES, isOfferedLanguage } from './fence-source';

describe('FENCE_LANGUAGE_CHOICES', () => {
  it('leads with Plain text and offers each value once', () => {
    expect(FENCE_LANGUAGE_CHOICES[0]).toEqual({ label: 'Plain text', value: '' });
    const values = FENCE_LANGUAGE_CHOICES.map((c) => c.value);
    expect(new Set(values).size).toBe(values.length);
  });

  it('carries the markdown token as the value, not the display name', () => {
    // `ts` is what a fence says; `TypeScript` is what a reader is shown.
    expect(FENCE_LANGUAGE_CHOICES.find((c) => c.label === 'TypeScript')?.value).toBe('ts');
  });

  it('knows an info string it does not offer', () => {
    expect(isOfferedLanguage('ts')).toBe(true);
    expect(isOfferedLanguage('TS')).toBe(true);
    expect(isOfferedLanguage('')).toBe(true);
    expect(isOfferedLanguage('objective-c++')).toBe(false);
  });
});
