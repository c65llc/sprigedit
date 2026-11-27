// Heading style (design 036 · R19 · 2) through the adapter: the core's
// `canonicalise_headings` and the style-aware heading toggle, reached the way
// the web reaches them. The rewrite rules themselves are the core's, pinned by
// its golden vectors; what this file pins is that the adapter passes the
// style through and degrades to today's behaviour without one.
import { describe, it, expect } from 'vitest';
import { initEditorCoreSyncForTests } from './test-init';
import { canonicaliseHeadings, createToolbarCore } from './index';

initEditorCoreSyncForTests();

describe('canonicaliseHeadings (036 · R19)', () => {
  it('normalises setext to ATX', () => {
    expect(canonicaliseHeadings('Title\n===\n\nSub\n---\n', 'atx')).toBe('# Title\n\n## Sub\n');
  });

  it('normalises ATX to setext for H1 and H2 only — setext has two levels', () => {
    expect(canonicaliseHeadings('# Title\n\n## Sub\n\n### Three\n', 'setext')).toBe(
      'Title\n=====\n\nSub\n---\n\n### Three\n',
    );
  });

  it('is idempotent', () => {
    const once = canonicaliseHeadings('Title\n===\n\n# Two\n', 'setext');
    expect(canonicaliseHeadings(once, 'setext')).toBe(once);
  });
});

describe('createToolbarCore — the heading toggle honours the style (036 · R19 · 2)', () => {
  it('writes setext for H1 and H2, ATX beyond, when the host says setext', () => {
    const core = createToolbarCore({ headingStyle: () => 'setext' });
    expect(core.toggleBlock('Title', { start: 0, end: 0 }, 'heading1').newSource).toBe('Title\n=====');
    expect(core.toggleBlock('Title', { start: 0, end: 0 }, 'heading2').newSource).toBe('Title\n-----');
    expect(core.toggleBlock('Title', { start: 0, end: 0 }, 'heading3').newSource).toBe('### Title');
  });

  it('reads the style at call time, so a flipped setting takes on the next toggle', () => {
    let style: 'atx' | 'setext' = 'atx';
    const core = createToolbarCore({ headingStyle: () => style });
    expect(core.toggleBlock('Title', { start: 0, end: 0 }, 'heading1').newSource).toBe('# Title');
    style = 'setext';
    expect(core.toggleBlock('Title', { start: 0, end: 0 }, 'heading1').newSource).toBe('Title\n=====');
  });

  it('writes ATX without a style, as it always has', () => {
    expect(createToolbarCore().toggleBlock('Title', { start: 0, end: 0 }, 'heading1').newSource).toBe('# Title');
  });
});
