import { describe, it, expect, vi, afterEach } from 'vitest';
import { EditorState, EditorSelection } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { history, undo, redo, undoDepth } from '@codemirror/commands';

// Count JS→wasm `parseGfmTable` crossings (#1028) while keeping the REAL parse
// behavior (the TableWidget needs a genuine `GfmTable`). The mock delegates to
// the actual `./gfm-table` re-export and increments a hoisted counter, so a test
// can assert that an unchanged block is NOT re-parsed on a keystroke.
const { tableParseCount } = vi.hoisted(() => ({ tableParseCount: { n: 0 } }));
vi.mock('./gfm-table', async (importActual) => {
  const actual = await importActual<typeof import('./gfm-table')>();
  return {
    ...actual,
    parseGfmTable: (source: string) => {
      tableParseCount.n += 1;
      return actual.parseGfmTable(source);
    },
  };
});

import {
  richMode,
  footnoteReferencePos,
  isBlockPrefixRun,
  type RichRun,
  type RichRunClass,
  type RichBlockProjection,
} from './rich-mode';
import { type VisualBlock } from './visual-mode';
import { settleVisualMode } from './visual-shared';
import { markdownEditorExtensions, reconfigureEditorMode, type EditorMode } from './editor-extensions';

// The same deterministic blank-line segmenter the visual-mode tests inject —
// these suites assert the seamless Rich-mode surface contract (conceal/substitute
// policy, atomic markers, cache discipline), not the core's parsing.
/**
 * A blank-line segmenter standing in for the core's, with just enough KIND to
 * exercise 033 · finding 10's amendment to S4 · 5 — the caret-block boundary is
 * drawn for containers (list, quote) and not for prose (paragraph, heading).
 * The real answer comes from the core; this only has to agree with it on the
 * four shapes these tests use.
 */
const blockKind = (chunk: string): NonNullable<VisualBlock['kind']> => {
  const first = chunk.split('\n')[0] ?? '';
  if (/^\s*>/.test(first)) return 'quote';
  if (/^\s*(?:[-*+]\s|\d+[.)]\s)/.test(first)) return 'list';
  if (/^\s*#{1,6}\s/.test(first)) return 'heading';
  return 'paragraph';
};

const blockSegment = (source: string): VisualBlock[] => {
  const blocks: VisualBlock[] = [];
  let offset = 0;
  for (const chunk of source.split('\n\n')) {
    if (chunk.trim().length > 0) blocks.push({ start: offset, end: offset + chunk.length, kind: blockKind(chunk) });
    offset += chunk.length + 2;
  }
  return blocks;
};

const run = (
  start: number,
  end: number,
  kind: RichRun['kind'],
  cls: RichRunClass,
  extra?: Partial<RichRun>,
): RichRun => ({
  start,
  end,
  kind,
  class: cls,
  ...extra,
});

const RULE = '─'.repeat(24);

// Hand-authored projections mirroring the shared core's `rich_projection`
// (golden vectors in crates/amicus-editor/tests/vectors.json): runs cover the
// block source contiguously; markers conceal/substitute, content copies. These
// are seamless — there is NO caret-dependent variant (markers never reveal).
const PROJECTIONS: Record<string, RichBlockProjection> = {
  '**bold** tail': {
    text: 'bold tail',
    affordance: 'none',
    runs: [
      run(0, 2, 'concealed', 'plain'),
      run(2, 6, 'copied', 'boldContent'),
      run(6, 8, 'concealed', 'plain'),
      run(8, 13, 'copied', 'plain'),
    ],
  },
  '*i* and `c`': {
    text: 'i and c',
    affordance: 'none',
    runs: [
      run(0, 1, 'concealed', 'plain'),
      run(1, 2, 'copied', 'italicContent'),
      run(2, 3, 'concealed', 'plain'),
      run(3, 8, 'copied', 'plain'),
      run(8, 9, 'concealed', 'plain'),
      run(9, 10, 'copied', 'codeContent'),
      run(10, 11, 'concealed', 'plain'),
    ],
  },
  '# Title': {
    text: 'Title',
    affordance: 'none',
    runs: [run(0, 2, 'concealed', 'plain'), run(2, 7, 'copied', 'headingText', { headingLevel: 1 })],
  },
  '> quoted': {
    text: '▎ quoted',
    affordance: 'none',
    runs: [run(0, 2, 'substituted', 'quoteBar', { text: '▎ ' }), run(2, 8, 'copied', 'quoteText')],
  },
  '- item': {
    text: '– item',
    affordance: 'none',
    runs: [run(0, 2, 'substituted', 'bulletMarker', { text: '– ' }), run(2, 6, 'copied', 'plain')],
  },
  '1. one': {
    text: '1. one',
    affordance: 'none',
    runs: [run(0, 3, 'copied', 'orderedMarker'), run(3, 6, 'copied', 'plain')],
  },
  '- [ ] task': {
    text: '- [ ] task',
    affordance: 'none',
    runs: [run(0, 2, 'copied', 'taskMarker'), run(2, 10, 'copied', 'plain')],
  },
  '- [x] task': {
    text: '- [x] task',
    affordance: 'none',
    runs: [run(0, 2, 'copied', 'taskMarker'), run(2, 10, 'copied', 'plain')],
  },
  '- [ ]': {
    text: '- [ ]',
    affordance: 'none',
    runs: [run(0, 2, 'copied', 'taskMarker'), run(2, 5, 'copied', 'plain')],
  },
  // Committed block prefixes with nothing after them (043 · #2, D-385 as
  // amended) — the core's answers: `# ` conceals whole, `- ` and `> `
  // substitute their stand-ins, `1. ` copies its ordinal.
  '# ': { text: '', affordance: 'none', runs: [run(0, 2, 'concealed', 'plain')] },
  '### ': { text: '', affordance: 'none', runs: [run(0, 4, 'concealed', 'plain')] },
  '- ': {
    text: '– ',
    affordance: 'none',
    runs: [run(0, 2, 'substituted', 'bulletMarker', { text: '– ' })],
  },
  '> ': {
    text: '▎ ',
    affordance: 'none',
    runs: [run(0, 2, 'substituted', 'quoteBar', { text: '▎ ' })],
  },
  // The uncommitted forms the core draws as markers anyway (`>` is a quote).
  '>': { text: '▎', affordance: 'none', runs: [run(0, 1, 'substituted', 'quoteBar', { text: '▎' })] },
  '---': {
    text: RULE,
    affordance: 'none',
    runs: [run(0, 3, 'substituted', 'rule', { text: RULE })],
  },
  // Block-affordance fixtures (#1230): the Rust core classifies these via
  // `projection.affordance`; Rich mode branches on that field (NOT a re-scan).
  '```js\nlet x\n```': {
    text: '```js\nlet x\n```',
    affordance: 'codeFence',
    runs: [run(0, 15, 'copied', 'plain')],
  },
  // A fence with no info string. It still gets a head (design 015 · 2) — that
  // is where a language is chosen, so the block without one needs it most.
  '```\nplain\n```': {
    text: '```\nplain\n```',
    affordance: 'codeFence',
    runs: [run(0, 13, 'copied', 'plain')],
  },
  '![alt](u.png)': {
    text: '![alt](u.png)',
    affordance: 'image',
    runs: [run(0, 13, 'copied', 'plain')],
  },
  // B3 #1627: a pp-block typed fence — the core classifies it `ppBlock`; the
  // widget shows whatever the HOST's renderBlock emits (the wiki's WikiBlock,
  // Edit's plain code fence), so the mode itself stays app-agnostic.
  '```pp-block type=callout variant=info\nok\n```': {
    text: '```pp-block type=callout variant=info\nok\n```',
    affordance: 'ppBlock',
    runs: [run(0, 44, 'copied', 'plain')],
  },
  'see [GH](http://x) now': {
    text: 'see GH now',
    affordance: 'none',
    runs: [
      run(0, 4, 'copied', 'plain'),
      run(4, 5, 'concealed', 'plain'),
      run(5, 7, 'copied', 'linkText'),
      run(7, 9, 'concealed', 'plain'),
      run(9, 17, 'concealed', 'plain'),
      run(17, 18, 'concealed', 'plain'),
      run(18, 22, 'copied', 'plain'),
    ],
  },
  // A `[[id|Title]]` wikilink (#2065), exactly as the core now projects it: the
  // brackets, the pipe AND the raw id conceal; only the Title survives, on the
  // link class. (Core vector: "richProjection: a wikilink shows its title and
  // conceals its raw id".)
  // design 029 · F2 (#2674): a paragraph the author hard-wrapped at the source's
  // own margin. The newline at 14 is a CommonMark SOFT break, so with `softWrap`
  // on the core substitutes one space for it and the rest copies — exactly the
  // shape the golden vector pins (`kind: 'substituted'`, one source character,
  // one rich character). Every other test in this file mounts a doc with no
  // soft-break run, which is the default and the un-joined rendering.
  'It is also the\none we have never measured twice.': {
    text: 'It is also the one we have never measured twice.',
    affordance: 'none',
    runs: [
      run(0, 14, 'copied', 'plain'),
      run(14, 15, 'substituted', 'softBreak', { text: ' ' }),
      run(15, 48, 'copied', 'plain'),
    ],
  },
  'see [[shells|the shells]] ok': {
    text: 'see the shells ok',
    affordance: 'none',
    runs: [
      run(0, 4, 'copied', 'plain'),
      run(4, 6, 'concealed', 'plain'),
      run(6, 12, 'concealed', 'plain'),
      run(12, 13, 'concealed', 'plain'),
      run(13, 23, 'copied', 'wikilinkText'),
      run(23, 25, 'concealed', 'plain'),
      run(25, 28, 'copied', 'plain'),
    ],
  },
};

/** Lookup projector with a whole-block plain fallback for unknown prose. */
const fakeProjection = (source: string): RichBlockProjection =>
  PROJECTIONS[source] ?? { text: source, affordance: 'none', runs: [run(0, source.length, 'copied', 'plain')] };

const renderHtml = (src: string): string => `<p>${src}</p>`;

// The UI receives these operations from the Rust adapter in production. This
// deliberately tiny fake only supplies ranges/mutation for the fixed fences in
// this UI suite; CommonMark edge cases are tested in `amicus-editor`.
const testFence = {
  parse: (source: string) => {
    const openingEnd = source.indexOf('\n');
    if (openingEnd < 3) return null;
    const opening = source.slice(0, openingEnd);
    const match = /^ {0,3}(`{3,}|~{3,})([^\s,{]*)/.exec(opening);
    if (match === null) return null;
    const closingStart = source.lastIndexOf('\n') + 1;
    const hasClosing = closingStart > 0 && closingStart < source.length;
    return {
      info: opening.slice((match[0]?.length ?? opening.length) - (match[2]?.length ?? 0)).trim(),
      language: match[2] ?? '',
      openingRange: { start: 0, end: openingEnd },
      ...(hasClosing ? { closingRange: { start: closingStart, end: source.length } } : {}),
    };
  },
  setLanguage: (source: string, language: string) => {
    const openingEnd = source.indexOf('\n');
    const opening = source.slice(0, openingEnd);
    const match = /^( {0,3}(?:`{3,}|~{3,}))([^\s,{]*)/.exec(opening);
    return match === null
      ? null
      : `${match[1]}${language}${source.slice((match[1]?.length ?? 0) + (match[2]?.length ?? 0))}`;
  },
};

const mount = (doc: string, selection?: number) => {
  const segment = vi.fn(blockSegment);
  const renderBlock = vi.fn(renderHtml);
  const richProjection = vi.fn(fakeProjection);
  const view = new EditorView({
    state: EditorState.create({
      doc,
      ...(selection !== undefined ? { selection: { anchor: selection } } : {}),
      extensions: [richMode({ segment, renderBlock, richProjection, fence: testFence })],
    }),
    parent: document.body,
  });
  return { view, segment, renderBlock, richProjection };
};

const text = (view: EditorView): string => view.contentDOM.textContent ?? '';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('richMode — seamless inline conceal (markers never reveal)', () => {
  it('conceals ** delimiters and styles the content, caret OUTSIDE', () => {
    const { view } = mount('**bold** tail', 11); // caret in ' tail'
    expect(text(view)).toBe('bold tail');
    expect(view.contentDOM.querySelector('.cm-rich-strong')?.textContent).toBe('bold');
    view.destroy();
  });

  it('still conceals the ** delimiters with the caret INSIDE the bold (the seamless departure)', () => {
    const { view } = mount('**bold** tail', 4); // caret inside "bold"
    expect(text(view)).toBe('bold tail'); // markers stay hidden — no reveal-on-caret
    expect(view.contentDOM.querySelector('.cm-rich-strong')?.textContent).toBe('bold');
    view.destroy();
  });

  it('conceals italic and inline-code markers regardless of caret position', () => {
    const inside = mount('*i* and `c`', 1); // caret in the italic
    expect(text(inside.view)).toBe('i and c');
    expect(inside.view.contentDOM.querySelector('.cm-rich-em')?.textContent).toBe('i');
    expect(inside.view.contentDOM.querySelector('.cm-rich-code')?.textContent).toBe('c');
    inside.view.destroy();
  });

  it('marks concealed markers as atomic ranges (so the caret skips them)', () => {
    const { view } = mount('**bold** tail', 0);
    // The opening `**` [0,2) and closing `**` [6,8) are registered atomic, so CM
    // cursor motion / selection / backspace treat each marker as one unit.
    const fns = view.state.facet(EditorView.atomicRanges);
    const covers = (from: number, to: number): boolean =>
      fns.some((fn) => {
        let hit = false;
        fn(view).between(from, to, (af, at) => {
          if (af === from && at === to) hit = true;
        });
        return hit;
      });
    expect(covers(0, 2)).toBe(true);
    expect(covers(6, 8)).toBe(true);
    view.destroy();
  });
});

describe('richMode — block markers substitute glyphs (matching native)', () => {
  it('heading: # concealed, line scaled, caret on the line keeps it concealed', () => {
    const { view } = mount('# Title\n\nbody', 3); // caret on the heading line
    const line = view.contentDOM.querySelector('.cm-line');
    expect(line?.textContent).toBe('Title'); // '# ' stays concealed while editing
    expect(line?.classList.contains('cm-rich-line-h1')).toBe(true);
    view.destroy();
  });

  it('quote: > substituted by a ▎ glyph, content styled quotetext', () => {
    const { view } = mount('> quoted\n\nafter', 4); // caret on the quote line
    expect(view.contentDOM.querySelector('.cm-rich-quotebar')?.textContent).toBe('▎ ');
    expect(view.contentDOM.querySelector('.cm-rich-quotetext')?.textContent).toBe('quoted');
    expect(text(view)).toContain('▎ quoted');
    view.destroy();
  });

  it('bullet: - substituted by a – glyph inline', () => {
    const { view } = mount('- item\n\nafter', 9);
    expect(view.contentDOM.querySelector('.cm-rich-bullet')?.textContent).toBe('– ');
    expect(text(view)).toContain('– item');
    view.destroy();
  });

  it('ordered markers stay visible (an authored value), restyled as cm-rich-olmarker', () => {
    const { view } = mount('1. one\n\nafter', 9);
    expect(view.contentDOM.querySelector('.cm-rich-olmarker')?.textContent).toBe('1. ');
    expect(view.contentDOM.querySelector('.cm-rich-bullet')).toBeNull();
    view.destroy();
  });

  it('horizontal rule: --- substituted by a drawn-rule glyph', () => {
    const { view } = mount('---\n\nafter', 7); // caret in the trailing prose
    expect(view.contentDOM.querySelector('.cm-rich-rule')?.textContent).toBe(RULE);
    view.destroy();
  });

  it('…but shows its source while the caret is ON it (a fully-replaced line)', () => {
    // A rule line is nothing BUT its marker, so replacing it leaves the caret's
    // line with no real text — unreadable, and (in a real browser) unsafe to
    // type against. See `caretLineFullyReplaced`.
    const { view } = mount('---\n\nafter', 1);
    expect(view.contentDOM.querySelector('.cm-rich-rule')).toBeNull();
    expect(view.contentDOM.textContent).toContain('---');
    view.destroy();
  });

  it('layout classes ride the LINE (#1977): quote / list / rule lines are tagged', () => {
    // The hanging-gutter geometry and the full-height quote bar are CSS
    // treatments keyed off these classes; the glyphs above stay the marker
    // content (golden-vector pinned), so only the geometry converges.
    const quote = mount('> quoted\n\nafter', 4);
    expect(quote.view.contentDOM.querySelector('.cm-line')?.classList.contains('cm-rich-line-quote')).toBe(true);
    quote.view.destroy();

    const bullet = mount('- item\n\nafter', 9);
    expect(bullet.view.contentDOM.querySelector('.cm-line')?.classList.contains('cm-rich-line-li')).toBe(true);
    bullet.view.destroy();

    const ordered = mount('1. one\n\nafter', 9);
    expect(ordered.view.contentDOM.querySelector('.cm-line')?.classList.contains('cm-rich-line-li')).toBe(true);
    ordered.view.destroy();

    const rule = mount('---\n\nafter', 1);
    expect(rule.view.contentDOM.querySelector('.cm-line')?.classList.contains('cm-rich-line-rule')).toBe(true);
    rule.view.destroy();
  });
});

describe('richMode — task lists (seamless checkbox)', () => {
  it('renders a live checkbox even with the caret on the task line (no reveal)', () => {
    const { view } = mount('- [ ] task\n\nafter', 4); // caret INSIDE the task line
    const box = view.contentDOM.querySelector<HTMLInputElement>('input.cm-rich-task__box');
    expect(box).not.toBeNull();
    expect(box?.checked).toBe(false);
    expect(text(view)).not.toContain('[ ]'); // marker stays replaced — seamless
    expect(view.contentDOM.querySelector('.cm-line.cm-rich-line-task')).not.toBeNull();
    view.destroy();
  });

  it('a checked task renders a checked box and a done line class', () => {
    const { view } = mount('- [x] task\n\nafter', 13);
    expect(view.contentDOM.querySelector<HTMLInputElement>('input.cm-rich-task__box')?.checked).toBe(true);
    expect(view.contentDOM.querySelector('.cm-line.cm-rich-line-task--done')).not.toBeNull();
    view.destroy();
  });

  it('clicking a task checkbox toggles `[ ]`↔`[x]` in the source', () => {
    const { view } = mount('- [ ] task\n\nafter', 13);
    const box = view.contentDOM.querySelector<HTMLElement>('.cm-rich-task') as HTMLElement;
    box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(view.state.doc.toString()).toBe('- [x] task\n\nafter');
    view.destroy();
  });

  // D-97: the bare `- [ ]` that ends its line is an EMPTY task item, as on
  // GitHub — a box with nothing after it, not a bullet followed by `[ ]`. The
  // reader who types `- [ ]` in Source and switches modes is looking at this.
  it('a bare `- [ ]` ending its line is a checkbox, even with the caret on it', () => {
    const { view } = mount('- [ ]\n\nafter', 5); // caret at the END of the bare box
    const box = view.contentDOM.querySelector<HTMLInputElement>('input.cm-rich-task__box');
    expect(box).not.toBeNull();
    expect(box?.checked).toBe(false);
    expect(text(view)).not.toContain('[ ]');
    expect(view.contentDOM.querySelector('.cm-line.cm-rich-line-task')).not.toBeNull();
    view.destroy();
  });

  it('clicking a bare box toggles it without growing a space', () => {
    const { view } = mount('- [ ]\n\nafter', 5);
    const box = view.contentDOM.querySelector<HTMLElement>('.cm-rich-task') as HTMLElement;
    box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(view.state.doc.toString()).toBe('- [x]\n\nafter');
    view.destroy();
  });
});

describe('richMode — links (seamless, hybrid affordance)', () => {
  const DOC = 'see [GH](http://x) now';

  it('conceals brackets + url, marks the link text, caret OUTSIDE', () => {
    const { view } = mount(DOC, 1);
    expect(text(view)).toBe('see GH now');
    expect(view.contentDOM.querySelector('.cm-rich-link')?.textContent).toBe('GH');
    view.destroy();
  });

  it('keeps the URL concealed even with the caret inside the link text (no reveal)', () => {
    const { view } = mount(DOC, 6); // caret in "GH"
    expect(text(view)).toBe('see GH now'); // ](http://x) stays hidden
    expect(view.contentDOM.querySelector('.cm-rich-link')?.textContent).toBe('GH');
    view.destroy();
  });
});

describe('richMode — wikilinks (#2065)', () => {
  const DOC = 'see [[shells|the shells]] ok';

  it('shows the Title, conceals the raw `[[id|`, and marks it as a link', () => {
    const { view } = mount(DOC, 1);
    expect(text(view)).toBe('see the shells ok');
    expect(view.contentDOM.querySelector('.cm-rich-link')?.textContent).toBe('the shells');
    view.destroy();
  });

  it('never reveals the raw id — not even with the caret inside the link', () => {
    const { view } = mount(DOC, 15); // caret inside "the shells"
    expect(text(view)).toBe('see the shells ok');
    expect(text(view)).not.toContain('[[');
    expect(text(view)).not.toContain('shells|');
    view.destroy();
  });
});

describe('richMode — backspace deletes the whole marker', () => {
  it('deleting one of the opening ** removes the whole atomic delimiter', () => {
    const { view } = mount('**bold** tail', 1);
    // A backspace at offset 1 deletes [0,1]; the delete filter widens it to the
    // whole concealed `**` atom [0,2].
    view.dispatch({ changes: { from: 0, to: 1 }, selection: { anchor: 0 }, userEvent: 'delete.backward' });
    expect(view.state.doc.toString()).toBe('bold** tail');
    view.destroy();
  });

  it('leaves an ordinary character deletion untouched', () => {
    const { view } = mount('**bold** tail', 11);
    view.dispatch({ changes: { from: 8, to: 9 }, userEvent: 'delete.forward' }); // delete the space
    expect(view.state.doc.toString()).toBe('**bold**tail');
    view.destroy();
  });
});

describe('richMode — block widgets (escape hatches)', () => {
  const FENCE_DOC = '```js\nlet x\n```\n\nafter';
  const IMAGE_DOC = '![alt](u.png)\n\nafter';
  const TABLE_DOC = '| a |\n| - |\n| 1 |';

  it('renders a fence block as a widget while the caret is outside', () => {
    const outside = mount(FENCE_DOC, 18);
    expect(outside.view.contentDOM.querySelector('.cm-visual-block')).not.toBeNull();
    outside.view.destroy();
  });

  it('keeps a fence PURE with the caret inside — code editable, no ``` on screen', () => {
    // Visual mode's contract is that markers never appear, so a code fence no
    // longer drops to raw source when entered (it used to). The delimiters
    // conceal; the code stays live and editable.
    const inside = mount(FENCE_DOC, 8);
    expect(inside.view.contentDOM.querySelector('.cm-visual-block')).toBeNull();
    expect(text(inside.view)).not.toContain('```');
    expect(text(inside.view)).toContain('let x');
    inside.view.destroy();
  });

  it('substitutes the opening delimiter with a head naming the language', () => {
    // Same word, same place as the rendered block's label, so crossing the
    // caret in or out of the fence doesn't change what the block says.
    const inside = mount(FENCE_DOC, 8);
    const head = inside.view.contentDOM.querySelector('.cm-rich-fence-head');
    expect(head?.querySelector('.au-md-fence__pick-word')?.textContent).toBe('JavaScript');
    inside.view.destroy();
  });

  it('gives a fence with NO language a head anyway, so it can be given one', () => {
    // The chip used to be absent entirely here, which left the one block that
    // most needed a language picker with nothing on screen to click.
    const inside = mount('```\nplain\n```\n\nafter', 6);
    const head = inside.view.contentDOM.querySelector('.cm-rich-fence-head');
    expect(head).not.toBeNull();
    expect(head?.querySelector('.au-md-fence__pick-word')?.textContent).toBe('Plain text');
    inside.view.destroy();
  });

  it('changes the language through the head, rewriting only the delimiter line', () => {
    const inside = mount(FENCE_DOC, 8);
    const item = [...inside.view.contentDOM.querySelectorAll('.au-md-fence__pick')];
    item[0]?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    const choice = [...document.querySelectorAll('.au-md-fence__menu-item')].find((b) => b.textContent === 'Rust');
    (choice as HTMLElement | undefined)?.click();
    expect(inside.view.state.doc.toString()).toBe('```rust\nlet x\n```\n\nafter');
    inside.view.destroy();
  });

  it('deletes the whole block from the head, separator included', () => {
    const inside = mount(FENCE_DOC, 8);
    const del = inside.view.contentDOM.querySelector('.au-md-fence__delete');
    del?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(inside.view.state.doc.toString()).toBe('after');
    inside.view.destroy();
  });

  it('does nothing when the head has already been detached', () => {
    // A widget can outlive the decoration set that made it; the host resolves
    // through `posAtDOM`, which needs the node to still be in the view.
    const inside = mount(FENCE_DOC, 8);
    const head = inside.view.contentDOM.querySelector('.cm-rich-fence-head') as HTMLElement;
    const del = head.querySelector('.au-md-fence__delete') as HTMLElement;
    head.remove();
    del.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(inside.view.state.doc.toString()).toBe(FENCE_DOC);
    inside.view.destroy();
  });

  it('is a no-op when the language chosen is the one already there', () => {
    const inside = mount(FENCE_DOC, 8);
    inside.view.contentDOM
      .querySelector('.au-md-fence__pick')
      ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    const same = [...document.querySelectorAll('.au-md-fence__menu-item')].find((b) => b.textContent === 'JavaScript');
    (same as HTMLElement | undefined)?.click();
    expect(inside.view.state.doc.toString()).toBe(FENCE_DOC);
    inside.view.destroy();
  });

  it('marks every fence line so the panel can be drawn, with edges tagged', () => {
    const inside = mount(FENCE_DOC, 8);
    const dom = inside.view.contentDOM;
    expect(dom.querySelectorAll('.cm-rich-line-fence').length).toBe(3); // open + code + close
    expect(dom.querySelector('.cm-rich-line-fence--open')).not.toBeNull();
    expect(dom.querySelector('.cm-rich-line-fence--close')).not.toBeNull();
    inside.view.destroy();
  });

  it('conceals only the canonical matching close, not fence-like body lines', () => {
    const doc = '````md\n```js\nbody\n```\n````\n\nafter';
    const projector = (source: string): RichBlockProjection => ({
      text: source,
      affordance: source.startsWith('````') ? 'codeFence' : 'none',
      runs: [run(0, source.length, 'copied', 'plain')],
    });
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: 12 },
        extensions: [
          richMode({
            segment: vi.fn(blockSegment),
            renderBlock: renderHtml,
            richProjection: projector,
            fence: testFence,
          }),
        ],
      }),
      parent: document.body,
    });
    expect(text(view)).toContain('```js');
    expect(text(view)).toContain('```');
    expect(view.contentDOM.querySelectorAll('.cm-rich-line-fence--open')).toHaveLength(1);
    expect(view.contentDOM.querySelectorAll('.cm-rich-line-fence--close')).toHaveLength(1);
    view.destroy();
  });

  it('conceals a delimiter with no info string, leaving no chip', () => {
    const inside = mount('```\nplain\n```\n\nafter', 6);
    expect(text(inside.view)).not.toContain('```');
    expect(text(inside.view)).toContain('plain');
    expect(inside.view.contentDOM.querySelector('.cm-rich-fence-chip')).toBeNull();
    inside.view.destroy();
  });

  it('renders an image-only paragraph as a widget while the caret is outside', () => {
    const outside = mount(IMAGE_DOC, 17);
    expect(outside.view.contentDOM.querySelector('.cm-visual-block')).not.toBeNull();
    outside.view.destroy();
  });

  it('keeps an image PURE with the caret inside — renders identically either way', () => {
    // The image used to drop to raw source when entered; it now stays rendered
    // and is edited through the image popover instead. The contract is that the
    // block renders IDENTICALLY whether or not the caret is in it, so compare
    // the two — asserting on the rendered TEXT would only measure this suite's
    // stub `renderBlock`, which echoes the source back.
    const outside = mount(IMAGE_DOC, 17);
    const rendered = outside.view.contentDOM.querySelector('.cm-visual-block')?.innerHTML;
    outside.view.destroy();

    const inside = mount(IMAGE_DOC, 3);
    expect(inside.view.contentDOM.querySelectorAll('.cm-visual-block').length).toBe(1);
    expect(inside.view.contentDOM.querySelector('.cm-visual-block')?.innerHTML).toBe(rendered);
    inside.view.destroy();
  });

  it('renders a pp-block as a widget outside; inside it reveals source tagged as the pp source panel (B3 #1627)', () => {
    const PP_DOC = '```pp-block type=callout variant=info\nok\n```\n\nafter';
    const outside = mount(PP_DOC, PP_DOC.length); // caret in "after"
    const widget = outside.view.contentDOM.querySelector('.cm-visual-block');
    expect(widget).not.toBeNull();
    // The widget body is the HOST's rendered block (wiki: WikiBlock; edit: a
    // plain code fence) — this harness renders `<p>{source}</p>`.
    expect(widget?.textContent).toContain('pp-block type=callout');
    outside.view.destroy();

    const inside = mount(PP_DOC, 40); // caret in the payload
    expect(inside.view.contentDOM.querySelector('.cm-visual-block')).toBeNull();
    expect(text(inside.view)).toContain('```pp-block');
    // Every line of the ACTIVE pp-block is tagged so the host can paint the
    // designed source panel (wiki: --accent-tint wash; edit: unstyled).
    const tagged = inside.view.contentDOM.querySelectorAll('.cm-rich-line-ppsource');
    expect(tagged.length).toBe(3);
    // …and no other block's lines are tagged.
    expect(inside.view.contentDOM.querySelectorAll('.cm-line').length).toBeGreaterThan(3);
    inside.view.destroy();
  });

  it('a cold core (null projection) inside a pp fence stays plain raw source (no pp panel)', () => {
    // Before the wasm warms, `richProjection` returns null, so the active block
    // must not be tagged as a pp source panel (the affordance is unknown).
    const DOC = '```pp-block type=callout variant=info\nok\n```';
    const segment = vi.fn(blockSegment);
    const view = new EditorView({
      state: EditorState.create({
        doc: DOC,
        selection: { anchor: 40 },
        extensions: [richMode({ segment, renderBlock: renderHtml, richProjection: () => null })],
      }),
      parent: document.body,
    });
    expect(view.contentDOM.querySelector('.cm-visual-block')).toBeNull(); // active → raw
    expect(view.contentDOM.querySelector('.cm-rich-line-ppsource')).toBeNull();
    view.destroy();
  });

  it('keeps a table as the interactive TableWidget even with the caret inside it', () => {
    const { view } = mount(TABLE_DOC, 2);
    expect(view.contentDOM.querySelector('.ed-tablewrap')).not.toBeNull();
    expect(text(view)).not.toContain('| - |');
    view.destroy();
  });

  // #1230: the Rust core's `projection.affordance` — NOT a hand re-scan — drives
  // the widget escape hatch. Prove it by decoupling syntax and classification:
  // plain-looking text becomes a widget when the core says `codeFence`, while
  // fence-looking text stays seamless when the core says `none`.
  it('renders a widget for a block the core classifies as codeFence even when no fence syntax is present', () => {
    const DOC = 'plain looking line\n\nafter';
    const projector = (source: string): RichBlockProjection =>
      source.startsWith('plain looking')
        ? { text: source, affordance: 'codeFence', runs: [run(0, source.length, 'copied', 'plain')] }
        : { text: source, affordance: 'none', runs: [run(0, source.length, 'copied', 'plain')] };
    const view = new EditorView({
      state: EditorState.create({
        doc: DOC,
        selection: { anchor: DOC.length }, // caret in "after" → first block is a widget
        extensions: [richMode({ segment: vi.fn(blockSegment), renderBlock: renderHtml, richProjection: projector })],
      }),
      parent: document.body,
    });
    expect(view.contentDOM.querySelector('.cm-visual-block')).not.toBeNull();
    view.destroy();
  });

  it('does NOT widget-render a fence-looking block the core classifies as none', () => {
    const DOC = '```js\nlet x\n```\n\nafter';
    // Core says this is plain prose (affordance none) despite the ``` syntax.
    const projector = (source: string): RichBlockProjection => ({
      text: source,
      affordance: 'none',
      runs: [run(0, source.length, 'copied', 'plain')],
    });
    const view = new EditorView({
      state: EditorState.create({
        doc: DOC,
        selection: { anchor: DOC.length }, // caret outside the first block
        extensions: [richMode({ segment: vi.fn(blockSegment), renderBlock: renderHtml, richProjection: projector })],
      }),
      parent: document.body,
    });
    // No block widget — the block went down the seamless inline path because the
    // affordance is 'none', proving the regex no longer decides this.
    expect(view.contentDOM.querySelector('.cm-visual-block')).toBeNull();
    view.destroy();
  });
});

describe('richMode — the ghost item (033, replacing the caret block)', () => {
  const FENCE_DOC = '```js\nlet x\n```\n\nafter';
  const IMAGE_DOC = '![alt](u.png)\n\nafter';
  const TABLE_DOC = '| a |\n| - |\n| 1 |';
  const PP_DOC = '```pp-block type=callout variant=info\nok\n```\n\nafter';

  /** The `.cm-line` elements, in document order. */
  const lines = (view: EditorView): HTMLElement[] => [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-line')];
  const marked = (view: EditorView): HTMLElement[] =>
    lines(view).filter((l) => l.classList.contains('cm-rich-line-ghost'));
  /** The marker the ghost is offering, or null when there is no ghost. */
  const ghostMarker = (view: EditorView): string | null =>
    view.contentDOM.querySelector('.cm-rich-ghost-marker')?.textContent ?? null;

  /** Mount with a projector that answers one affordance for one block source. */
  const mountAffording = (doc: string, src: string, affordance: RichBlockProjection['affordance'], at: number) =>
    new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: at },
        extensions: [
          richMode({
            segment: blockSegment,
            renderBlock: renderHtml,
            richProjection: (source: string) => ({
              text: source,
              affordance: source === src ? affordance : 'none',
              runs: [run(0, source.length, 'copied', 'plain')],
            }),
          }),
        ],
      }),
      parent: document.body,
    });

  it('offers the next item at the END of the list', () => {
    const { view } = mount('- alpha\n\nafter', 3);
    const marks = marked(view);
    expect(marks.length).toBe(1);
    expect(ghostMarker(view)).toBe('- ');
    view.destroy();
  });

  it('does NOT offer itself from the middle of a list', () => {
    // 033: at the end, not anywhere in the list. An offer made while the reader
    // is editing the third item of nine is an offer about somewhere they are
    // not — and since the row pushes the page down, it would move the document
    // under them for a reason they did not ask for.
    const { view } = mount('- alpha\n- beta\n- gamma\n\nafter', 3); // in `alpha`
    expect(marked(view).length).toBe(0);
    expect(ghostMarker(view)).toBeNull();
    // …and it arrives when the caret reaches the last item.
    view.dispatch({ selection: { anchor: 18 } });
    expect(ghostMarker(view)).toBe('- ');
    view.destroy();
  });

  it('an ordered list offers the NEXT NUMBER', () => {
    const { view } = mount('1. one\n2. two\n\nafter', 10); // in the LAST item
    expect(ghostMarker(view)).toBe('3. ');
    view.destroy();
  });

  it('a task list offers an UNCHECKED box, and never the brackets', () => {
    // The same rule `list_continuation` states: ⏎ after a finished task must
    // not pre-tick the next one. And the box is drawn, not spelled — a ghost
    // showing `[ ]` would offer different words from the ones you get (#689).
    const { view } = mount('- [x] done\n\nafter', 3);
    expect(ghostMarker(view)).toBe('- ');
    expect(view.contentDOM.querySelector('.cm-rich-ghost-box')).not.toBeNull();
    expect(text(view)).not.toContain('[ ]');
    view.destroy();
  });

  it('SURVIVES the caret entering it — the case that makes it usable', () => {
    // A caret in an inter-block gap belongs to no block (VIS-3), so the list
    // stops being active the instant the reader arrives in the row the ghost is
    // offering. Gating on the list alone made the ghost vanish exactly when it
    // was being used.
    const { view } = mount('- alpha\n\nafter', 8); // the blank line
    expect(marked(view).length).toBe(1);
    expect(ghostMarker(view)).toBe('- ');
    view.destroy();
  });

  it('VANISHES when the caret leaves the list without typing — and wrote nothing', () => {
    const { view } = mount('- alpha\n\nafter', 3);
    expect(marked(view).length).toBe(1);
    view.dispatch({ selection: { anchor: 11 } }); // into `after`
    expect(marked(view).length).toBe(0);
    // The document is untouched: the ghost is a decoration, never an insert, so
    // there is nothing to unwind and undo never saw it.
    expect(view.state.doc.toString()).toBe('- alpha\n\nafter');
    view.destroy();
  });

  it('MANIFESTS the item when you type in it', () => {
    const { view } = mount('- alpha\n\nafter', 8);
    view.dispatch({ selection: { anchor: 8 } });
    // `inputHandler` fires on real typing; drive it the way CodeMirror would.
    const handled = view.state.facet(EditorView.inputHandler).some((h) => h(view, 8, 8, 'b', () => null as never));
    expect(handled).toBe(true);
    expect(view.state.doc.toString()).toBe('- alpha\n- b\nafter');
    view.destroy();
  });

  // ── The two cases that had no row (033 · #2755) ─────────────────────────
  //
  // Everything above is the prototype's case: a blank line already follows the
  // list, so the ghost decorates a real row and costs nothing. That is one of
  // THREE, and the other two are the ones a reader writing a list is in.
  // #2755 ruled them a CONTROL rather than a phantom caret position.

  /** The block row drawn where there is no line to decorate. */
  const ghostRow = (view: EditorView): HTMLElement | null =>
    view.contentDOM.querySelector<HTMLElement>('.cm-rich-ghost-row');

  const activate = (row: HTMLElement | null): void => {
    row?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  };

  it('offers a row at the END OF THE DOCUMENT, where there is no line to decorate', () => {
    const { view } = mount('- alpha', 3);
    const row = ghostRow(view);
    expect(row).not.toBeNull();
    expect(row?.querySelector('.cm-rich-ghost-marker')?.textContent).toBe('- ');
    // Drawn as a widget, never as a decorated line — there is no line.
    expect(marked(view).length).toBe(0);
    view.destroy();
  });

  // **The third case is not reachable from this harness, and that is worth
  // saying rather than faking.** `blockSegment` above splits on `\n\n`, so a
  // list block is always followed by a blank line or by the end of the
  // document — an ADJACENT next block (a heading or a fence interrupting a
  // list, which the real core does emit) cannot be constructed here. The code
  // takes the same branch for it as for the end of the document: `decorable`
  // is false whenever the next line is missing OR non-empty, and both fall to
  // the block row. The end-of-document test above is what exercises it.

  it('is a BUTTON, and says the word the row rules', () => {
    // Vocabulary, so it is Daylight's and must read the same on five homes:
    // `Add item` says what happens, where `New list item` describes a thing
    // that is not there.
    const { view } = mount('- alpha', 3);
    expect(ghostRow(view)?.getAttribute('role')).toBe('button');
    expect(ghostRow(view)?.getAttribute('aria-label')).toBe('Add item');
    view.destroy();
  });

  it('exists ONLY while the caret is at the end of its list — which is the announcement rule', () => {
    // #2757 ruled the ghost is announced on ARRIVAL only, never while skimming.
    // That is a property of when it is in the DOM rather than a live region to
    // manage: a screen reader walking a document never meets it unless the
    // caret is already there.
    const { view } = mount('- alpha\n\nsecond para', 12); // in the paragraph
    expect(ghostRow(view)).toBeNull();
    expect(ghostMarker(view)).toBeNull();
    view.destroy();
  });

  it('ACTIVATING it makes the item — one ordinary edit, with the caret in the real thing', () => {
    // The whole of what "a control, not a caret position" buys. No provisional
    // row exists, so there is nothing to keep out of undo, nothing to un-dirty
    // and no autosave to race.
    const { view } = mount('- alpha', 3);
    activate(ghostRow(view));
    expect(view.state.doc.toString()).toBe('- alpha\n- ');
    expect(view.state.selection.main.head).toBe(10);
    view.destroy();
  });

  it('an ordered row offers — and makes — the NEXT NUMBER', () => {
    const { view } = mount('1. one\n2. two', 10);
    expect(ghostRow(view)?.querySelector('.cm-rich-ghost-marker')?.textContent).toBe('3. ');
    activate(ghostRow(view));
    expect(view.state.doc.toString()).toBe('1. one\n2. two\n3. ');
    view.destroy();
  });

  it('NAVIGATION never mutates the document — the property the ruling turns on', () => {
    // The reason the ghost is not a caret stop. Moving through a document must
    // never write to it, which is exactly what a provisional inserted row would
    // have done on every arrow press.
    const { view } = mount('- alpha', 3);
    expect(ghostRow(view)).not.toBeNull();
    view.dispatch({ selection: { anchor: 7 } });
    view.dispatch({ selection: { anchor: 0 } });
    expect(view.state.doc.toString()).toBe('- alpha');
    view.destroy();
  });

  it('a task row draws the BOX and makes an UNCHECKED item', () => {
    const { view } = mount('- [x] done', 8);
    expect(ghostRow(view)?.querySelector('.cm-rich-ghost-box')).not.toBeNull();
    activate(ghostRow(view));
    expect(view.state.doc.toString()).toBe('- [x] done\n- [ ] ');
    view.destroy();
  });

  it('offers NOTHING below an item that is already EMPTY', () => {
    // ⏎ on an empty item OUTDENTS — it deletes the marker rather than making
    // another item — so a ghost there would advertise an outcome the key it
    // stands for does not produce. Both shapes: the decorated line and the row.
    const withBlank = mount('- alpha\n- \n\nafter', 10);
    expect(ghostMarker(withBlank.view)).toBeNull();
    expect(marked(withBlank.view).length).toBe(0);
    withBlank.view.destroy();

    const atEnd = mount('- alpha\n- ', 10);
    expect(atEnd.view.contentDOM.querySelector('.cm-rich-ghost-row')).toBeNull();
    atEnd.view.destroy();

    // …and an empty ORDERED item, and an empty TASK, for the same reason.
    for (const doc of ['1. one\n2. ', '- [x] done\n- [ ] ']) {
      const { view } = mount(doc, doc.length);
      expect(view.contentDOM.querySelector('.cm-rich-ghost-row'), doc).toBeNull();
      view.destroy();
    }
  });

  it('does not offer itself after a PARAGRAPH — it is the list\u2019s affordance', () => {
    const { view } = mount('alpha\n\nafter', 3);
    expect(marked(view).length).toBe(0);
    expect(ghostMarker(view)).toBeNull();
    view.destroy();
  });

  // The guards. A block that already states its own active condition must not
  // wear a second one on top — the branch order in `buildDeco` is the list, and
  // each of these returns before the prose path is reached.
  it('leaves the ACTIVE code fence alone — it has its own head and panel lines', () => {
    const { view } = mount(FENCE_DOC, 8);
    expect(view.contentDOM.querySelectorAll('.cm-rich-line-fence').length).toBe(3);
    expect(view.contentDOM.querySelector('.cm-rich-line-caretblock')).toBeNull();
    view.destroy();
  });

  it('leaves the ACTIVE table alone — it stays the interactive widget', () => {
    const { view } = mount(TABLE_DOC, 2);
    expect(view.contentDOM.querySelector('.ed-tablewrap')).not.toBeNull();
    expect(view.contentDOM.querySelector('.cm-rich-line-caretblock')).toBeNull();
    view.destroy();
  });

  it('leaves the ACTIVE image alone — it stays rendered, edited through its popover', () => {
    const { view } = mount(IMAGE_DOC, 3);
    expect(view.contentDOM.querySelector('.cm-visual-block')).not.toBeNull();
    expect(view.contentDOM.querySelector('.cm-rich-line-caretblock')).toBeNull();
    view.destroy();
  });

  it('leaves the ACTIVE pp-block alone — its source panel is its own active state', () => {
    const { view } = mount(PP_DOC, 40);
    expect(view.contentDOM.querySelectorAll('.cm-rich-line-ppsource').length).toBe(3);
    expect(view.contentDOM.querySelector('.cm-rich-line-caretblock')).toBeNull();
    view.destroy();
  });

  it('leaves the ACTIVE display formula alone — its head is its own active state', () => {
    const math = '$$\np = 1\n$$';
    const view = mountAffording(`${math}\n\ntail`, math, 'mathBlock', 4);
    expect(view.contentDOM.querySelectorAll('.cm-rich-line-math').length).toBe(3);
    expect(view.contentDOM.querySelector('.cm-rich-line-caretblock')).toBeNull();
    view.destroy();
  });

  it('states nothing for a block that presents as nothing (the zero-key frontmatter)', () => {
    // The whole block is substituted by an empty label (027 · S4 · 1), so the
    // lines collapse to one blank line. Ruling its edges would put back exactly
    // the mark the ruling just took away.
    const src = '---\n---';
    const view = new EditorView({
      state: EditorState.create({
        doc: src,
        selection: { anchor: 0 },
        extensions: [
          richMode({
            segment: blockSegment,
            renderBlock: renderHtml,
            richProjection: () => ({
              text: '',
              affordance: 'frontmatter',
              runs: [run(0, src.length, 'substituted', 'frontmatterLabel')],
            }),
          }),
        ],
      }),
      parent: document.body,
    });
    expect(view.contentDOM.querySelector('.ed-fm-label')).toBeNull();
    expect(view.contentDOM.querySelector('.cm-rich-line-caretblock')).toBeNull();
    view.destroy();
  });

  it('states nothing while the core is still cold (no projection, no treatment)', () => {
    // Raw source with a null projection is not a block that has stated its
    // boundary — it is a block the mode has not read yet.
    const view = new EditorView({
      state: EditorState.create({
        doc: 'alpha\n\nbeta',
        selection: { anchor: 8 },
        extensions: [richMode({ segment: blockSegment, renderBlock: renderHtml, richProjection: () => null })],
      }),
      parent: document.body,
    });
    expect(view.contentDOM.querySelector('.cm-rich-line-caretblock')).toBeNull();
    view.destroy();
  });
});

describe('richMode — update paths', () => {
  it('typing re-projects only the edited block (memoized per block source)', () => {
    const { view, segment, richProjection } = mount('alpha\n\n**bold** tail', 2);
    segment.mockClear();
    richProjection.mockClear();

    view.dispatch({ changes: { from: 2, insert: 'X' } }); // inside block 0

    // An edit DOES re-segment: mapping the cached ranges instead left anything
    // typed at a block edge in no block at all, and therefore never projected
    // (spec 2026-09-01). Segmenting is a line scan; the expensive half is the
    // projection, and that stays memoized per block source.
    expect(segment).toHaveBeenCalledTimes(1);
    expect(richProjection).toHaveBeenCalledWith('alXpha', expect.any(Number)); // the edited block re-projects
    expect(richProjection).not.toHaveBeenCalledWith('**bold** tail', expect.any(Number)); // the untouched one does not
    view.destroy();
  });

  it('cursor motion rebuilds purely from caches (no segment, no re-project)', () => {
    const { view, segment, richProjection } = mount('**bold** tail', 11);
    segment.mockClear();
    richProjection.mockClear();
    view.dispatch({ selection: { anchor: 4 } });
    expect(segment).not.toHaveBeenCalled();
    expect(richProjection).not.toHaveBeenCalled(); // cache hit — and nothing reveals anyway
    view.destroy();
  });

  it('a settle effect re-segments the whole document', () => {
    const { view, segment } = mount('alpha\n\nbeta', 0);
    segment.mockClear();
    view.dispatch({ effects: settleVisualMode.of() });
    expect(segment).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it('does not re-parse unchanged blocks across the wasm boundary on a keystroke (#1028)', () => {
    // Two prose blocks + a table block. A keystroke in block 0 must reparse only
    // block 0's new source — the table and the second prose block are unchanged,
    // so `parseGfmTable` (the JS→wasm crossing) must NOT be called for them again.
    const TABLE = '| a |\n| - |\n| 1 |';
    const { view } = mount(`alpha\n\n${TABLE}\n\nbeta`, 2);
    tableParseCount.n = 0;

    view.dispatch({ changes: { from: 2, insert: 'X' } }); // edit inside block 0 ("alpha")

    // Only the ONE changed block ("alXpha") is a cache miss → exactly one crossing.
    // The unchanged table + "beta" blocks are cache hits → zero further crossings.
    expect(tableParseCount.n).toBe(1);
    view.destroy();
  });

  it('re-parses a block whose text changed into / out of a table (#1028)', () => {
    // Editing the table block's source must invalidate its cached classification:
    // the new source is a fresh key, so it crosses the boundary again (correctness
    // over the cache — a table edit / add / remove must reclassify).
    const TABLE = '| a |\n| - |\n| 1 |';
    const { view } = mount(`alpha\n\n${TABLE}`, 0);
    const tableStart = 'alpha\n\n'.length;
    tableParseCount.n = 0;

    view.dispatch({ changes: { from: tableStart + 2, insert: 'Z' } }); // edit a cell

    // The edited block's new source is a fresh cache key, so its classification
    // crosses the boundary again (the TableWidget also reparses to render — hence
    // ≥1, not an exact count): the cache never staleness-pins a changed table.
    expect(tableParseCount.n).toBeGreaterThanOrEqual(1);
    expect(view.contentDOM.querySelector('.ed-tablewrap')).not.toBeNull();
    view.destroy();
  });

  it('renders raw source until the projector is ready (null projection)', () => {
    const segment = vi.fn(blockSegment);
    const view = new EditorView({
      state: EditorState.create({
        doc: '**bold**',
        extensions: [richMode({ segment, renderBlock: renderHtml, richProjection: () => null })],
      }),
      parent: document.body,
    });
    expect(text(view)).toBe('**bold**'); // no projection → raw, editable source
    view.destroy();
  });
});

describe('mode switching — source ⇄ visual ⇄ rich', () => {
  const DOC = '# Title\n\n**bold** tail';
  const visual = { segment: blockSegment, renderBlock: renderHtml };
  const rich = { ...visual, richProjection: fakeProjection };

  it('every switch preserves the document byte-for-byte and the selection', () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: DOC,
        extensions: markdownEditorExtensions({
          sigils: [],
          mentionSources: [],
          onChange: () => {},
          mode: 'rich',
          visual,
          rich,
        }),
      }),
      parent: document.body,
    });
    view.dispatch({ selection: { anchor: 12 } });

    for (const mode of ['source', 'visual', 'rich', 'source', 'rich'] as EditorMode[]) {
      view.dispatch({ effects: reconfigureEditorMode(mode, visual, rich) });
      expect(view.state.doc.toString()).toBe(DOC);
      expect(view.state.selection.main.head).toBe(12);
    }
    view.destroy();
  });

  it('insert-table renders the interactive widget immediately in rich mode — no markdown flash', () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: 'intro',
        extensions: markdownEditorExtensions({
          sigils: [],
          mentionSources: [],
          onChange: () => {},
          mode: 'rich',
          visual,
          rich,
        }),
      }),
      parent: document.body,
    });
    // Splice a table + settle in the SAME transaction — the production table
    // command's discipline (#689 item 14, now via the core template #1018): the
    // freshly inserted block must re-segment and render as the widget
    // immediately, never a flash of literal pipes.
    view.dispatch({
      changes: { from: 0, to: 5, insert: '| Column | Column |\n| --- | --- |\n| Cell | Cell |' },
      effects: settleVisualMode.of(),
    });
    expect(view.contentDOM.querySelector('.ed-tablewrap')).not.toBeNull();
    expect(view.contentDOM.textContent ?? '').not.toContain('| Column |');
    view.destroy();
  });

  it("rich mode styles every block, including the caret's", () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: DOC,
        extensions: markdownEditorExtensions({
          sigils: [],
          mentionSources: [],
          onChange: () => {},
          mode: 'rich',
          visual,
          rich,
        }),
      }),
      parent: document.body,
    });
    expect(view.contentDOM.querySelector('.cm-rich-line-h1')).not.toBeNull();
    expect(view.contentDOM.querySelector('.cm-rich-strong')).not.toBeNull();
    view.destroy();
  });
});

describe('richMode — interactive table bridge', () => {
  // "intro" holds the caret; the table is its own block; "after" trails.
  const TABLE = '| a   | b   |\n| --- | --- |\n| c   | d   |';
  const TABLE_DOC = `intro\n\n${TABLE}\n\nafter`;

  const cellAt = (view: EditorView, row: number, col: number): HTMLTableCellElement => {
    const el = view.contentDOM.querySelector<HTMLTableCellElement>(
      `.ed-tablewrap [data-row="${row}"][data-col="${col}"]`,
    );
    expect(el).not.toBeNull();
    return el as HTMLTableCellElement;
  };
  const mousedownOn = (el: Element): void => {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  };
  const focusOut = (el: Element): void => {
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
  };

  it('commits a cell edit through replaceSource, splicing canonical GFM over the block', () => {
    const { view } = mount(TABLE_DOC, 0);
    const cell = cellAt(view, 1, 0);
    mousedownOn(cell);
    cell.textContent = 'changed';
    focusOut(cell);
    expect(view.state.doc.toString().split('\n\n')[1]).toBe('| a       | b   |\n| ------- | --- |\n| changed | d   |');
    view.destroy();
  });

  it('a no-op commit (source already canonical and unchanged) leaves the document untouched', () => {
    const { view } = mount(TABLE_DOC, 0);
    const before = view.state.doc.toString();
    const cell = cellAt(view, 0, 0);
    mousedownOn(cell);
    focusOut(cell); // nothing typed → widget re-emits the same source
    expect(view.state.doc.toString()).toBe(before);
    view.destroy();
  });

  it('renders cell text through the injected block renderer, skipping empty cells', () => {
    const { view, renderBlock } = mount('intro\n\n| x |  |\n| - | - |', 0);
    expect(cellAt(view, 0, 0).innerHTML).toBe('x'); // <p>…</p> unwrapped to inline
    expect(renderBlock).toHaveBeenCalledWith('x');
    expect(renderBlock).not.toHaveBeenCalledWith(''); // '' short-circuits the renderer
    view.destroy();
  });
});

describe('richMode — widget click activation', () => {
  // Caret starts in "after" so the fence renders as a widget.
  const FENCE_DOC = '```js\nlet x\n```\n\nafter';

  const stubCaretFromPoint = (fn: unknown): (() => void) => {
    (document as unknown as Record<string, unknown>).caretPositionFromPoint = fn;
    return () => delete (document as unknown as Record<string, unknown>).caretPositionFromPoint;
  };

  it('clicking a rendered fence widget activates the block (caret maps into it, source revealed)', () => {
    const { view } = mount(FENCE_DOC, 18);
    const widget = view.contentDOM.querySelector('.cm-visual-block') as HTMLElement;
    const textNode = widget.firstChild?.firstChild as Text; // <p>"```js\nlet x\n```"</p>
    const restore = stubCaretFromPoint(() => ({ offsetNode: textNode, offset: 2 }));
    widget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10 }));
    restore();
    expect(view.state.selection.main.head).toBe(2); // block start 0 + offset 2
    expect(view.contentDOM.querySelector('.cm-visual-block')).toBeNull(); // raw source revealed
    view.destroy();
  });

  it('falls back to the block start when no coordinate→caret primitive exists (jsdom default)', () => {
    const { view } = mount(FENCE_DOC, 18);
    const widget = view.contentDOM.querySelector('.cm-visual-block') as HTMLElement;
    widget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(view.state.selection.main.head).toBe(0);
    view.destroy();
  });

  it('swallows mousedown on the code-copy affordance without activating the block', () => {
    const { view } = mount(FENCE_DOC, 18);
    const widget = view.contentDOM.querySelector('.cm-visual-block') as HTMLElement;
    const copy = document.createElement('button');
    copy.className = 'au-md-copy';
    widget.appendChild(copy);
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    copy.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(view.state.selection.main.head).toBe(18); // caret untouched
    expect(view.contentDOM.querySelector('.cm-visual-block')).not.toBeNull(); // widget intact
    view.destroy();
  });

  it('clicks inside the active source text fall through to CM (no widget under the click)', () => {
    const { view } = mount(FENCE_DOC, 8); // caret inside the fence → it's raw, no widget
    const line = view.contentDOM.querySelector('.cm-line') as HTMLElement;
    line.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(view.state.doc.toString()).toBe(FENCE_DOC);
    view.destroy();
  });

  it('a mousedown over the interactive table is left to the widget (not treated as activation)', () => {
    const { view } = mount('intro\n\n| a |\n| - |\n| 1 |', 0);
    const wrap = view.contentDOM.querySelector('.ed-tablewrap') as HTMLElement;
    expect(wrap).not.toBeNull();
    wrap.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(view.state.doc.toString()).toBe('intro\n\n| a |\n| - |\n| 1 |');
    view.destroy();
  });
});

describe('richMode — recovers from whole-document replacement (#1981)', () => {
  it('re-segments on a single-transaction select-all replace (paste-over)', () => {
    const { view, segment } = mount('see [GH](http://x) now\n\n*i* and `c`', 0);
    segment.mockClear();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '**bold** tail' } });
    // Mapped ranges are meaningless after a doc-wide replace — the field must
    // re-segment immediately, not sit marker-revealed until the idle settle.
    expect(segment).toHaveBeenCalledWith('**bold** tail');
    expect(text(view)).toBe('bold tail');
    expect(view.contentDOM.querySelector('.cm-rich-strong')?.textContent).toBe('bold');
    view.destroy();
  });

  it('re-segments when a partial delete collapses every cached block', () => {
    // Leading blank lines keep the delete from spanning the whole doc, so this
    // exercises the empty-map fallback rather than the whole-doc-replace path.
    const { view } = mount('\n\n*i* and `c`', 0);
    view.dispatch({ changes: { from: 2, to: view.state.doc.length, insert: '' } });
    // Typing into the now block-less doc conceals AT ONCE. This used to assert
    // the opposite — raw until the settle — which was the workaround for the
    // corruption described below, not a behaviour anyone wanted.
    view.dispatch({ changes: { from: 2, to: 2, insert: '**bold** tail' } });
    expect(view.contentDOM.querySelector('.cm-rich-strong')?.textContent).toBe('bold');
    view.destroy();
  });

  it('delete-all then typing conceals immediately, character by character (#1981)', () => {
    const { view } = mount('see [GH](http://x) now\n\n*i* and `c`', 0);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '' } });

    // #1981's old note here blamed a block minted on the first keystroke and
    // thereafter only MAPPED. That is wrong: rebuilding the table every
    // keystroke reproduces the bug immediately. What actually breaks is a
    // whole-line REPLACE decoration under the caret — with no real text on the
    // line the browser's native input has nothing to anchor to and the next
    // character is misattributed (`> quoted` became ` quoted>`). The guard is
    // `caretLineFullyReplaced`, not "do not segment".
    //
    // jsdom cannot reproduce the corruption itself — Sprig Edit's
    // `seamless.spec.ts` e2e is what catches that. What this pins is the behaviour
    // the fix restored: typing one character at a time conceals as it goes.
    for (const ch of '**bold** tail') {
      const at = view.state.selection.main.head;
      view.dispatch({
        changes: { from: at, insert: ch },
        selection: { anchor: at + 1 },
        userEvent: 'input.type',
      });
    }

    expect(view.state.doc.toString()).toBe('**bold** tail');
    expect(text(view)).toBe('bold tail');
    expect(view.contentDOM.querySelector('.cm-rich-strong')?.textContent).toBe('bold');
    view.destroy();
  });

  it('a document ARRIVING in an empty buffer conceals at once — no settle needed', () => {
    // The open path. Since the cold open became an empty Untitled buffer
    // (013 · 1a), opening a file replaces a ZERO-LENGTH document — which is
    // formally the same change shape as the first keystroke above, and was
    // excluded with it. The result was an opened file rendering as raw
    // markdown, every `#` and `---` on screen, until something else happened
    // to re-segment; toggling modes and back appeared to "fix" it.
    const { view } = mount('', 0);
    view.dispatch({ changes: { from: 0, insert: '# Title\n\n**bold** tail' } });
    expect(view.contentDOM.querySelector('.cm-rich-strong')?.textContent).toBe('bold');
    expect(text(view)).not.toContain('# Title'); // the `# ` conceals
    view.destroy();
  });
});

describe('richMode — delete filter edge cases', () => {
  it('a deletion that merely abuts a marker (no overlap) is left untouched', () => {
    const { view } = mount('**b** y', 7);
    // Delete the trailing " y" [5,7]; the closing `**` atom is [3,5] — touching
    // at 5 but not overlapping, so the deletion is NOT widened.
    view.dispatch({ changes: { from: 5, to: 7 }, userEvent: 'delete.backward' });
    expect(view.state.doc.toString()).toBe('**b**');
    view.destroy();
  });

  it('a non-delete doc change is never widened (undo/redo/programmatic)', () => {
    const { view } = mount('**b** y', 0);
    // A programmatic insert overlapping nothing — passes through unchanged even
    // though it is not tagged input/move.
    view.dispatch({ changes: { from: 7, insert: '!' } });
    expect(view.state.doc.toString()).toBe('**b** y!');
    view.destroy();
  });
});

describe('richMode — substituted-glyph widget reconciliation', () => {
  it('keeps the quote glyph across a rebuild (widget eq → DOM reused), and re-projects on edit', () => {
    const { view, richProjection } = mount('> quoted\n\nafter', 4);
    const bar = (): string | undefined => view.contentDOM.querySelector('.cm-rich-quotebar')?.textContent ?? undefined;
    expect(bar()).toBe('▎ ');
    // A cursor move rebuilds the decoration set from the cache: the freshly-built
    // RichMarkWidget compares equal to the mounted one (eq), so the bar persists.
    view.dispatch({ selection: { anchor: 6 } });
    expect(bar()).toBe('▎ ');
    // Editing the line re-projects exactly that block (the only cache miss).
    richProjection.mockClear();
    view.dispatch({ changes: { from: 4, insert: '!' }, selection: { anchor: 5 } });
    expect(view.state.doc.toString()).toBe('> qu!oted\n\nafter');
    expect(richProjection).toHaveBeenCalledWith('> qu!oted', expect.any(Number));
    view.destroy();
  });
});

describe('richMode — defensive run handling (crafted projections)', () => {
  // A projector that returns edge-case runs the core never emits, to pin the
  // defensive fallbacks: a zero-width run, a substituted run with no stand-in
  // text, and a substituted run whose class has no glyph mapping.
  const craftedProjection = (source: string): RichBlockProjection => ({
    text: source,
    affordance: 'none',
    runs: [
      run(0, 0, 'copied', 'plain'), // zero-width → skipped (to <= from)
      run(0, 1, 'substituted', 'plain'), // unmapped class + no text → both fallbacks
      run(1, source.length, 'copied', 'plain'),
    ],
  });

  it('skips zero-width runs and falls back for an unmapped/text-less substituted run', () => {
    const segment = vi.fn(blockSegment);
    const view = new EditorView({
      state: EditorState.create({
        doc: 'XYZ',
        extensions: [richMode({ segment, renderBlock: renderHtml, richProjection: craftedProjection })],
      }),
      parent: document.body,
    });
    // The substituted run with no glyph mapping renders the fallback syntax class,
    // with empty stand-in text (run.text was undefined).
    const fallback = view.contentDOM.querySelector('.cm-rich-syntax');
    expect(fallback).not.toBeNull();
    expect(fallback?.textContent).toBe('');
    view.destroy();
  });
});

describe('richMode — hashtag runs (#2001)', () => {
  // A `#hashtag` projects as a copied `hashtag` run (chars 4..9), tinted via
  // `.cm-rich-hashtag` — the suite-wide bare-`#tag` style, now in Edit's
  // seamless view. Mirrors the core vector "richProjection: a #tag copies
  // verbatim as a hashtag run".
  const tagProjection = (source: string): RichBlockProjection => ({
    text: source,
    affordance: 'none',
    runs: [run(0, 4, 'copied', 'plain'), run(4, 9, 'copied', 'hashtag')],
  });

  it('tints a #tag as a copied hashtag run, sigil included', () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: 'see #life',
        selection: { anchor: 0 },
        extensions: [
          richMode({
            segment: vi.fn(blockSegment),
            renderBlock: renderHtml,
            richProjection: tagProjection,
          }),
        ],
      }),
      parent: document.body,
    });
    // The whole `#life` (sigil included) stays visible and wears the tag class.
    expect(text(view)).toBe('see #life');
    expect(view.contentDOM.querySelector('.cm-rich-hashtag')?.textContent).toBe('#life');
    view.destroy();
  });
});

describe('richMode — resolved facet pills (#1098)', () => {
  // A capture-context projection: "do it !fri" with the `!fri` token (chars
  // 6..10) as a copied `facetPill` run, mirroring the shared core's
  // `rich_projection` with `taskCapture: true`.
  const DOC = 'do it !fri';
  const facetProjection = (source: string): RichBlockProjection => ({
    text: source,
    affordance: 'none',
    runs: [run(0, 6, 'copied', 'plain'), run(6, 10, 'copied', 'facetPill')],
  });
  // The host resolver — `!fri` → `!due Fri`; anything else stays raw.
  const resolveFacet = (token: string): { marker: string; value: string } | null =>
    token === '!fri' ? { marker: 'due', value: 'Fri' } : null;

  const mountFacet = (selection: number) =>
    new EditorView({
      state: EditorState.create({
        doc: DOC,
        selection: { anchor: selection },
        extensions: [
          richMode({
            segment: vi.fn(blockSegment),
            renderBlock: renderHtml,
            richProjection: facetProjection,
            resolveFacet,
          }),
        ],
      }),
      parent: document.body,
    });

  it('renders the resolved label and conceals the raw token, caret OUTSIDE', () => {
    const view = mountFacet(0); // caret at the start, outside the token
    // The raw `!fri` is concealed; the widget shows the resolved `!due Fri`.
    expect(text(view)).toBe('do it !due Fri');
    const pill = view.contentDOM.querySelector('.cm-rich-facet--resolved');
    expect(pill?.querySelector('.cm-rich-facet-marker')?.textContent).toBe('!due');
    expect(pill?.querySelector('.cm-rich-facet-value')?.textContent).toBe(' Fri');
    view.destroy();
  });

  it('makes the resolved pill atomic so the caret skips the concealed token', () => {
    const view = mountFacet(0);
    const fns = view.state.facet(EditorView.atomicRanges);
    const covered = fns.some((fn) => {
      let hit = false;
      fn(view).between(6, 10, (af, at) => {
        if (af === 6 && at === 10) hit = true;
      });
      return hit;
    });
    expect(covered).toBe(true);
    view.destroy();
  });

  it('reveals the raw token for editing while the caret is INSIDE it', () => {
    const view = mountFacet(8); // caret inside `!fri`
    // The raw token is shown (a plain editable pill mark), not the widget.
    expect(text(view)).toBe('do it !fri');
    expect(view.contentDOM.querySelector('.cm-rich-facet--resolved')).toBeNull();
    const raw = view.contentDOM.querySelector('.cm-rich-facet');
    expect(raw?.textContent).toBe('!fri');
    view.destroy();
  });

  it('leaves an unresolved token as a plain editable pill', () => {
    const unresolved = (source: string): RichBlockProjection => ({
      text: source,
      affordance: 'none',
      runs: [run(0, 6, 'copied', 'plain'), run(6, 11, 'copied', 'facetPill')],
    });
    const view = new EditorView({
      state: EditorState.create({
        doc: 'do it !nope',
        selection: { anchor: 0 },
        extensions: [
          richMode({ segment: vi.fn(blockSegment), renderBlock: renderHtml, richProjection: unresolved, resolveFacet }),
        ],
      }),
      parent: document.body,
    });
    // `!nope` does not resolve → no widget, the raw token stays as a pill mark.
    expect(text(view)).toBe('do it !nope');
    expect(view.contentDOM.querySelector('.cm-rich-facet--resolved')).toBeNull();
    expect(view.contentDOM.querySelector('.cm-rich-facet')?.textContent).toBe('!nope');
    view.destroy();
  });

  it('without a resolver, a facet pill stays a plain editable mark (#1075 behavior)', () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: DOC,
        selection: { anchor: 0 },
        extensions: [
          richMode({ segment: vi.fn(blockSegment), renderBlock: renderHtml, richProjection: facetProjection }),
        ],
      }),
      parent: document.body,
    });
    expect(text(view)).toBe('do it !fri');
    expect(view.contentDOM.querySelector('.cm-rich-facet--resolved')).toBeNull();
    expect(view.contentDOM.querySelector('.cm-rich-facet')?.textContent).toBe('!fri');
    view.destroy();
  });
});

// ── design 014: the affordances and runs the metadata pass added ────────────
//
// Each of these is a widget the projector chooses, so what is worth pinning is
// the CHOICE and the promise the widget makes: the label that says a door
// exists, the head that names the notation, the caret exception that keeps a
// formula editable.
describe('richMode — design 014 affordances', () => {
  const mountWith = (doc: string, projection: RichBlockProjection, selection?: number): EditorView =>
    new EditorView({
      state: EditorState.create({
        doc,
        ...(selection !== undefined ? { selection: { anchor: selection } } : {}),
        extensions: [
          richMode({
            segment: blockSegment,
            renderBlock: renderHtml,
            richProjection: () => projection,
          }),
        ],
      }),
      parent: document.body,
    });

  const whole = (src: string, affordance: RichBlockProjection['affordance']): RichBlockProjection => ({
    text: src,
    affordance,
    runs: [run(0, src.length, 'copied', 'plain')],
  });

  /** Frontmatter is the one affordance whose source is NOT its presentation
   *  (design 016 · 4): the core substitutes the whole block with its label, and
   *  the widget draws the core's words rather than composing its own. */
  const labelled = (src: string, label: string): RichBlockProjection => ({
    text: label,
    affordance: 'frontmatter',
    runs: [run(0, src.length, 'substituted', 'frontmatterLabel')],
  });

  it('frontmatter becomes a label that names itself and counts its keys', () => {
    // NOT the two horizontal rules `---` used to draw. The label is a door: it
    // states the fact, and the typed fields live in the inspector behind it.
    const src = '---\ntitle: Terns\nmath: inline\n---';
    const view = mountWith(src, labelled(src, 'Metadata · 2 keys'));
    const label = view.contentDOM.querySelector('.ed-fm-label');
    expect(label).not.toBeNull();
    expect(label?.querySelector('.ed-fm-label__name')?.textContent).toBe('Metadata');
    expect(label?.querySelector('.ed-fm-label__count')?.textContent).toBe(' · 2 keys');
    view.destroy();
  });

  it.each([1, 2])('preserves the heading line decoration after frontmatter ending in %i line breaks', (lineBreaks) => {
    const frontmatter = '---\ntitle: Terns\n---' + '\n'.repeat(lineBreaks);
    const heading = '# Title';
    const view = new EditorView({
      state: EditorState.create({
        doc: frontmatter + heading,
        extensions: [
          richMode({
            segment: () => [
              { start: 0, end: frontmatter.length, kind: 'paragraph' },
              { start: frontmatter.length, end: frontmatter.length + heading.length, kind: 'heading' },
            ],
            renderBlock: renderHtml,
            richProjection: (source) =>
              source === frontmatter
                ? labelled(source, 'Metadata · 1 key' + '\n'.repeat(lineBreaks))
                : {
                    text: 'Title',
                    affordance: 'none',
                    runs: [run(0, 2, 'concealed', 'plain'), run(2, 7, 'copied', 'headingText', { headingLevel: 1 })],
                  },
          }),
        ],
      }),
      parent: document.body,
    });
    expect(view.contentDOM.querySelector('.cm-rich-line-h1')?.textContent).toContain('Title');
    expect(view.contentDOM.querySelector('.ed-fm-label__count')?.textContent).toBe(' · 1 key');
    expect(view.state.doc.toString()).toBe(frontmatter + heading);
    view.destroy();
  });

  it('the frontmatter label opens the inspector, by pointer AND by keyboard', () => {
    const src = '---\ntitle: Terns\n---';
    const view = mountWith(src, labelled(src, 'Metadata · 1 key'));
    const label = view.contentDOM.querySelector('.ed-fm-label') as HTMLElement;
    const opened = vi.fn();
    view.dom.addEventListener('au-open-frontmatter', opened);
    label.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(opened).toHaveBeenCalledTimes(1);
    // A door reachable only by mouse is not a door.
    label.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(opened).toHaveBeenCalledTimes(2);
    view.destroy();
  });

  it('prints NO label for a frontmatter block that states no keys (027 · S4 · 1)', () => {
    // A label that counts concealed content IS the control that opens it, so it
    // is never printed when there is nothing behind it — `Metadata · 0 keys` is
    // a handle on an empty room (024 · 6 found it printed that way since the
    // projection shipped).
    //
    // The COUNT is the core's: `rich_projection` hands back an empty label for
    // a block with no entries, and all five platforms read that one line. So
    // the web half of the ruling is exactly this — an empty label draws no
    // door — and the two halves have to agree, because this layer is never
    // handed the keys and so cannot count them itself.
    const src = '---\n---';
    const view = mountWith(src, labelled(src, ''));
    expect(view.contentDOM.querySelector('.ed-fm-label')).toBeNull();
    expect(view.contentDOM.textContent ?? '').not.toContain('Metadata');
    view.destroy();
  });

  it('treats a label of nothing but the block’s trailing newlines as no label either', () => {
    // The core appends the block's trailing newlines to the label so the sheet
    // keeps its spacing; a label that is ONLY those newlines still names
    // nothing, and a door with no word on it is worse than no door.
    const src = '---\n---\n\n';
    const view = mountWith(src, labelled(src, '\n\n'));
    expect(view.contentDOM.querySelector('.ed-fm-label')).toBeNull();
    view.destroy();
  });

  it('the open event bubbles past the editor, so a host can listen on its own container', () => {
    // The label is a door only if something on the other side hears it knock.
    // `au-open-frontmatter` is the knock: it bubbles, so the host binds it to
    // the container it already owns rather than reaching into the view.
    const src = '---\ntitle: Terns\n---';
    const view = mountWith(src, labelled(src, 'Metadata · 1 key'));
    const label = view.contentDOM.querySelector('.ed-fm-label') as HTMLElement;
    const opened = vi.fn();
    document.body.addEventListener('au-open-frontmatter', opened);
    label.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    document.body.removeEventListener('au-open-frontmatter', opened);
    expect(opened).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  /** A math block plus a paragraph, with the caret parked in the paragraph —
   *  an ACTIVE math block deliberately keeps its source (see below), so the
   *  rendered island is only observable from outside it. */
  const mountMath = (fence: string): EditorView => {
    const doc = `${fence}\n\ntail`;
    return new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [
          richMode({
            segment: blockSegment,
            renderBlock: renderHtml,
            richProjection: (src: string) => whole(src, src === fence ? 'mathBlock' : 'none'),
          }),
        ],
      }),
      parent: document.body,
    });
  };

  it('display math wears the signature-block chrome, headed TeX', () => {
    // `TeX` names the NOTATION rather than a language: it is the truth about
    // the characters underneath, whichever spelling the author used.
    const view = mountMath('$$\np = 1\n$$');
    const block = view.contentDOM.querySelector('.ed-mathblock');
    expect(block).not.toBeNull();
    expect(block?.querySelector('.ed-mathblock__head')?.textContent).toBe('TeX');
    expect(block?.querySelector('.au-math--block')).not.toBeNull();
    view.destroy();
  });

  it('a ```math fence gets exactly the same treatment as a $$ pair', () => {
    const view = mountMath('```math\np = 1\n```');
    expect(view.contentDOM.querySelector('.ed-mathblock__head')?.textContent).toBe('TeX');
    view.destroy();
  });

  it('the ACTIVE math block keeps its source — the caret has to reach the TeX', () => {
    // The pinned render is an affordance inside the block, not a mode: entering
    // it must give you the characters, not a picture of them.
    const fence = '$$\np = 1\n$$';
    const doc = `${fence}\n\ntail`;
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: 4 },
        extensions: [
          richMode({
            segment: blockSegment,
            renderBlock: renderHtml,
            richProjection: (src: string) => whole(src, src === fence ? 'mathBlock' : 'none'),
          }),
        ],
      }),
      parent: document.body,
    });
    expect(view.contentDOM.querySelector('.ed-mathblock')).toBeNull();
    expect(view.contentDOM.querySelector('.cm-rich-line-math--head')).not.toBeNull();
    view.destroy();
  });

  it('an inline formula is replaced by an inline island, never a block one', () => {
    const src = 'cost $x$ each';
    const view = mountWith(src, {
      text: src,
      affordance: 'none',
      runs: [run(0, 5, 'copied', 'plain'), run(5, 8, 'copied', 'mathInline'), run(8, 13, 'copied', 'plain')],
    });
    expect(view.contentDOM.querySelector('.au-math--inline')).not.toBeNull();
    expect(view.contentDOM.querySelector('.au-math--block')).toBeNull();
    view.destroy();
  });

  /// The SHIPPED kind, and the reason this pair exists (029 · 1 · Rule 3).
  /// The core stopped copying a `$…$` span and now SUBSTITUTES it with its own
  /// TeX — identity substitution, so the text is unchanged and only traversal
  /// becomes atomic. The run therefore arrives here as `substituted`, and the
  /// generic substituted arm would swallow it into a `RichMarkWidget` of raw
  /// TeX before `class === 'mathInline'` was ever consulted. The case above
  /// hand-writes `copied` and so cannot see that; this one pins the kind the
  /// core actually emits.
  it('an inline formula is an island when the core SUBSTITUTES it (the shipped kind)', () => {
    const src = 'cost $x$ each';
    const view = mountWith(src, {
      text: src,
      affordance: 'none',
      runs: [
        run(0, 5, 'copied', 'plain'),
        run(5, 8, 'substituted', 'mathInline', { text: '$x$' }),
        run(8, 13, 'copied', 'plain'),
      ],
    });
    expect(view.contentDOM.querySelector('.au-math--inline')).not.toBeNull();
    expect(view.contentDOM.querySelector('.au-math--block')).toBeNull();
    view.destroy();
  });

  it('but the caret inside a formula TINTS it instead of replacing it', () => {
    // The design's one exception: with the caret inside, the TeX is what you
    // are editing, so it stays text — and the line's height never moves.
    const src = 'cost $x$ each';
    const view = mountWith(
      src,
      {
        text: src,
        affordance: 'none',
        runs: [run(0, 5, 'copied', 'plain'), run(5, 8, 'copied', 'mathInline'), run(8, 13, 'copied', 'plain')],
      },
      6,
    );
    expect(view.contentDOM.querySelector('.cm-rich-math--caret')).not.toBeNull();
    expect(view.contentDOM.querySelector('.au-math--inline')).toBeNull();
    view.destroy();
  });

  it('the reader’s pen, superscript and subscript each get their own ink', () => {
    const src = 'H2O and x2 and marked';
    const view = mountWith(src, {
      text: src,
      affordance: 'none',
      runs: [
        run(0, 1, 'copied', 'plain'),
        run(1, 2, 'copied', 'subscript'),
        run(2, 9, 'copied', 'plain'),
        run(9, 10, 'copied', 'superscript'),
        run(10, 15, 'copied', 'plain'),
        run(15, 21, 'copied', 'highlightMark'),
      ],
    });
    expect(view.contentDOM.querySelector('.cm-rich-sub')?.textContent).toBe('2');
    expect(view.contentDOM.querySelector('.cm-rich-sup')?.textContent).toBe('2');
    expect(view.contentDOM.querySelector('.cm-rich-mark')?.textContent).toBe('marked');
    view.destroy();
  });

  it('reuses the math island across a rebuild that leaves the TeX alone', () => {
    // THIS is what makes the failure policy possible: `eq` true means the same
    // island survives, so its last good render and its measured height survive
    // with it. A widget that compared unequal would remount on every keystroke
    // elsewhere in the document and flash the formula each time.
    const fence = '$$\np = 1\n$$';
    const doc = `${fence}\n\ntail`;
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [
          richMode({
            segment: blockSegment,
            renderBlock: renderHtml,
            richProjection: (src: string) => whole(src, src === fence ? 'mathBlock' : 'none'),
          }),
        ],
      }),
      parent: document.body,
    });
    const first = view.contentDOM.querySelector('.ed-mathblock');
    // Type in the OTHER block; the formula is untouched.
    view.dispatch({ changes: { from: doc.length, insert: '!' } });
    expect(view.contentDOM.querySelector('.ed-mathblock')).toBe(first);
    view.destroy();
  });

  it('opens the peek when a footnote ordinal is CLICKED, never on the caret', () => {
    // A superscript ordinal is a destination, and destinations are followed
    // deliberately — reading a sentence that happens to carry a note must not
    // summon a panel.
    const src = 'Body[^n] here';
    const noteAt = vi.fn(() => ({
      label: 'n',
      ordinal: 1,
      total: 1,
      refStart: 4,
      refEnd: 8,
      textStart: null,
      textEnd: null,
      text: '',
    }));
    const view = new EditorView({
      state: EditorState.create({
        doc: src,
        selection: { anchor: 6 },
        extensions: [
          richMode({
            segment: blockSegment,
            renderBlock: renderHtml,
            richProjection: () => ({
              text: src,
              affordance: 'none',
              runs: [
                run(0, 4, 'copied', 'plain'),
                run(4, 8, 'substituted', 'footnoteRef', { text: '1' }),
                run(8, 13, 'copied', 'plain'),
              ],
            }),
            noteAt,
          }),
        ],
      }),
      parent: document.body,
    });
    // The caret is already inside the reference and nothing has opened.
    expect(view.dom.querySelector('.au-md-fnpeek')).toBeNull();

    const ref = view.contentDOM.querySelector('.cm-rich-fnref');
    expect(ref).not.toBeNull();
    ref?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(noteAt).toHaveBeenCalled();
    view.destroy();
  });
});

// The soft-break seam (design 029 · F2, #2674). The reader who hard-wraps their
// markdown at 80 columns asked for a paragraph that fills the measure; what
// makes that possible is that the newline becomes a real, WRAPPABLE space and
// stays a place the caret can be. Both halves are asserted here, because the
// obvious implementation — reuse the `substituted` path every other marker
// takes — quietly fails both: an `atomicMarker` would make the arrow keys jump
// the join, and a dim `cm-rich-syntax` glyph would tint a word space.
describe('richMode — soft break (softWrap joins a paragraph, #2674)', () => {
  const SOFT = 'It is also the\none we have never measured twice.';
  const JOINED = 'It is also the one we have never measured twice.';

  it('draws the two source lines as ONE line, with a space where the newline was', () => {
    const { view } = mount(SOFT, 2);
    expect(view.contentDOM.querySelectorAll('.cm-line').length).toBe(1);
    expect(text(view)).toBe(JOINED);
    // …and the document is untouched: this is a projection, not a rewrite.
    expect(view.state.doc.toString()).toBe(SOFT);
    view.destroy();
  });

  it('renders the join as an inline span holding a real space — not a syntax glyph', () => {
    const { view } = mount(SOFT, 2);
    const seam = view.contentDOM.querySelector('.cm-rich-softbreak');
    expect(seam?.textContent).toBe(' ');
    // Inline, so the browser may break the line INSIDE it — the whole point.
    expect((seam as HTMLElement).tagName).toBe('SPAN');
    // Not the generic substituted fallback (a dim syntax tint on a word space).
    expect(view.contentDOM.querySelector('.cm-rich-syntax')).toBeNull();
    // …and not hidden from assistive tech the way a marker stand-in is: this
    // space is the only thing between "the" and "one".
    expect(seam?.getAttribute('aria-hidden')).toBeNull();
    view.destroy();
  });

  it('leaves the join NON-atomic, so the caret crosses it as it crosses any space', () => {
    const { view } = mount(SOFT, 2);
    const fns = view.state.facet(EditorView.atomicRanges);
    let atomic = false;
    for (const fn of fns) {
      fn(view).between(14, 15, () => {
        atomic = true;
      });
    }
    expect(atomic).toBe(false);
    // The behaviour that follows from it, asserted directly: one press each way.
    expect(view.moveByChar(EditorSelection.cursor(14), true).head).toBe(15);
    expect(view.moveByChar(EditorSelection.cursor(15), false).head).toBe(14);
    view.destroy();
  });

  it('a concealed marker in the same file IS atomic — the contrast the branch exists for', () => {
    const { view } = mount('**bold** tail', 0);
    // Arrowing right from 0 lands past the whole `**`, not inside it.
    expect(view.moveByChar(EditorSelection.cursor(0), true).head).toBe(2);
    view.destroy();
  });

  // **`keeps BOTH caret-block edges on the one line the join renders as` is
  // gone, not moved.** It guarded a real regression — a per-SOURCE-line walk
  // dropping `--close` when CodeMirror merges two joined lines and keeps only
  // the first decoration — but the treatment it guarded is retired: 033
  // replaced the caret block on lists with the ghost item, which decorates one
  // line and does not walk. The walk's remaining consumers are the active fence
  // and the pp-block source panel, and neither can contain a soft break, so the
  // pairing is no longer reachable. Recorded here rather than deleted silently,
  // because the failure it caught was subtle and someone re-introducing a
  // multi-line treatment needs to know it existed.

  it('deleting the join removes the newline alone — a space\u2019s own gesture', () => {
    const { view } = mount(SOFT, 15);
    view.dispatch({ changes: { from: 14, to: 15 }, userEvent: 'delete.backward' });
    // Not widened to swallow a neighbouring marker: the join is not one.
    expect(view.state.doc.toString()).toBe('It is also theone we have never measured twice.');
    view.destroy();
  });

  it('with no soft-break run the lines stay apart — nothing joins on the surface\u2019s own say-so', () => {
    // The default, and the author's hard break: the core emits no `softBreak`
    // run, so this file's fallback projection copies the block whole.
    const { view } = mount('It is also the  \none we.', 2);
    expect(view.contentDOM.querySelectorAll('.cm-line').length).toBe(2);
    view.destroy();
  });
});

// The way back (design 036 · R14). A footnote is reachable BOTH ways: the
// reference already opens the peek (014 · 2); the note now carries a `↩` at
// its end that navigates to the reference that cited it — the first, when
// there are several — and the reference is a real anchor target, so the link
// is an in-page link to assistive tech and not a glyph with a listener.
describe('richMode — the footnote return link (036 · R14)', () => {
  const REF_BLOCK = 'Body[^n] here';
  const DEF_BLOCK = '[^n]: The note';
  const SRC = `${REF_BLOCK}\n\n${DEF_BLOCK}`;
  const projections: Record<string, RichBlockProjection> = {
    [REF_BLOCK]: {
      text: 'Body1 here',
      affordance: 'none',
      runs: [
        run(0, 4, 'copied', 'plain'),
        run(4, 8, 'substituted', 'footnoteRef', { text: '1' }),
        run(8, 13, 'copied', 'plain'),
      ],
    },
    [DEF_BLOCK]: {
      text: '1 The note',
      affordance: 'none',
      runs: [run(0, 6, 'substituted', 'footnoteMarker', { text: '1' }), run(6, 14, 'copied', 'plain')],
    },
  };
  const mountNotes = (): EditorView =>
    new EditorView({
      state: EditorState.create({
        doc: SRC,
        selection: { anchor: SRC.length },
        extensions: [
          richMode({
            segment: blockSegment,
            renderBlock: renderHtml,
            richProjection: (source) => projections[source] ?? null,
          }),
        ],
      }),
      parent: document.body,
    });

  it("hangs a ↩ at the note's end, as an in-page link to the reference", () => {
    const view = mountNotes();
    const back = view.contentDOM.querySelector('.cm-rich-fnreturn');
    expect(back).not.toBeNull();
    expect(back?.tagName).toBe('A');
    expect(back?.getAttribute('href')).toBe('#fnref-n');
    expect(back?.getAttribute('aria-label')).toBe('Back to reference 1');
    expect(back?.textContent).toBe('↩');
    // …and it sits in the note's line, after the note's text.
    const noteLine = back?.closest('.cm-line');
    expect(noteLine?.textContent).toBe('1The note↩');
    view.destroy();
  });

  it('makes the reference a real anchor target', () => {
    const view = mountNotes();
    const ref = view.contentDOM.querySelector('.cm-rich-fnref');
    expect(ref?.getAttribute('id')).toBe('fnref-n');
    view.destroy();
  });

  it('navigates back to the reference when the ↩ is pressed', () => {
    const view = mountNotes();
    expect(view.state.selection.main.head).toBe(SRC.length);
    const back = view.contentDOM.querySelector('.cm-rich-fnreturn');
    back?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    // The caret lands at the reference's start — the position the peek keys
    // on, and where a reader who wants to keep reading is.
    expect(view.state.selection.main.head).toBe(4);
    view.destroy();
  });

  it('does not anchor a second reference to the same note', () => {
    // `[^n]` twice: the return link goes to the FIRST, so only the first is
    // the target — one id per label, as an anchor target has to be.
    const twice = 'A[^n] and B[^n]';
    const view = new EditorView({
      state: EditorState.create({
        doc: twice,
        extensions: [
          richMode({
            segment: blockSegment,
            renderBlock: renderHtml,
            richProjection: () => ({
              text: 'A1 and B1',
              affordance: 'none',
              runs: [
                run(0, 1, 'copied', 'plain'),
                run(1, 5, 'substituted', 'footnoteRef', { text: '1' }),
                run(5, 11, 'copied', 'plain'),
                run(11, 15, 'substituted', 'footnoteRef', { text: '1' }),
              ],
            }),
          }),
        ],
      }),
      parent: document.body,
    });
    const refs = view.contentDOM.querySelectorAll('.cm-rich-fnref');
    expect(refs).toHaveLength(2);
    expect(refs[0]?.getAttribute('id')).toBe('fnref-n');
    expect(refs[1]?.getAttribute('id')).toBeNull();
    view.destroy();
  });
});

describe('footnoteReferencePos (036 · R14)', () => {
  it('finds the first reference, never the definition', () => {
    expect(footnoteReferencePos('Body[^n] here\n\n[^n]: The note', 'n')).toBe(4);
    expect(footnoteReferencePos('[^n]: The note\n\nBody[^n] here', 'n')).toBe(20);
  });
  it('is null when nothing cites the note', () => {
    expect(footnoteReferencePos('[^n]: An orphan', 'n')).toBeNull();
    expect(footnoteReferencePos('Body[^other] here', 'n')).toBeNull();
  });
  it('treats the label as text, not as a pattern', () => {
    expect(footnoteReferencePos('a[^x.y] b[^xzy]', 'x.y')).toBe(1);
    expect(footnoteReferencePos('a[^xzy] b[^x.y]', 'x.y')).toBe(9);
  });
});

// --- A committed block prefix takes its Visual form at once (043 · #2) -------
//
// Ruled (2026-10-18; D-385 as amended; the ledger's "Committed block prefix
// · D-385") that a block prefix committed by its trailing space draws as the
// settled projection draws it while the caret is still on its line — the
// 2026-09-01 reveal now covers only the UNCOMMITTED marker (`#`, `>`, `---`).
// These pin the decision; the real-browser half (typing on after a whole-line
// replace without corrupting the document) is
// Sprig Edit's `committed-prefix.spec.ts` e2e.
describe('richMode — a committed block prefix conceals as its space is typed (043 · #2)', () => {
  const lastLine = (view: EditorView): Element | undefined => {
    const lines = view.contentDOM.querySelectorAll('.cm-line');
    return lines[lines.length - 1];
  };

  it('`# ` with the caret on its line is concealed, not revealed as tinted source', () => {
    const { view } = mount('Intro\n\n# ', 9);
    expect(lastLine(view)?.textContent).toBe('');
    expect(lastLine(view)?.querySelector('.cm-rich-syntax')).toBeNull();
    view.destroy();
  });

  it('`- ` draws its bullet and `> ` its bar with the caret on the line', () => {
    const bullet = mount('Intro\n\n- ', 9);
    expect(lastLine(bullet.view)?.querySelector('.cm-rich-bullet')?.textContent).toBe('– ');
    expect(lastLine(bullet.view)?.querySelector('.cm-rich-syntax')).toBeNull();
    bullet.view.destroy();
    const quote = mount('Intro\n\n> ', 9);
    expect(lastLine(quote.view)?.querySelector('.cm-rich-quotebar')).not.toBeNull();
    expect(lastLine(quote.view)?.classList.contains('cm-rich-line-quote')).toBe(true);
    quote.view.destroy();
  });

  it('the committed prefix is atomic, so the caret cannot land inside it', () => {
    const { view } = mount('Intro\n\n# ', 9);
    const covers = view.state.facet(EditorView.atomicRanges).some((fn) => {
      let hit = false;
      fn(view).between(7, 9, (from, to) => {
        if (from === 7 && to === 9) hit = true;
      });
      return hit;
    });
    expect(covers).toBe(true);
    view.destroy();
  });

  it('the UNCOMMITTED `>` still shows its source under the caret', () => {
    const { view } = mount('Intro\n\n>', 8);
    expect(lastLine(view)?.textContent).toBe('>');
    expect(lastLine(view)?.querySelector('.cm-rich-syntax')).not.toBeNull();
    view.destroy();
  });

  it('a thematic break is not a prefix: `---` still reveals (unchanged)', () => {
    const { view } = mount('---\n\nafter', 1);
    expect(view.contentDOM.textContent).toContain('---');
    view.destroy();
  });

  // The word-deletion chord is ⌥⌫ on the Mac and Ctrl+Backspace elsewhere —
  // CodeMirror's own platform split, which the keymap follows.
  const mac = /Mac/.test(navigator.platform);
  const backspace = (view: EditorView, word = false): boolean =>
    runScopeHandlers(
      view,
      new KeyboardEvent('keydown', { key: 'Backspace', altKey: word && mac, ctrlKey: word && !mac }),
      'editor',
    );

  it('Backspace right after a concealed `# ` deletes only its committing space', () => {
    const { view } = mount('Intro\n\n# ', 9);
    expect(backspace(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('Intro\n\n#');
    expect(view.state.selection.main.head).toBe(8);
    view.destroy();
  });

  it('…at the very start of the document too', () => {
    const { view } = mount('### ', 4);
    expect(backspace(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('###');
    view.destroy();
  });

  it('Backspace right after a substituted `- ` or `> ` un-makes it the same way', () => {
    for (const prefix of ['- ', '> ']) {
      const { view } = mount(`Intro\n\n${prefix}`, 9);
      expect(backspace(view)).toBe(true);
      expect(view.state.doc.toString()).toBe(`Intro\n\n${prefix[0]}`);
      view.destroy();
    }
  });

  it('the word-deletion chord un-makes it and stops — never past the invisible marker', () => {
    const { view } = mount('Intro\n\n# ', 9);
    expect(backspace(view, true)).toBe(true);
    expect(view.state.doc.toString()).toBe('Intro\n\n#');
    view.destroy();
  });

  it('undo after the prefix Backspace restores the committed prefix in one step, redo un-makes it again', () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: 'Intro\n\n# ',
        selection: { anchor: 9 },
        extensions: [
          history(),
          richMode({
            segment: blockSegment,
            renderBlock: renderHtml,
            richProjection: fakeProjection,
            fence: testFence,
          }),
        ],
      }),
      parent: document.body,
    });
    backspace(view);
    expect(view.state.doc.toString()).toBe('Intro\n\n#');
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('Intro\n\n# ');
    expect(view.state.selection.main.head).toBe(9);
    expect(undoDepth(view.state)).toBe(0);
    expect(redo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('Intro\n\n#');
    view.destroy();
  });

  it('declines where the markers are literal — a copied ordinal, a paragraph of `**`, text after the prefix', () => {
    for (const [doc, caret] of [
      ['Intro\n\n1. one', 13],
      ['Intro\n\n**', 9],
      ['# Title', 7],
    ] as const) {
      const { view } = mount(doc, caret);
      expect(backspace(view), `fired on ${JSON.stringify(doc)}`).toBe(false);
      expect(view.state.doc.toString()).toBe(doc);
      view.destroy();
    }
  });
});

describe('isBlockPrefixRun (the committed-prefix scanner)', () => {
  it('accepts every block prefix, nested and indented', () => {
    for (const text of [
      '# ',
      '###### ',
      '- ',
      '* ',
      '+ ',
      '1. ',
      '1) ',
      '- [ ] ',
      '- [x] ',
      '> ',
      '  - ',
      '> - ',
      '> > ',
      '> # ',
      '#',
      '-[ ]',
    ])
      expect(isBlockPrefixRun(text), text).toBe(true);
  });

  it('rejects anything with text in it, or a malformed ordinal or box', () => {
    for (const text of ['', ' ', '#x', 'a ', '1234567890. ', '1 ', '[y] ', '[ ', '- [ x', '#\u00a0'])
      expect(isBlockPrefixRun(text), JSON.stringify(text)).toBe(false);
  });

  it('scans a pathological run of `#` in linear time (no backtracking)', () => {
    const t0 = performance.now();
    expect(isBlockPrefixRun('#'.repeat(50_000) + 'x')).toBe(false);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
