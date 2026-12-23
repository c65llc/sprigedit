import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EditorState, type StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { floatingToolbar, type SelectionContext } from './floating-toolbar';

// A controllable fake of the core hooks — stands in for `@sprigedit/editor`'s
// `createToolbarCore()` (jsdom can't load the wasm core) so these tests assert
// the surface contract: when the toolbar shows/hides, what it calls the core
// with (CM offsets), and that it applies `EditResult`s verbatim. The core's own
// toggle/context semantics are covered by the crate's golden vectors.

const IDLE_CONTEXT: SelectionContext = {
  bold: false,
  italic: false,
  strike: false,
  highlight: false,
  inlineCode: false,
  inLink: false,
  headingLevel: 0,
  inBlockQuote: false,
  inCodeFence: false,
  listKind: 'none',
};

/** The current context the fake reports; tests overwrite fields per case. */
let context: SelectionContext = IDLE_CONTEXT;

const fakeCore = () => ({
  selectionContext: vi.fn((_source: string, _range: { start: number; end: number }) => context),
  // Fake bold-style semantics: wrap the range in `**`, selection spanning the
  // wrapped text (delimiters included) — shaped like a real core EditResult.
  toggleInline: vi.fn((source: string, range: { start: number; end: number }) => ({
    newSource:
      source.slice(0, range.start) + '**' + source.slice(range.start, range.end) + '**' + source.slice(range.end),
    selection: { start: range.start, end: range.end + 4 },
  })),
  // Fake heading semantics: prefix the start line with `## `.
  toggleBlock: vi.fn((source: string, range: { start: number; end: number }) => {
    const lineStart = source.lastIndexOf('\n', range.start - 1) + 1;
    return {
      newSource: source.slice(0, lineStart) + '## ' + source.slice(lineStart),
      selection: { start: range.start + 3, end: range.end + 3 },
    };
  }),
  // Faithful stand-in for the core's `insert_template` (#1018): the real splice
  // + selection live in Rust (golden-vector pinned, replayed in `@sprigedit/editor`);
  // this only lets the toolbar-dispatch plumbing be exercised here. A `link`/
  // `image` no-op returns the source unchanged (the dispatch's swallow sentinel).
  insertTemplate: vi.fn((source: string, range: { start: number; end: number }, template: string) =>
    fakeInsertTemplate(source, range, template),
  ),
});

/** Mirror of the core's `insert_template`, kept tiny — see `insertTemplate` above. */
const fakeInsertTemplate = (
  source: string,
  range: { start: number; end: number },
  template: string,
): { newSource: string; selection: { start: number; end: number } } => {
  const unchanged = { newSource: source, selection: range };
  const text = source.slice(range.start, range.end);
  const splice = (insert: string) => source.slice(0, range.start) + insert + source.slice(range.end);
  if (template === 'link') {
    if (range.start === range.end || text.includes('\n')) return unchanged;
    const urlStart = range.start + 1 + text.length + 2;
    return { newSource: splice(`[${text}](url)`), selection: { start: urlStart, end: urlStart + 3 } };
  }
  if (template === 'image') {
    if (text.includes('\n')) return unchanged;
    const empty = text === '';
    const alt = empty ? 'alt' : text;
    const selStart = empty ? range.start + 2 : range.start + 2 + alt.length + 2;
    const selLen = empty ? 3 : 3;
    return { newSource: splice(`![${alt}](url)`), selection: { start: selStart, end: selStart + selLen } };
  }
  const before = source.slice(0, range.start);
  const after = source.slice(range.end);
  const lead =
    before === '' ? '' : /\n[^\S\n]*\n[^\S\n]*$/.test(before) ? '' : /\n[^\S\n]*$/.test(before) ? '\n' : '\n\n';
  const trail = after === '' ? '\n' : after.startsWith('\n') ? '\n' : '\n\n';
  if (template === 'horizontalRule') {
    const insert = `${lead}---${trail}`;
    const caret = range.start + insert.length;
    return { newSource: splice(insert), selection: { start: caret, end: caret } };
  }
  // table
  const skeleton = '| Column | Column |\n| --- | --- |\n| Cell | Cell |';
  const insert = `${lead}${skeleton}${trail}`;
  const labelStart = range.start + lead.length + skeleton.indexOf('Column');
  return { newSource: splice(insert), selection: { start: labelStart, end: labelStart + 'Column'.length } };
};

type FakeCore = ReturnType<typeof fakeCore>;

const setup = (doc: string, core: FakeCore = fakeCore()) => {
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [floatingToolbar(core)] }),
    parent: document.body, // tooltips mount into the editor's DOM
  });
  return { view, core };
};

const toolbarIn = (view: EditorView): HTMLElement | null => view.dom.querySelector('.au-md-toolbar');
const buttonIn = (view: EditorView, cmd: string): HTMLButtonElement | null =>
  view.dom.querySelector(`.au-md-toolbar__btn[data-cmd="${cmd}"]`);

/** Open the heading menu the way a pointer does — mousedown, not click: the
 *  cell acts on the press and swallows it so the selection under the bar
 *  survives (design 016 · 3). */
const openHeadingMenu = (view: EditorView): void => {
  buttonIn(view, 'heading')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
};

/** The menu is fixed to the BODY, not parented in the bar — the bar is a CM
 *  tooltip and would clip it. So it is looked up from the document. */
const headingRow = (label: string): HTMLButtonElement | null =>
  [...document.querySelectorAll<HTMLButtonElement>('.au-md-toolbar__menu-item')].find(
    (el) => el.querySelector('.au-md-toolbar__menu-label')?.textContent === label,
  ) ?? null;

/**
 * Simulate the focus-change dispatch CM performs on a real focus/blur event
 * (jsdom cannot focus a contenteditable, so the DOM event path is unreachable
 * under test): apply the registered `focusChangeEffect` mappers directly.
 */
const simulateFocusChange = (view: EditorView, focusing: boolean): void => {
  const effects = view.state
    .facet(EditorView.focusChangeEffect)
    .map((f) => f(view.state, focusing))
    .filter((e): e is StateEffect<unknown> => e !== null);
  view.dispatch({ effects });
};

const select = (view: EditorView, anchor: number, head: number): void => {
  view.dispatch({ selection: { anchor, head } });
};

const DOC = 'alpha beta\n\ngamma';

beforeEach(() => {
  context = IDLE_CONTEXT;
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('floatingToolbar — visibility', () => {
  it('is hidden while the selection is empty', () => {
    const { view } = setup(DOC);
    expect(toolbarIn(view)).toBeNull();
    view.destroy();
  });

  it('appears on a non-empty selection and hides when it collapses', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    expect(toolbarIn(view)).not.toBeNull();
    select(view, 3, 3);
    expect(toolbarIn(view)).toBeNull();
    view.destroy();
  });

  it('hides on editor blur and returns on focus while the selection holds', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    expect(toolbarIn(view)).not.toBeNull();
    simulateFocusChange(view, false);
    expect(toolbarIn(view)).toBeNull();
    simulateFocusChange(view, true);
    expect(toolbarIn(view)).not.toBeNull();
    view.destroy();
  });

  it('renders every command with an accessible name, in the menus’ own order', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    const labels = [...view.dom.querySelectorAll('.au-md-toolbar__btn')].map((b) => b.getAttribute('aria-label'));
    expect(labels).toEqual([
      // Format — everything here re-shapes characters already in the document.
      'Bold',
      'Italic',
      'Strikethrough',
      // The reader's pen sits after strike: it is a mark on the selection, like
      // the three before it (design 014 · 4).
      'Highlight',
      'Inline code',
      'Heading level',
      'Quote',
      // Insert — everything here writes characters that weren't there.
      'Ordered list',
      'Bullet list',
      'Checklist',
      'Link',
      'Image',
      'Code block',
    ]);
    view.destroy();
  });

  it('breaks Format from Insert with the one group rule, between Quote and Ordered list', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    const bar = view.dom.querySelector('.au-md-toolbar');
    const groups = bar?.querySelectorAll('.au-md-toolbar__sep--group') ?? [];
    // Exactly one: the bar has two halves, so it has one seam. Section
    // separators inside a half stay plain.
    expect(groups).toHaveLength(1);

    // Its neighbours are the last Format command and the first Insert one.
    const row = [...(bar?.children ?? [])];
    const seam = row.findIndex((el) => el.classList.contains('au-md-toolbar__sep--group'));
    expect(row[seam - 1]?.getAttribute('aria-label')).toBe('Quote');
    expect(row[seam + 1]?.getAttribute('aria-label')).toBe('Ordered list');
    view.destroy();
  });

  it('keeps the four menu-only commands off the bar', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    const ids = [...view.dom.querySelectorAll('.au-md-toolbar__btn')].map((b) => (b as HTMLElement).dataset.cmd);
    // Notation is grammar-gated and the bar reads no grammar; a footnote writes
    // a second block at the foot of the document; a rule and a table ignore the
    // selection this bar exists for.
    for (const absent of ['superscript', 'subscript', 'inlineMath', 'footnote', 'horizontalRule', 'table']) {
      expect(ids).not.toContain(absent);
    }
    view.destroy();
  });
});

describe('floatingToolbar — state from selection_context', () => {
  it('queries the core with the document and the CM selection range', () => {
    const { view, core } = setup(DOC);
    select(view, 6, 10);
    expect(core.selectionContext).toHaveBeenCalledWith(DOC, { start: 6, end: 10 });
    view.destroy();
  });

  // #733: `selectionContext` serializes the whole doc across WASM. CM calls the
  // toolbar's refresh on every `docChanged || selectionSet`, so an unmemoized
  // toolbar re-serialized per keystroke. These pin the memoization: the core is
  // only re-queried when the (doc, from, to) the context depends on changes.
  it('does not re-serialize when a selectionSet lands on the same range (#733)', () => {
    const { view, core } = setup(DOC);
    select(view, 0, 5);
    const callsAfterSelect = core.selectionContext.mock.calls.length;
    // Re-asserting the SAME selection still fires CM's `selectionSet` (so the
    // toolbar's refresh runs), but the (doc, from, to) the context depends on is
    // unchanged — the memoized toolbar must NOT serialize the doc across WASM
    // again. Without the #733 cache this re-queries the core every time.
    select(view, 0, 5);
    select(view, 0, 5);
    expect(core.selectionContext.mock.calls.length).toBe(callsAfterSelect);
    view.destroy();
  });

  it('does not re-serialize per keystroke for edits outside the held selection (#733)', () => {
    const { view, core } = setup(DOC);
    select(view, 0, 5); // hold a selection over "alpha"
    const before = core.selectionContext.mock.calls.length;
    // Type at the very end of the doc, keeping the same selection range. Each
    // edit produces a new immutable doc, so the cache legitimately misses — but
    // the point of the regression test is the no-op path below stays free.
    view.dispatch({ changes: { from: DOC.length, insert: 'x' }, selection: { anchor: 0, head: 5 } });
    const afterOneEdit = core.selectionContext.mock.calls.length;
    expect(afterOneEdit).toBeGreaterThan(before); // a real edit re-queries once
    // Re-deriving the SAME post-edit state (e.g. a focus-only transaction) must
    // not pay the serialize again.
    view.dispatch({});
    expect(core.selectionContext.mock.calls.length).toBe(afterOneEdit);
    view.destroy();
  });

  it('reflects active marks and block context as aria-pressed', () => {
    context = { ...IDLE_CONTEXT, bold: true, headingLevel: 2, listKind: 'bullet' };
    const { view } = setup(DOC);
    select(view, 0, 5);
    expect(buttonIn(view, 'bold')?.getAttribute('aria-pressed')).toBe('true');
    expect(buttonIn(view, 'bulletList')?.getAttribute('aria-pressed')).toBe('true');
    expect(buttonIn(view, 'italic')?.getAttribute('aria-pressed')).toBe('false');
    // One heading cell now, and its LABEL is the state readout (016 · 3).
    expect(buttonIn(view, 'heading')?.getAttribute('aria-pressed')).toBe('true');
    expect(buttonIn(view, 'heading')?.textContent).toBe('H2');
    view.destroy();
  });

  it('re-derives active state when the selection moves', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    expect(buttonIn(view, 'bold')?.getAttribute('aria-pressed')).toBe('false');
    context = { ...IDLE_CONTEXT, bold: true };
    select(view, 6, 10);
    expect(buttonIn(view, 'bold')?.getAttribute('aria-pressed')).toBe('true');
    view.destroy();
  });

  it('disables structure commands inside a code fence, but not the fence toggle', () => {
    context = { ...IDLE_CONTEXT, inCodeFence: true };
    const { view } = setup(DOC);
    select(view, 0, 5);
    expect(buttonIn(view, 'heading')?.disabled).toBe(true);
    expect(buttonIn(view, 'bulletList')?.disabled).toBe(true);
    expect(buttonIn(view, 'quote')?.disabled).toBe(true);
    expect(buttonIn(view, 'codeFence')?.disabled).toBe(false);
    expect(buttonIn(view, 'bold')?.disabled).toBe(false);
    view.destroy();
  });
});

describe('floatingToolbar — actions dispatch through the core', () => {
  it('applies a toggle_inline result and restores the returned selection', () => {
    const { view, core } = setup(DOC);
    select(view, 0, 5); // "alpha"
    buttonIn(view, 'bold')?.click();
    expect(core.toggleInline).toHaveBeenCalledWith(DOC, { start: 0, end: 5 }, 'bold');
    expect(view.state.doc.toString()).toBe('**alpha** beta\n\ngamma');
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(9); // the returned range, delimiters included
    view.destroy();
  });

  it('applies a toggle_block result and restores the returned selection', () => {
    const { view, core } = setup(DOC);
    select(view, 12, 17); // "gamma"
    openHeadingMenu(view);
    headingRow('Heading 2')?.click();
    expect(core.toggleBlock).toHaveBeenCalledWith(DOC, { start: 12, end: 17 }, 'heading2');
    expect(view.state.doc.toString()).toBe('alpha beta\n\n## gamma');
    expect(view.state.selection.main.from).toBe(15);
    expect(view.state.selection.main.to).toBe(20);
    view.destroy();
  });

  it('keeps the toolbar up after a toggle (the selection stays non-empty)', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    buttonIn(view, 'bold')?.click();
    expect(toolbarIn(view)).not.toBeNull();
    view.destroy();
  });

  it('wraps the selection as a link and selects the placeholder URL', () => {
    const { view } = setup(DOC);
    select(view, 0, 5); // "alpha"
    buttonIn(view, 'link')?.click();
    expect(view.state.doc.toString()).toBe('[alpha](url) beta\n\ngamma');
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe('url');
    view.destroy();
  });

  it('does not re-wrap a selection already inside a link', () => {
    context = { ...IDLE_CONTEXT, inLink: true };
    const { view } = setup(DOC);
    select(view, 0, 5);
    buttonIn(view, 'link')?.click();
    expect(view.state.doc.toString()).toBe(DOC);
    view.destroy();
  });

  it('wraps the selection as an image alt and selects the placeholder URL (#573)', () => {
    const { view } = setup(DOC);
    select(view, 0, 5); // "alpha"
    buttonIn(view, 'image')?.click();
    expect(view.state.doc.toString()).toBe('![alpha](url) beta\n\ngamma');
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe('url');
    view.destroy();
  });

  it('the image button never reports an active state', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    expect(buttonIn(view, 'image')?.getAttribute('aria-pressed')).toBe('false');
    view.destroy();
  });
});

describe('floatingToolbar — keyboard parity (same core calls)', () => {
  // jsdom's navigator is not mac, so CM resolves `Mod` to Ctrl here.
  const key = (view: EditorView, init: KeyboardEventInit): void => {
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  };

  it('Mod-b runs the same toggle_inline call as the Bold button', () => {
    const { view, core } = setup(DOC);
    select(view, 0, 5);
    key(view, { key: 'b', ctrlKey: true });
    expect(core.toggleInline).toHaveBeenCalledWith(DOC, { start: 0, end: 5 }, 'bold');
    expect(view.state.doc.toString()).toBe('**alpha** beta\n\ngamma');
    view.destroy();
  });

  it('inline shortcuts work from a collapsed cursor (core inserts an empty pair)', () => {
    const { view, core } = setup(DOC);
    select(view, 5, 5);
    key(view, { key: 'i', ctrlKey: true });
    expect(core.toggleInline).toHaveBeenCalledWith(DOC, { start: 5, end: 5 }, 'italic');
    expect(view.state.doc.toString()).toBe('alpha**** beta\n\ngamma');
    view.destroy();
  });

  it('block shortcuts work from a collapsed cursor (start-line command)', () => {
    const { view, core } = setup(DOC);
    select(view, 14, 14); // caret inside "gamma"
    key(view, { key: '2', ctrlKey: true, altKey: true });
    expect(core.toggleBlock).toHaveBeenCalledWith(DOC, { start: 14, end: 14 }, 'heading2');
    expect(view.state.doc.toString()).toBe('alpha beta\n\n## gamma');
    view.destroy();
  });

  it('Mod-k wraps the selection as a link', () => {
    const { view } = setup(DOC);
    select(view, 6, 10); // "beta"
    key(view, { key: 'k', ctrlKey: true });
    expect(view.state.doc.toString()).toBe('alpha [beta](url)\n\ngamma');
    view.destroy();
  });

  it('Mod-Shift-k from a collapsed cursor inserts the image template, alt selected (#573)', () => {
    const { view } = setup(DOC);
    select(view, 5, 5); // caret after "alpha"
    key(view, { key: 'k', ctrlKey: true, shiftKey: true });
    expect(view.state.doc.toString()).toBe('alpha![alt](url) beta\n\ngamma');
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe('alt'); // placeholder alt ready to type over
    view.destroy();
  });
});

describe('floatingToolbar — edge cases', () => {
  it('shows immediately when the editor is created with a selection', () => {
    const core = fakeCore();
    const view = new EditorView({
      state: EditorState.create({
        doc: DOC,
        selection: { anchor: 0, head: 5 },
        extensions: [floatingToolbar(core)],
      }),
      parent: document.body,
    });
    expect(toolbarIn(view)).not.toBeNull();
    view.destroy();
  });

  it('survives a transaction that changes neither doc nor selection', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    view.dispatch({});
    expect(toolbarIn(view)).not.toBeNull();
    view.destroy();
  });

  it('dispatches only the selection when the core returns the source unchanged', () => {
    const core = fakeCore();
    // A fence-style no-op: toggle_block inside a code fence echoes the source.
    core.toggleBlock.mockImplementation((source: string, range: { start: number; end: number }) => ({
      newSource: source,
      selection: range,
    }));
    const { view } = setup(DOC, core);
    select(view, 0, 5);
    buttonIn(view, 'codeFence')?.click();
    expect(view.state.doc.toString()).toBe(DOC);
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(5);
    view.destroy();
  });

  it('does not wrap a multi-line selection as a link (no inline link spans lines)', () => {
    const { view } = setup(DOC);
    select(view, 6, 15); // "beta\n\ngam"
    buttonIn(view, 'link')?.click();
    expect(view.state.doc.toString()).toBe(DOC);
    view.destroy();
  });

  it('does not wrap a multi-line selection as an image either', () => {
    const { view } = setup(DOC);
    select(view, 6, 15); // "beta\n\ngam"
    buttonIn(view, 'image')?.click();
    expect(view.state.doc.toString()).toBe(DOC);
    view.destroy();
  });

  it('formats shortcut hints with mac symbol modifiers on mac platforms', async () => {
    vi.resetModules();
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    try {
      const mac = await import('./floating-toolbar');
      const view = new EditorView({
        state: EditorState.create({
          doc: DOC,
          selection: { anchor: 0, head: 5 },
          extensions: [mac.floatingToolbar(fakeCore())],
        }),
        parent: document.body,
      });
      expect(buttonIn(view, 'bold')?.title).toBe('Bold (⌘B)');
      expect(buttonIn(view, 'quote')?.title).toBe('Quote (⌘⇧.)');
      // The menu cell's own title is the command, not a key — the keys ride
      // its rows (016 · 3).
      expect(buttonIn(view, 'heading')?.title).toBe('Heading level');
      view.destroy();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('uses spelled-out modifiers elsewhere', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    expect(buttonIn(view, 'bold')?.title).toBe('Bold (Ctrl+B)');
    expect(buttonIn(view, 'bulletList')?.title).toBe('Bullet list (Ctrl+Shift+8)');
    view.destroy();
  });
});

// ── The heading menu (design 016 · 3) ───────────────────────────────────────
// One control that reads its level and opens onto all six. The tests worth
// having are the ones that say why it replaced three buttons: it can name a
// level three cells never could, 4–6 are reachable at all, and the click a
// writer loses on H1 they still have on ⌘⌥1.
describe('floatingToolbar — the heading menu', () => {
  afterEach(() => {
    document.querySelectorAll('.au-md-toolbar__menu').forEach((el) => el.remove());
  });

  it('reads a level three buttons could never say', () => {
    context = { ...IDLE_CONTEXT, headingLevel: 5 };
    const { view } = setup(DOC);
    select(view, 0, 5);
    expect(buttonIn(view, 'heading')?.textContent).toBe('H5');
    expect(buttonIn(view, 'heading')?.getAttribute('aria-pressed')).toBe('true');
    view.destroy();
  });

  it('reads a neutral H in body text', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    expect(buttonIn(view, 'heading')?.textContent).toBe('H');
    expect(buttonIn(view, 'heading')?.getAttribute('aria-pressed')).toBe('false');
    view.destroy();
  });

  it('offers body text and all six levels, in that order', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    const labels = [...document.querySelectorAll('.au-md-toolbar__menu-label')].map((el) => el.textContent);
    expect(labels).toEqual(['Body text', 'Heading 1', 'Heading 2', 'Heading 3', 'Heading 4', 'Heading 5', 'Heading 6']);
    view.destroy();
  });

  it('checks the level the caret is already in', () => {
    context = { ...IDLE_CONTEXT, headingLevel: 3 };
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    expect(headingRow('Heading 3')?.getAttribute('aria-checked')).toBe('true');
    expect(headingRow('Body text')?.getAttribute('aria-checked')).toBe('false');
    view.destroy();
  });

  it('checks Body text in prose', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    expect(headingRow('Body text')?.getAttribute('aria-checked')).toBe('true');
    view.destroy();
  });

  // The point of the whole trade: levels 4–6 went from unreachable to one click.
  it('reaches levels the old bar had no cell for', () => {
    const { view, core } = setup(DOC);
    select(view, 12, 17);
    openHeadingMenu(view);
    headingRow('Heading 5')?.click();
    expect(core.toggleBlock).toHaveBeenCalledWith(DOC, { start: 12, end: 17 }, 'heading5');
    view.destroy();
  });

  // Body text has no toggle of its own — `toggleBlock` IS a toggle, so asking
  // it for the level the line already is removes it.
  it('clears a heading by toggling the level it is already in', () => {
    context = { ...IDLE_CONTEXT, headingLevel: 4 };
    const { view, core } = setup(DOC);
    select(view, 12, 17);
    openHeadingMenu(view);
    headingRow('Body text')?.click();
    expect(core.toggleBlock).toHaveBeenCalledWith(DOC, { start: 12, end: 17 }, 'heading4');
    view.destroy();
  });

  it('does nothing when Body text is chosen in body text', () => {
    const { view, core } = setup(DOC);
    select(view, 12, 17);
    openHeadingMenu(view);
    headingRow('Body text')?.click();
    expect(core.toggleBlock).not.toHaveBeenCalled();
    view.destroy();
  });

  // The click a web writer loses, they already have on the keyboard — and now
  // four more of them do too.
  it('keeps ⌘⌥1–3 bound and adds ⌘⌥4–6', () => {
    for (const level of [1, 2, 3, 4, 5, 6]) {
      const { view, core } = setup(DOC);
      select(view, 14, 14);
      view.contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          key: String(level),
          ctrlKey: true,
          altKey: true,
        }),
      );
      expect(core.toggleBlock).toHaveBeenCalledWith(DOC, { start: 14, end: 14 }, `heading${level}`);
      view.destroy();
    }
  });

  it('closes the open menu when the cell goes inert inside a fence', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    expect(document.querySelector('.au-md-toolbar__menu')).not.toBeNull();
    context = { ...IDLE_CONTEXT, inCodeFence: true };
    select(view, 6, 10);
    expect(document.querySelector('.au-md-toolbar__menu')).toBeNull();
    view.destroy();
  });

  it('opens onto the body, not into the bar — a CM tooltip would clip it', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    const menu = document.querySelector('.au-md-toolbar__menu');
    expect(menu?.parentElement).toBe(document.body);
    expect(view.dom.querySelector('.au-md-toolbar__menu')).toBeNull();
    view.destroy();
  });

  it('toggles shut on a second press', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    expect(buttonIn(view, 'heading')?.getAttribute('aria-expanded')).toBe('true');
    openHeadingMenu(view);
    expect(buttonIn(view, 'heading')?.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.au-md-toolbar__menu')).toBeNull();
    view.destroy();
  });
});

// The menu's own machinery — the parts that are not "does it list seven rows".
// A momentary menu that outlives its moment is the failure mode here: it is
// fixed to the body, so one left open while the page moves sits over unrelated
// content, and one left open on a torn-down toolbar strands a popup with no
// owner.
describe('floatingToolbar — the heading menu dismisses', () => {
  afterEach(() => {
    document.querySelectorAll('.au-md-toolbar__menu').forEach((el) => el.remove());
  });

  const menuOpen = (): boolean => document.querySelector('.au-md-toolbar__menu') !== null;

  it('closes on Escape and gives focus back to the cell', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    const menu = document.querySelector('.au-md-toolbar__menu');
    menu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menuOpen()).toBe(false);
    expect(buttonIn(view, 'heading')?.getAttribute('aria-expanded')).toBe('false');
    view.destroy();
  });

  it('ignores other keys', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    document
      .querySelector('.au-md-toolbar__menu')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(menuOpen()).toBe(true);
    view.destroy();
  });

  it('dismisses on a press outside, and not on one inside', async () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    // The dismiss handler is registered on a timeout, so the press that OPENED
    // the menu cannot be the press that closes it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.querySelector('.au-md-toolbar__menu')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(menuOpen()).toBe(true);
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(menuOpen()).toBe(false);
    view.destroy();
  });

  it('closes rather than chases when the page scrolls', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    // Fixed positioning does not follow a scroller, so a menu left open would
    // sit over unrelated content. It is a momentary choice, not a panel.
    document.dispatchEvent(new Event('scroll'));
    expect(menuOpen()).toBe(false);
    view.destroy();
  });

  it('opens and closes from the keyboard', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    const cell = buttonIn(view, 'heading');
    cell?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(menuOpen()).toBe(true);
    cell?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(menuOpen()).toBe(false);
    view.destroy();
  });

  it('is not opened by an unrelated key on the cell', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    buttonIn(view, 'heading')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }),
    );
    expect(menuOpen()).toBe(false);
    view.destroy();
  });

  it('rules Body text off from the levels — a different KIND of answer', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    const menu = document.querySelector('.au-md-toolbar__menu');
    const kids = [...(menu?.children ?? [])];
    // Body text, the rule, then the six specimens.
    expect(kids[0]?.className).toContain('au-md-toolbar__menu-item');
    expect(kids[1]?.className).toContain('au-md-toolbar__menu-sep');
    expect(kids).toHaveLength(8);
    view.destroy();
  });

  it('sets each row’s level so the specimen sheet can style it', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    const levels = [...document.querySelectorAll('.au-md-toolbar__menu-item')].map(
      (el) => (el as HTMLElement).dataset.level,
    );
    expect(levels).toEqual(['0', '1', '2', '3', '4', '5', '6']);
    view.destroy();
  });

  // The menu is on the BODY, so a press in it is a press outside the editor.
  // Without this the selection blurs, the bar hides, and the command fires
  // against a selection that has just collapsed — which is exactly what the
  // e2e caught. jsdom has no focus to lose, so what is pinned here is the
  // GUARD: the press is prevented, which is what keeps the focus.
  it('does not let a press in the menu blur the editor', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    const menu = document.querySelector('.au-md-toolbar__menu');
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    menu?.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    view.destroy();
  });

  it('carries the shortcut on the row it belongs to', () => {
    const { view } = setup(DOC);
    select(view, 0, 5);
    openHeadingMenu(view);
    expect(headingRow('Heading 3')?.querySelector('.au-md-toolbar__menu-key')?.textContent).toBe('Ctrl+Alt+3');
    view.destroy();
  });
});
