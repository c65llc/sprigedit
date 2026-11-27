import { describe, it, expect } from 'vitest';
import { toCmBlocks, toCmRange, toCharRange, toCmSpans } from './offset';

describe('toCmBlocks (editor-core char offsets → CodeMirror UTF-16 positions)', () => {
  it('passes BMP offsets through unchanged', () => {
    const blocks = [
      { sourceRange: { start: 0, end: 5 }, kind: 'paragraph' as const },
      { sourceRange: { start: 7, end: 11 }, kind: 'list' as const },
    ];
    expect(toCmBlocks(blocks, 'alpha\n\nbeta')).toEqual([
      { start: 0, end: 5, kind: 'paragraph' },
      { start: 7, end: 11, kind: 'list' },
    ]);
  });

  it('converts offsets to UTF-16 across an astral character', () => {
    // "💡x": 💡 is 1 code point / 2 UTF-16 units; x is char index 1 / UTF-16 index 2.
    expect(toCmBlocks([{ sourceRange: { start: 0, end: 2 }, kind: 'paragraph' }], '💡x')).toEqual([
      { start: 0, end: 3, kind: 'paragraph' },
    ]);
  });

  it('clamps an out-of-range offset to the document length', () => {
    expect(toCmBlocks([{ sourceRange: { start: 0, end: 99 }, kind: 'paragraph' }], 'hi')).toEqual([
      { start: 0, end: 2, kind: 'paragraph' },
    ]);
  });

  it('returns an empty list for no blocks', () => {
    expect(toCmBlocks([], 'anything')).toEqual([]);
  });
});

describe('toCmRange (editor-core char range → CodeMirror UTF-16 range)', () => {
  it('passes BMP ranges through unchanged', () => {
    expect(toCmRange({ start: 2, end: 5 }, 'alpha beta')).toEqual({ start: 2, end: 5 });
  });

  it('shifts offsets past an astral character', () => {
    // "💡xy": char offsets x=1, y=2 sit at UTF-16 2 and 3.
    expect(toCmRange({ start: 1, end: 3 }, '💡xy')).toEqual({ start: 2, end: 4 });
  });

  it('clamps out-of-range offsets to the UTF-16 length', () => {
    expect(toCmRange({ start: 0, end: 99 }, '💡x')).toEqual({ start: 0, end: 3 });
  });

  it('handles an empty source', () => {
    expect(toCmRange({ start: 0, end: 0 }, '')).toEqual({ start: 0, end: 0 });
  });
});

describe('toCharRange (CodeMirror UTF-16 range → editor-core char range)', () => {
  it('passes BMP ranges through unchanged', () => {
    expect(toCharRange({ start: 2, end: 5 }, 'alpha beta')).toEqual({ start: 2, end: 5 });
  });

  it('shifts offsets past an astral character', () => {
    // "💡xy": UTF-16 offsets 2..4 cover "xy", char offsets 1..3.
    expect(toCharRange({ start: 2, end: 4 }, '💡xy')).toEqual({ start: 1, end: 3 });
  });

  it('round-trips with toCmRange across mixed text', () => {
    const source = 'a💡b💡c';
    const char = { start: 1, end: 4 }; // 💡b💡
    expect(toCharRange(toCmRange(char, source), source)).toEqual(char);
  });

  it('clamps out-of-range offsets to the character length', () => {
    expect(toCharRange({ start: 0, end: 99 }, '💡x')).toEqual({ start: 0, end: 2 });
  });

  it('rounds a mid-surrogate-pair offset up to the next character boundary', () => {
    // UTF-16 offset 1 splits 💡; the next character boundary is char 1 ("x").
    expect(toCharRange({ start: 1, end: 3 }, '💡x')).toEqual({ start: 1, end: 2 });
  });

  it('handles an empty source', () => {
    expect(toCharRange({ start: 0, end: 0 }, '')).toEqual({ start: 0, end: 0 });
  });
});

describe('toCmSpans (editor-core char-offset highlight spans → CodeMirror UTF-16)', () => {
  it('passes BMP spans through unchanged, kind preserved', () => {
    const spans = [
      { range: { start: 0, end: 2 }, kind: 'boldDelimiter' as const },
      { range: { start: 2, end: 6 }, kind: 'boldContent' as const },
    ];
    expect(toCmSpans(spans, '**bold**')).toEqual([
      { start: 0, end: 2, kind: 'boldDelimiter' },
      { start: 2, end: 6, kind: 'boldContent' },
    ]);
  });

  it('shifts offsets past an astral character', () => {
    // "💡 **b**": 💡 is 1 char / 2 UTF-16 units, so everything after shifts +1.
    const spans = [
      { range: { start: 0, end: 2 }, kind: 'bodyText' as const },
      { range: { start: 2, end: 4 }, kind: 'boldDelimiter' as const },
      { range: { start: 4, end: 5 }, kind: 'boldContent' as const },
      { range: { start: 5, end: 7 }, kind: 'boldDelimiter' as const },
    ];
    expect(toCmSpans(spans, '💡 **b**')).toEqual([
      { start: 0, end: 3, kind: 'bodyText' },
      { start: 3, end: 5, kind: 'boldDelimiter' },
      { start: 5, end: 6, kind: 'boldContent' },
      { start: 6, end: 8, kind: 'boldDelimiter' },
    ]);
  });

  it('preserves headingLevel and omits it when absent', () => {
    const spans = [
      { range: { start: 0, end: 2 }, kind: 'headingMarker' as const },
      { range: { start: 2, end: 7 }, kind: 'headingText' as const, headingLevel: 1 },
    ];
    const out = toCmSpans(spans, '# Title');
    expect(out[1]).toEqual({ start: 2, end: 7, kind: 'headingText', headingLevel: 1 });
    expect(out[0] !== undefined && 'headingLevel' in out[0]).toBe(false);
  });

  it('returns an empty list for no spans', () => {
    expect(toCmSpans([], 'anything')).toEqual([]);
  });
});
