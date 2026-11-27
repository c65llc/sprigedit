// Stripping the delimiters off a display-math block (design 014 · 3).
//
// The interesting cases are all about a block MID-TYPING: ADR 0014 keeps each
// spelling exactly as written, so this reader never normalises one into the
// other, and it must not eat a formula's last row just because the author has
// not typed the closing fence yet.

import { describe, it, expect } from 'vitest';
import { mathBlockBody } from './math-source';

describe('mathBlockBody', () => {
  it('strips a closed `$$` pair', () => {
    expect(mathBlockBody('$$\nx = 1\n$$')).toBe('x = 1');
  });

  it('strips a closed ```math fence, the other spelling of the same thing', () => {
    expect(mathBlockBody('```math\nx = 1\n```')).toBe('x = 1');
    expect(mathBlockBody('~~~math\nx = 1\n~~~')).toBe('x = 1');
  });

  it('keeps the last line of a block that is still being typed', () => {
    // THE case this function exists to get right: dropping the last line
    // unconditionally would delete a row of the formula the moment the author
    // pressed Enter, and it would come back when they typed the close.
    expect(mathBlockBody('$$\na = 1\nb = 2')).toBe('a = 1\nb = 2');
    expect(mathBlockBody('```math\na = 1\nb = 2')).toBe('a = 1\nb = 2');
  });

  it('keeps a multi-line formula intact', () => {
    expect(mathBlockBody('$$\na = 1\nb = 2\n$$')).toBe('a = 1\nb = 2');
  });

  it('hands back anything that is not a delimited block unchanged', () => {
    expect(mathBlockBody('x = 1')).toBe('x = 1');
    expect(mathBlockBody('  x = 1  ')).toBe('x = 1');
    // Two lines, but no opening delimiter — not ours to strip.
    expect(mathBlockBody('a = 1\nb = 2')).toBe('a = 1\nb = 2');
  });

  it('yields an empty body for a bare, empty pair', () => {
    expect(mathBlockBody('$$\n$$')).toBe('');
  });
});
