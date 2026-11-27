import { describe, it, expect } from 'vitest';
import { minimalSplice } from './text-splice';

/** Applies a splice, for round-trip assertions. */
const apply = (current: string, next: string): string => {
  const splice = minimalSplice(current, next);
  if (splice === null) return current;
  return current.slice(0, splice.from) + splice.insert + current.slice(splice.to);
};

describe('minimalSplice (#2178 incremental relay)', () => {
  it('returns null for equal strings', () => {
    expect(minimalSplice('abc', 'abc')).toBeNull();
    expect(minimalSplice('', '')).toBeNull();
  });

  it('degenerates to a single-character insert for a keystroke', () => {
    expect(minimalSplice('hello world', 'hello, world')).toEqual({ from: 5, to: 5, insert: ',' });
  });

  it('finds a single-character delete', () => {
    expect(minimalSplice('hello, world', 'hello world')).toEqual({ from: 5, to: 6, insert: '' });
  });

  it('finds a mid-document replacement', () => {
    expect(minimalSplice('# One\n\nbody', '# Two\n\nbody')).toEqual({ from: 2, to: 5, insert: 'Two' });
  });

  it('handles pure append and pure prepend', () => {
    expect(minimalSplice('abc', 'abcd')).toEqual({ from: 3, to: 3, insert: 'd' });
    expect(minimalSplice('abc', 'xabc')).toEqual({ from: 0, to: 0, insert: 'x' });
  });

  it('handles whole-document divergence (splice covers everything)', () => {
    expect(minimalSplice('abc', 'xyz')).toEqual({ from: 0, to: 3, insert: 'xyz' });
  });

  it('handles the empty ends', () => {
    expect(minimalSplice('', 'abc')).toEqual({ from: 0, to: 0, insert: 'abc' });
    expect(minimalSplice('abc', '')).toEqual({ from: 0, to: 3, insert: '' });
  });

  it('round-trips arbitrary pairs, including repeated-region traps', () => {
    const pairs: ReadonlyArray<readonly [string, string]> = [
      ['aaaa', 'aaa'],
      ['aaa', 'aaaa'],
      ['abab', 'ababab'],
      ['x\n\ny', 'x\n\n\ny'],
      ['line1\nline2\nline3', 'line1\nlineX\nline3'],
      ['🙂ab', '🙂🙃ab'],
    ];
    for (const [current, next] of pairs) {
      expect(apply(current, next)).toBe(next);
    }
  });

  it('never splits a surrogate pair', () => {
    const current = 'a🙂b';
    const next = 'a🙃b';
    const splice = minimalSplice(current, next)!;
    expect(apply(current, next)).toBe(next);
    // The spliced range covers whole code points.
    expect(splice.from).toBe(1);
    expect(splice.to).toBe(3);
  });
});
