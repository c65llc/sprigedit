import { describe, expect, it } from 'vitest';
import { extractOutline, outlineWordCount } from './outline';

describe('extractOutline', () => {
  it('lists ATX headings with level, text, and line-start offsets', () => {
    const src = '# Title\n\nbody\n\n## Section two\n### Deep';
    expect(extractOutline(src)).toEqual([
      { level: 1, text: 'Title', offset: 0 },
      { level: 2, text: 'Section two', offset: 15 },
      { level: 3, text: 'Deep', offset: 30 },
    ]);
  });

  it('skips headings inside code fences (backtick and tilde, nested info strings)', () => {
    const src = '# Real\n```md\n# not a heading\n```\n~~~\n## also not\n~~~\n## Real two';
    expect(extractOutline(src).map((e) => e.text)).toEqual(['Real', 'Real two']);
  });

  it('a shorter marker does not close a longer fence (CommonMark closer rule)', () => {
    const src = '````\n```\n# still fenced\n````\n# out';
    expect(extractOutline(src).map((e) => e.text)).toEqual(['out']);
  });

  it('strips trailing closing hashes and requires a space after the marker', () => {
    const src = '## Closed ##\n#nospace\n####### seven is not a heading';
    expect(extractOutline(src)).toEqual([{ level: 2, text: 'Closed', offset: 0 }]);
  });

  it('counts UTF-16 units (emoji weigh 2) so offsets land on the heading line', () => {
    const src = '🙂🙂\n# After emoji';
    expect(extractOutline(src)).toEqual([{ level: 1, text: 'After emoji', offset: 5 }]);
  });

  it('lists setext headings at the text line, level 1 for = and 2 for - (036 R19, C1)', () => {
    const src = 'Title\n===\n\nSub\n---\n\n## Two';
    expect(extractOutline(src)).toEqual([
      { level: 1, text: 'Title', offset: 0 },
      { level: 2, text: 'Sub', offset: 11 },
      { level: 2, text: 'Two', offset: 20 },
    ]);
    // A rule with a blank above it, under a list item, or under a rule is a
    // rule; a fenced underline is code.
    expect(extractOutline('para\n\n---')).toEqual([]);
    expect(extractOutline('- item\n---')).toEqual([]);
    expect(extractOutline('---\n---')).toEqual([]);
    expect(extractOutline('```\nTitle\n===\n```')).toEqual([]);
  });

  it('returns empty for heading-free and empty documents', () => {
    expect(extractOutline('')).toEqual([]);
    expect(extractOutline('just prose\n\n- a list')).toEqual([]);
  });
});

describe('outlineWordCount', () => {
  it('counts whitespace-separated runs, whatever the whitespace', () => {
    expect(outlineWordCount('')).toBe(0);
    expect(outlineWordCount('   \n\t ')).toBe(0);
    expect(outlineWordCount('one')).toBe(1);
    expect(outlineWordCount('  one two\n\nthree\tfour  ')).toBe(4);
  });

  it('counts a run of punctuation or markup as a word, as Android does', () => {
    expect(outlineWordCount('# Title — done')).toBe(4);
  });
});
