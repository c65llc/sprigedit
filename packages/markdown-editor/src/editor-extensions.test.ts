import { describe, it, expect, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { CompletionContext } from '@codemirror/autocomplete';
import { undo } from '@codemirror/commands';
import { forceParsing } from '@codemirror/language';
import { createRichMode } from '@sprigedit/editor';
import {
  mentionRanges,
  mentionCompletionSource,
  markdownEditorExtensions,
  reconfigureEditorMode,
  type EditorSigil,
  type MentionSource,
} from './editor-extensions';

const hashtag: EditorSigil = { sigil: '#', pattern: /(?:^|[^\w`])#([a-z0-9][a-z0-9_-]*)/gi };
const person: EditorSigil = { sigil: '@', pattern: /(?:^|[^\w`])@([a-z0-9][a-z0-9_-]*)/gi };

describe('mentionRanges', () => {
  it('finds a hashtag token span (sigil + name, excluding any boundary char)', () => {
    // "a #tag" — the pattern consumes the space, but the range is just "#tag".
    const ranges = mentionRanges('a #tag', [hashtag]);
    expect(ranges).toEqual([{ start: 2, end: 6, sigil: '#' }]);
  });

  it('finds multiple sigils in document order', () => {
    const ranges = mentionRanges('ask @dave about #plumbing', [hashtag, person]);
    expect(ranges.map((r) => r.sigil)).toEqual(['@', '#']);
    expect(ranges[0]).toMatchObject({ sigil: '@' });
    expect(ranges[0]!.start).toBeLessThan(ranges[1]!.start);
  });

  it('matches a mention at the very start of the text', () => {
    expect(mentionRanges('#first up', [hashtag])).toEqual([{ start: 0, end: 6, sigil: '#' }]);
  });

  it('requires a word boundary before the sigil', () => {
    expect(mentionRanges('a#b', [hashtag])).toEqual([]);
    expect(mentionRanges('me@host', [person])).toEqual([]);
  });

  it('returns nothing for plain text', () => {
    expect(mentionRanges('just words here', [hashtag, person])).toEqual([]);
  });
});

const completionAt = (doc: string, pos = doc.length, explicit = false): CompletionContext =>
  new CompletionContext(EditorState.create({ doc }), pos, explicit);

describe('mentionCompletionSource', () => {
  const tags: MentionSource = { sigil: '#', options: (q) => ['wrench', 'wrap', 'wifi'].filter((o) => o.startsWith(q)) };
  const people: MentionSource = { sigil: '@', options: (q) => ['dave', 'dana'].filter((o) => o.startsWith(q)) };
  const source = mentionCompletionSource([tags, people]);

  it('offers matching tag names after a #query, anchored just past the sigil', () => {
    const result = source(completionAt('fix #wr'));
    expect(result).not.toBeNull();
    // `from` keeps the '#', replacing only the typed name.
    expect(result!.from).toBe('fix #wr'.length - 'wr'.length);
    expect(result!.options.map((o) => o.label)).toEqual(['wrench', 'wrap']);
  });

  it('routes to the matching source by sigil', () => {
    const result = source(completionAt('ping @da'));
    expect(result!.options.map((o) => o.label)).toEqual(['dave', 'dana']);
  });

  it('completes a name in parts when the source says what joins them', () => {
    const names = ['trip.timeline', 'trip.timeline#days', 'trip.day'];
    const refs: MentionSource = {
      sigil: '@',
      nameCharacters: '.#/~',
      options: (q) => names.filter((o) => o.startsWith(q)),
    };
    const whole = mentionCompletionSource([tags, refs])(completionAt('Tap @trip.timeline#da'));
    expect(whole!.from).toBe('Tap @'.length);
    expect(whole!.options.map((o) => o.label)).toEqual(['trip.timeline#days']);
    // The list is kept while one part is typed, and asked for again at the next.
    const validFor = mentionCompletionSource([refs])(completionAt('Tap @trip.ti'))!.validFor as RegExp;
    expect(['trip.time', 'trip.', 'trip.timeline#', 'trips'].map((text) => validFor.test(text))).toEqual([
      true,
      true,
      false,
      false,
    ]);
    // Without them a name still ends at the first such character.
    expect(source(completionAt('see @dave.x'))).toBeNull();
  });

  it('takes a hyphen among the joining characters as itself, not as a range', () => {
    const labels = (nameCharacters: string, text: string) =>
      mentionCompletionSource([{ sigil: '@', nameCharacters, options: () => ['a/b-c'] }])(completionAt(text))?.options;
    expect(labels('.#/~-', 'see @a/b')).toHaveLength(1);
    expect(labels('/-~', 'see @a/b')).toHaveLength(1);
    expect(labels('/-~', 'see @a:b')).toBeUndefined();
  });

  it('does not trigger mid-word (no boundary before the sigil)', () => {
    expect(source(completionAt('a#b'))).toBeNull();
  });

  it('returns an empty option list (not a full dump) right after a bare sigil', () => {
    const result = source(completionAt('note #'));
    expect(result).not.toBeNull();
    expect(result!.options).toEqual([]);
  });

  it('dumps the full list for a bare sigil when completion is explicit', () => {
    const result = source(completionAt('note #', 'note #'.length, true));
    expect(result!.options.map((o) => o.label)).toEqual(['wrench', 'wrap', 'wifi']);
  });

  it('returns null when the cursor is not after any sigil', () => {
    expect(source(completionAt('plain text'))).toBeNull();
  });

  it('supports the {label, apply} option form for hybrid sigils', () => {
    // A wiki `[[ ]]` link source: the popup shows the Title (`label`), but the
    // inserted text is the `id|Title]]` payload (`apply`).
    const links: MentionSource = {
      sigil: '[[',
      options: () => [{ label: 'My Page', apply: 'abc123|My Page]]' }],
    };
    const result = mentionCompletionSource([links])(completionAt('see [[My'));
    expect(result).not.toBeNull();
    expect(result!.options).toHaveLength(1);
    expect(result!.options[0]!.label).toBe('My Page');
    expect(result!.options[0]!.apply).toBe('abc123|My Page]]');
    // `from` sits just past the `[[`, so apply replaces only the typed query.
    expect(result!.from).toBe('see [['.length);
  });
});

// The list-continuation / outdent keymap is the editor's headline markdown
// behaviour, but it only exists once the extensions are assembled at the right
// precedence (Prec.high, ahead of the default Enter/Backspace). These exercise
// `markdownEditorExtensions` as a whole through a live EditorView, dispatching
// real key events the way the mounted editor would — see #219.
//
// **These run in SOURCE mode**, which is `mount`'s default and is now a ruling
// rather than an accident of the harness (033): ⏎ continues a list in Source as
// it does in the projection modes, because the keymap is a sibling of the mode
// compartment rather than inside it. The GHOST ITEM is the opposite — a
// projection affordance that Source must not get — and that is asserted at the
// foot of this block.
describe('markdownEditorExtensions (assembled keymap)', () => {
  const mount = (doc: string, opts: { cursor?: number; onChange?: (v: string) => void } = {}): EditorView => {
    const view = new EditorView({
      doc,
      selection: { anchor: opts.cursor ?? doc.length },
      extensions: markdownEditorExtensions({
        sigils: [hashtag],
        mentionSources: [],
        onChange: opts.onChange ?? (() => {}),
      }),
      parent: document.body,
    });
    // Commands inspect the syntax tree. Initial parsing is time-sliced, so a
    // busy CI worker can otherwise press Enter before the task marker exists.
    if (!forceParsing(view, view.state.doc.length, 1_000)) {
      view.destroy();
      throw new Error('The keymap fixture did not finish syntax parsing');
    }
    return view;
  };

  const press = (view: EditorView, key: string): boolean =>
    runScopeHandlers(view, new KeyboardEvent('keydown', { key }), 'editor');

  it('continues a bullet list on Enter (markdown list auto-continue)', () => {
    const view = mount('- first');
    try {
      expect(press(view, 'Enter')).toBe(true);
      expect(view.state.doc.toString()).toBe('- first\n- ');
    } finally {
      view.destroy();
    }
  });

  it('gives Source mode NO ghost item — it is a projection affordance', () => {
    // 033. Source mode shows the file, so a phantom row that is not in it would
    // be the surface lying about the bytes — the same reason the line-number
    // gutter is Source-only in reverse. Structural rather than a check: the
    // ghost is built inside `richMode`, which the mode compartment installs for
    // `rich` alone, and this is what says so if a later refactor moves it.
    const view = mount('- alpha\n\nafter', { cursor: 7 });
    try {
      expect(view.contentDOM.querySelector('.cm-rich-ghost-marker')).toBeNull();
      expect(view.contentDOM.querySelector('.cm-rich-line-ghost')).toBeNull();
    } finally {
      view.destroy();
    }
  });

  it('continues a list from the MIDDLE of one, splitting the item it sits in', () => {
    // 033 states this as a ruling; the core has answered it since it shipped
    // (`list_continuation`, 39 golden vectors). Asserted here through the
    // assembled web keymap so the two cannot drift: a new item at the same
    // indent on the next line, and a caret mid-line leaves the remainder as the
    // new item's body.
    const split = mount('  - onetwo', { cursor: 7 });
    try {
      expect(press(split, 'Enter')).toBe(true);
      expect(split.state.doc.toString()).toBe('  - one\n  - two');
    } finally {
      split.destroy();
    }

    const middle = mount('- one\n- three', { cursor: 5 });
    try {
      expect(press(middle, 'Enter')).toBe(true);
      expect(middle.state.doc.toString()).toBe('- one\n- \n- three');
    } finally {
      middle.destroy();
    }
  });

  it('exits the list on Enter from an empty item, at EVERY position', () => {
    // `nonTightLists: false`. The library's default declines to exit from the
    // SECOND item of a tight list — it inserts a blank line and keeps the
    // bullet — so leaving a two-item list used to cost two presses where the
    // first item and the third onward cost one. The flag makes every position
    // behave the same, which is also what the core's `list_continuation` does
    // for the native shells (crates/amicus-editor/src/list_continuation.rs).
    for (const [doc, want] of [
      ['- ', ''], // the only item
      ['- a\n- ', '- a\n'], // the second — the one that used to differ
      ['- a\n- b\n- ', '- a\n- b\n'], // the third
      ['- [ ] a\n- [ ] ', '- [ ] a\n'], // and a checklist, the reported case
    ] as const) {
      const view = mount(doc);
      try {
        expect(press(view, 'Enter')).toBe(true);
        expect(view.state.doc.toString()).toBe(want);
      } finally {
        view.destroy();
      }
    }
  });

  it('continues an ORDERED list, in every shape a reader can write one', () => {
    // A reader reported (#2765): "I can create an ordered list. But hitting
    // enter at the end of the line doesn't create a new ordered list entry."
    // It did not reproduce on iOS, and the finding named no surface — so 033
    // left four of them untested against it, this one included.
    //
    // The gap was real even though the behaviour is not: every case in this
    // block above was a BULLET or a TASK. The web's continuation is
    // CodeMirror's `insertNewlineContinueMarkup`, a different implementation
    // from the core's `list_continuation` that the native shells call, so
    // "the core has 39 golden vectors" says nothing about this surface. Ten of
    // those vectors are ordered; none of them ran here.
    //
    // Probed in the assembled keymap before it was written down, and each of
    // these is the measured answer rather than the expected one.
    for (const [doc, want, why] of [
      ['1. buy milk', '1. buy milk\n2. ', 'the reported case, verbatim'],
      ['1) buy milk', '1) buy milk\n2) ', 'the paren delimiter keeps its own shape'],
      ['1. a\n2. b', '1. a\n2. b\n3. ', 'from the end of a list already two items long'],
      ['   1. nested', '   1. nested\n   2. ', 'an indented item keeps its indent'],
      ['> 1. quoted', '> 1. quoted\n> 2. ', 'a quote wrapping an ordered list carries the marker'],
      ['10. ten', '10. ten\n11. ', 'a two-digit marker increments rather than restarting'],
    ] as const) {
      const view = mount(doc);
      try {
        expect(press(view, 'Enter'), why).toBe(true);
        expect(view.state.doc.toString(), why).toBe(want);
      } finally {
        view.destroy();
      }
    }
  });

  it('exits an ORDERED list from an empty item, and renumbers what is below', () => {
    // The other half of the rule, and the half the reader would hit next. The
    // empty-item branch is where `nonTightLists: false` matters, so the ordered
    // case has to be asserted at the same three positions the bullet case is.
    for (const [doc, want] of [
      ['1. ', ''],
      ['1. a\n2. ', '1. a\n'],
      ['1. a\n2. b\n3. ', '1. a\n2. b\n'],
    ] as const) {
      const view = mount(doc);
      try {
        expect(press(view, 'Enter')).toBe(true);
        expect(view.state.doc.toString()).toBe(want);
      } finally {
        view.destroy();
      }
    }
  });

  it('continues a task item UNCHECKED even when the one above is ticked', () => {
    const view = mount('- [x] done');
    try {
      expect(press(view, 'Enter')).toBe(true);
      expect(view.state.doc.toString()).toBe('- [x] done\n- [ ] ');
    } finally {
      view.destroy();
    }
  });

  it('keeps a loose list loose when continuing it', () => {
    // `nonTightLists: false` governs the EMPTY-ITEM branch only; the blank line
    // between items of an already-loose list still comes from the document.
    const view = mount('- a\n\n- b');
    try {
      expect(press(view, 'Enter')).toBe(true);
      expect(view.state.doc.toString()).toBe('- a\n\n- b\n\n- ');
    } finally {
      view.destroy();
    }
  });

  it('does not inject a list marker when Enter is pressed on a plain line', () => {
    // The markdown keymap must be scoped to list context only — outside a list
    // Enter is an ordinary newline, not a continuation.
    const view = mount('hello');
    try {
      press(view, 'Enter');
      expect(view.state.doc.toString()).toBe('hello\n');
    } finally {
      view.destroy();
    }
  });

  it('opens a `---` absorbed as a setext underline into a rule (spec 2026-09-01)', () => {
    // CommonMark reads `para\n---` as a level-2 heading, so the rule gesture
    // under prose silently produced a heading and nothing drew. R5: Visual
    // matches Bear and Notion, which have no setext heading at all.
    const view = mount('para\n---');
    try {
      expect(press(view, 'Enter')).toBe(true);
      expect(view.state.doc.toString()).toBe('para\n\n---\n');
      expect(view.state.selection.main.head).toBe(10);
    } finally {
      view.destroy();
    }
  });

  it('leaves a break that is already its own block alone', () => {
    for (const doc of ['para\n\n---', '# H\n---', '- i\n---']) {
      const view = mount(doc);
      try {
        press(view, 'Enter');
        // An ordinary newline — no blank line conjured in front of the rule.
        expect(view.state.doc.toString()).toBe(`${doc}\n`);
      } finally {
        view.destroy();
      }
    }
  });

  it('leaves `===` and a lone `-` alone — neither is a rule gesture', () => {
    for (const doc of ['para\n===', 'para\n-']) {
      const view = mount(doc);
      try {
        press(view, 'Enter');
        expect(view.state.doc.toString()).toBe(`${doc}\n`);
      } finally {
        view.destroy();
      }
    }
  });

  it('does not open a rule from mid-line, or with a selection', () => {
    const mid = mount('para\n---', { cursor: 7 });
    try {
      press(mid, 'Enter');
      expect(mid.state.doc.toString()).toBe('para\n--\n-');
    } finally {
      mid.destroy();
    }
    const sel = mount('para\n---');
    try {
      sel.dispatch({ selection: { anchor: 5, head: 8 } });
      press(sel, 'Enter');
      expect(sel.state.doc.toString()).not.toBe('para\n\n---\n');
    } finally {
      sel.destroy();
    }
  });

  it('continues a blockquote on Enter (quote auto-continue)', () => {
    const view = mount('> first');
    try {
      expect(press(view, 'Enter')).toBe(true);
      expect(view.state.doc.toString()).toBe('> first\n> ');
    } finally {
      view.destroy();
    }
  });

  it('exits the blockquote on Enter from a marker-only line (#1975)', () => {
    // Enter after "> first" auto-continues to "> "; Enter AGAIN must end the
    // quote (drop the markers), not chain "> " lines forever — the same exit
    // gesture lists already have. Without it, the next heading/code fence the
    // writer types is silently swallowed into the quote.
    const view = mount('> first\n> ');
    try {
      expect(press(view, 'Enter')).toBe(true);
      expect(view.state.doc.toString()).toBe('> first\n');
      expect(view.state.selection.main.head).toBe('> first\n'.length);
    } finally {
      view.destroy();
    }
  });

  it('exits a nested blockquote the same way', () => {
    const view = mount('> > deep\n> > ');
    try {
      expect(press(view, 'Enter')).toBe(true);
      expect(view.state.doc.toString()).toBe('> > deep\n');
    } finally {
      view.destroy();
    }
  });

  it('does not exit the quote when a selection is active', () => {
    const view = mount('> first\n> ');
    try {
      view.dispatch({ selection: { anchor: 8, head: 10 } });
      press(view, 'Enter');
      // With a range selected, Enter falls through to the ordinary handlers
      // (replace selection with newline) rather than the quote-exit.
      expect(view.state.doc.toString()).toBe('> first\n\n');
    } finally {
      view.destroy();
    }
  });

  it('leaves a ">" line inside a fenced code block alone', () => {
    // "> " is content inside a fence, not a quote marker — the exit command
    // must fall through to a plain newline.
    const doc = '```\n>\n```';
    const view = mount(doc, { cursor: '```\n>'.length });
    try {
      press(view, 'Enter');
      expect(view.state.doc.toString()).toBe('```\n>\n\n```');
    } finally {
      view.destroy();
    }
  });

  it('removes the list marker on Backspace right after it (outdent)', () => {
    const view = mount('- ');
    try {
      expect(press(view, 'Backspace')).toBe(true);
      expect(view.state.doc.toString()).toBe('');
    } finally {
      view.destroy();
    }
  });

  it('reports edits made through the assembled keymap to onChange', () => {
    const onChange = vi.fn();
    const view = mount('- a', { onChange });
    try {
      press(view, 'Enter');
      expect(onChange).toHaveBeenLastCalledWith('- a\n- ');
    } finally {
      view.destroy();
    }
  });
});

// The editor advertises its line-ness to assistive tech via aria-multiline.
// A submit-on-Enter field (#643, the single-line CaptureBar) is effectively
// single-line — Enter submits rather than inserting a newline — so it must
// report `aria-multiline="false"` and hint the soft keyboard's Enter as "send".
// #734: inline-mention decorations are derived from the visible viewport and
// rebuilt on edits (not by an O(doc) whole-document rescan per keystroke). These
// assert the user-visible contract is unchanged — a mention is decorated, a
// freshly-typed one gains its mark, and a deleted one loses it — through a live
// view (in jsdom the whole short doc is the viewport).
describe('markdownEditorExtensions (mention decorations track edits)', () => {
  const mountIn = (doc: string): { view: EditorView; container: HTMLElement } => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const view = new EditorView({
      doc,
      extensions: markdownEditorExtensions({ sigils: [hashtag, person], mentionSources: [], onChange: () => {} }),
      parent: container,
    });
    return { view, container };
  };
  const marks = (c: HTMLElement): string[] =>
    Array.from(c.querySelectorAll('.cm-au-mention')).map((el) => el.textContent ?? '');

  it('decorates an initial mention', () => {
    const { view, container } = mountIn('hello #world and @dave');
    try {
      expect(marks(container)).toEqual(['#world', '@dave']);
    } finally {
      view.destroy();
    }
  });

  it('decorates a mention typed after mount (rebuild on docChanged)', () => {
    const { view, container } = mountIn('plain text');
    try {
      view.dispatch({ changes: { from: view.state.doc.length, insert: ' #new' } });
      expect(marks(container)).toEqual(['#new']);
    } finally {
      view.destroy();
    }
  });

  it('drops the decoration when the mention text is deleted', () => {
    const { view, container } = mountIn('keep #tag');
    try {
      expect(marks(container)).toEqual(['#tag']);
      // Delete "#tag" (and the leading space).
      view.dispatch({ changes: { from: 'keep'.length, to: view.state.doc.length, insert: '' } });
      expect(marks(container)).toEqual([]);
    } finally {
      view.destroy();
    }
  });
});

// #802: each `view.visibleRanges` entry is widened to whole lines so a mention
// split across a viewport boundary still matches against full line context.
// When an intra-line gap (a fold / atomic decoration that splits one viewport
// line) puts two entries on the SAME line, the widened slices overlap — and a
// naive loop would feed RangeSetBuilder out-of-order / overlapping adds and
// throw. jsdom reports the whole short doc as one viewport, so we stub
// `visibleRanges` to reproduce the two-ranges-on-one-line shape directly.
describe('markdownEditorExtensions (overlapping widened visible ranges, #802)', () => {
  const mountIn = (doc: string): { view: EditorView; container: HTMLElement } => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const view = new EditorView({
      doc,
      extensions: markdownEditorExtensions({ sigils: [hashtag, person], mentionSources: [], onChange: () => {} }),
      parent: container,
    });
    return { view, container };
  };
  const marks = (c: HTMLElement): string[] =>
    Array.from(c.querySelectorAll('.cm-au-mention')).map((el) => el.textContent ?? '');

  // Force the decoration rebuild to see two visible ranges that, once widened to
  // whole lines, both cover the (single-line) document. Returns a cleanup fn.
  const stubTwoRangesOnOneLine = (view: EditorView): (() => void) => {
    const len = view.state.doc.length;
    const split = Math.floor(len / 2);
    const spy = vi.spyOn(view, 'visibleRanges', 'get').mockReturnValue([
      { from: 0, to: split },
      { from: split, to: len },
    ]);
    return () => spy.mockRestore();
  };

  it('does not throw and decorates each mention once when widened ranges overlap', () => {
    // Single line → both stubbed visible ranges widen to the SAME whole line.
    const { view, container } = mountIn('hello #world and @dave here');
    let restore: () => void = () => {};
    try {
      restore = stubTwoRangesOnOneLine(view);
      // Trigger a rebuild via a no-op-style edit (append + delete keeps text).
      expect(() => {
        view.dispatch({ changes: { from: view.state.doc.length, insert: ' #x' } });
        view.dispatch({ changes: { from: view.state.doc.length - 3, to: view.state.doc.length, insert: '' } });
      }).not.toThrow();
      // Each mention is decorated exactly once — no duplicate from the overlap.
      expect(marks(container)).toEqual(['#world', '@dave']);
    } finally {
      restore();
      view.destroy();
    }
  });

  it('decorates mentions across two genuinely distinct widened line ranges', () => {
    // A two-line doc where the stub puts each line in its own range; the second
    // range starts past `last`, so both lines' mentions are emitted in order.
    const { view, container } = mountIn('first #one line\nsecond @two line');
    let restore: () => void = () => {};
    try {
      const len = view.state.doc.length;
      const newlineAt = view.state.doc.toString().indexOf('\n');
      const spy = vi.spyOn(view, 'visibleRanges', 'get').mockReturnValue([
        { from: 0, to: newlineAt },
        { from: newlineAt + 1, to: len },
      ]);
      restore = () => spy.mockRestore();
      expect(() => {
        view.dispatch({ changes: { from: len, insert: ' #x' } });
        view.dispatch({ changes: { from: view.state.doc.length - 3, to: view.state.doc.length, insert: '' } });
      }).not.toThrow();
      expect(marks(container)).toEqual(['#one', '@two']);
    } finally {
      restore();
      view.destroy();
    }
  });
});

describe('markdownEditorExtensions (aria-multiline vs submitOnEnter)', () => {
  const mountContent = (opts: { submitOnEnter?: boolean } = {}): { view: EditorView; content: HTMLElement } => {
    const view = new EditorView({
      doc: '',
      extensions: markdownEditorExtensions({
        sigils: [],
        mentionSources: [],
        onChange: () => {},
        ariaLabel: 'Capture',
        ...(opts.submitOnEnter !== undefined ? { submitOnEnter: opts.submitOnEnter } : {}),
      }),
      parent: document.body,
    });
    return { view, content: view.contentDOM };
  };

  it('reports aria-multiline="true" and no enterkeyhint for a multi-line editor (default)', () => {
    const { view, content } = mountContent();
    try {
      expect(content.getAttribute('aria-multiline')).toBe('true');
      expect(content.hasAttribute('enterkeyhint')).toBe(false);
    } finally {
      view.destroy();
    }
  });

  it('reports aria-multiline="false" and enterkeyhint="send" when submitOnEnter is true', () => {
    const { view, content } = mountContent({ submitOnEnter: true });
    try {
      expect(content.getAttribute('aria-multiline')).toBe('false');
      expect(content.getAttribute('enterkeyhint')).toBe('send');
    } finally {
      view.destroy();
    }
  });
});

// Where the reader is (#2393) — what the outline's footer states, and the row
// it marks as current. Reported off the SCROLL extent, so a reader consulting
// an outline is answered about what they are LOOKING at rather than where the
// caret was parked.
describe('onReadingPosition', () => {
  const mountReader = (onReadingPosition: (fraction: number) => void): EditorView =>
    new EditorView({
      state: EditorState.create({
        doc: 'alpha\nbeta\ngamma',
        extensions: [
          markdownEditorExtensions({ sigils: [], mentionSources: [], onChange: () => {}, onReadingPosition }),
        ],
      }),
      parent: document.body,
    });

  /** jsdom has no layout, so the scroller's geometry is stated outright. */
  const layout = (view: EditorView, { top, height, client }: { top: number; height: number; client: number }): void => {
    Object.defineProperty(view.scrollDOM, 'scrollHeight', { value: height, configurable: true });
    Object.defineProperty(view.scrollDOM, 'clientHeight', { value: client, configurable: true });
    Object.defineProperty(view.scrollDOM, 'scrollTop', { value: top, configurable: true, writable: true });
  };

  it('reports the fraction on scroll, and only when the whole percent changes', () => {
    const onReadingPosition = vi.fn();
    const view = mountReader(onReadingPosition);
    try {
      layout(view, { top: 200, height: 1000, client: 200 });
      view.scrollDOM.dispatchEvent(new Event('scroll'));
      expect(onReadingPosition).toHaveBeenLastCalledWith(0.25);
      // The same position again is not news.
      const calls = onReadingPosition.mock.calls.length;
      view.scrollDOM.dispatchEvent(new Event('scroll'));
      expect(onReadingPosition.mock.calls.length).toBe(calls);
    } finally {
      view.destroy();
    }
  });

  it('clamps past the ends, and answers 0 for a document that does not scroll', () => {
    const onReadingPosition = vi.fn();
    const view = mountReader(onReadingPosition);
    try {
      layout(view, { top: 5000, height: 1000, client: 200 });
      view.scrollDOM.dispatchEvent(new Event('scroll'));
      expect(onReadingPosition).toHaveBeenLastCalledWith(1);
      // A document shorter than its pane has no extent — and is not "100%".
      layout(view, { top: 0, height: 100, client: 400 });
      view.scrollDOM.dispatchEvent(new Event('scroll'));
      expect(onReadingPosition).toHaveBeenLastCalledWith(0);
    } finally {
      view.destroy();
    }
  });

  it('re-reports when an EDIT changes the extent, not only when the reader scrolls', () => {
    const onReadingPosition = vi.fn();
    const view = mountReader(onReadingPosition);
    try {
      layout(view, { top: 300, height: 1000, client: 200 });
      view.dispatch({ changes: { from: 0, insert: 'more text\n' } });
      expect(onReadingPosition).toHaveBeenLastCalledWith(0.375);
    } finally {
      view.destroy();
    }
  });
});

// The first keystroke into a BLANK document opens its title (spec
// 2026-09-11-first-line-title-and-scratch-naming). Through the REAL core —
// the test setup instantiates the committed wasm — so these pin the shipped
// answer and the wiring: WHEN the handler asks, and that one transaction
// carries the `# ` and the typed character together.
describe('first-line title (spec 2026-09-11)', () => {
  const mountBlank = (doc: string, firstLineTitle: boolean | undefined) =>
    new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: markdownEditorExtensions({
          sigils: [],
          mentionSources: [],
          onChange: () => {},
          ...(firstLineTitle === undefined ? {} : { firstLineTitle }),
        }),
      }),
      parent: document.body,
    });

  /** Drive the input handlers the way CodeMirror does for a keystroke. */
  const type = (view: EditorView, text: string): boolean => {
    const at = view.state.selection.main.head;
    return view.state.facet(EditorView.inputHandler).some((h) => h(view, at, at, text, () => null as never));
  };

  it('the first letter into a blank document becomes `# ` plus the letter, caret after it', () => {
    const view = mountBlank('', true);
    try {
      expect(type(view, 'T')).toBe(true);
      expect(view.state.doc.toString()).toBe('# T');
      expect(view.state.selection.main.head).toBe(3);
    } finally {
      view.destroy();
    }
  });

  it('undo removes the typed character and the `# ` together', () => {
    const view = mountBlank('', true);
    try {
      type(view, 'T');
      expect(undo(view)).toBe(true);
      expect(view.state.doc.toString()).toBe('');
    } finally {
      view.destroy();
    }
  });

  it('an astral character lands the caret after the whole character', () => {
    const view = mountBlank('', true);
    try {
      type(view, '😀');
      expect(view.state.doc.toString()).toBe('# 😀');
      expect(view.state.selection.main.head).toBe(4); // UTF-16: `# ` + a surrogate pair
    } finally {
      view.destroy();
    }
  });

  it('a markup opener, a document with text, and the setting being off all fall through', () => {
    for (const [doc, text, on] of [
      ['', '-', true],
      ['', '1', true],
      ['a', 'b', true],
      ['', 'T', false],
      ['', 'T', undefined],
    ] as const) {
      const view = mountBlank(doc, on);
      try {
        expect(type(view, text), `${JSON.stringify([doc, text, on])} should be a plain insertion`).toBe(false);
        expect(view.state.doc.toString()).toBe(doc);
      } finally {
        view.destroy();
      }
    }
  });
});

describe('typing after a bare task marker (#2953)', () => {
  const mount = (doc: string, at = doc.length) =>
    new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: at },
        extensions: markdownEditorExtensions({
          sigils: [],
          mentionSources: [],
          onChange: () => {},
          mode: 'rich',
          rich: createRichMode(() => ''),
        }),
      }),
      parent: document.body,
    });
  const type = (view: EditorView, text: string) => {
    const { from, to } = view.state.selection.main;
    return view.state.facet(EditorView.inputHandler).some((h) => h(view, from, to, text, () => null as never));
  };
  it('keeps the checkbox and typed word together in one undo step', () => {
    const view = mount('- [ ]');
    try {
      expect(type(view, 'a')).toBe(true);
      expect(view.state.doc.toString()).toBe('- [ ] a');
      expect(view.state.selection.main.head).toBe(7);
      expect(undo(view)).toBe(true);
      expect(view.state.doc.toString()).toBe('- [ ]');
    } finally {
      view.destroy();
    }
  });
  it('converts scalar offsets back to UTF-16 and preserves the following line', () => {
    const view = mount('😀\n- [X]\nnext', 8);
    try {
      expect(type(view, '👩🏽')).toBe(true);
      expect(view.state.doc.toString()).toBe('😀\n- [X] 👩🏽\nnext');
      expect(view.state.selection.main.head).toBe(13);
    } finally {
      view.destroy();
    }
  });
  it('declines whitespace, selections, labelled tasks and fenced text', () => {
    for (const [doc, text, at] of [
      ['- [ ]', ' ', 5],
      ['- [ ]', '\n', 5],
      ['- [ ] abc', 'z', 5],
      ['```\n- [ ]\n```', 'z', 9],
    ] as const) {
      const view = mount(doc, at);
      try {
        expect(type(view, text)).toBe(false);
        expect(view.state.doc.toString()).toBe(doc);
      } finally {
        view.destroy();
      }
    }
    const view = mount('- [ ]');
    try {
      view.dispatch({ selection: { anchor: 4, head: 5 } });
      expect(type(view, 'x')).toBe(false);
    } finally {
      view.destroy();
    }
  });
  it('stops rewriting when reconfigured to Source', () => {
    const view = mount('- [ ]');
    try {
      view.dispatch({ effects: reconfigureEditorMode('source', undefined, undefined) });
      expect(type(view, 'a')).toBe(false);
      view.dispatch({ changes: { from: 5, insert: 'a' }, userEvent: 'input.type' });
      expect(view.state.doc.toString()).toBe('- [ ]a');
    } finally {
      view.destroy();
    }
  });
  it('leaves a paste transaction verbatim', () => {
    const view = mount('- [ ]');
    try {
      view.dispatch({ changes: { from: 5, insert: 'abc' }, userEvent: 'input.paste' });
      expect(view.state.doc.toString()).toBe('- [ ]abc');
    } finally {
      view.destroy();
    }
  });
});
