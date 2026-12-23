// The imperative handle `mountMarkdownEditor` returns: format, formatDocument,
// visual-mode settle, Find + history, and the non-keyboard entries. These moved
// here from the React component's tests because
// what they assert is this module's behaviour, which every framework wrapper
// shares; the wrapper's own test only checks that its handle delegates here.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EditorView } from '@codemirror/view';
import { mountMarkdownEditor, type MarkdownEditorController, type MarkdownEditorOptions } from './mount';
import { createSplitSyncGroup } from './split-sync-group';

const hosts: HTMLElement[] = [];
const controllers: MarkdownEditorController[] = [];

const mount = (
  options: MarkdownEditorOptions,
): { host: HTMLElement; editor: MarkdownEditorController; view: EditorView } => {
  const host = document.createElement('div');
  host.className = 'au-md-editor';
  document.body.append(host);
  hosts.push(host);
  const editor = mountMarkdownEditor(host, options);
  controllers.push(editor);
  const view = EditorView.findFromDOM(host.querySelector('.cm-editor')!);
  if (view === null) throw new Error('no EditorView mounted');
  return { host, editor, view };
};

afterEach(() => {
  controllers.splice(0).forEach((c) => c.destroy());
  hosts.splice(0).forEach((h) => h.remove());
});

describe('mountMarkdownEditor — format() handle (#628)', () => {
  // The same controllable core-hook fakes as floating-toolbar.test.ts — these
  // assert the handle dispatches through the SAME command set as the toolbar,
  // not the core's toggle semantics (golden-vectored in the crate).
  const fakeToolbar = () => ({
    selectionContext: vi.fn(() => ({
      bold: false,
      italic: false,
      strike: false,
      highlight: false,
      inlineCode: false,
      inLink: false,
      headingLevel: 0,
      inBlockQuote: false,
      inCodeFence: false,
      listKind: 'none' as const,
    })),
    toggleInline: vi.fn((source: string, range: { start: number; end: number }, mark: string) => ({
      newSource: `${mark}!${source}`,
      selection: { start: range.start, end: range.end },
    })),
    toggleBlock: vi.fn((source: string, range: { start: number; end: number }, kind: string) => ({
      newSource: `${kind}!${source}`,
      selection: { start: range.start, end: range.end },
    })),
    // Faithful stand-in for the core's `insert_template` (#1018): the real splice
    // lives in Rust (golden-vector pinned, replayed in `@sprigedit/editor`); this
    // lets the format() handle's template dispatch be exercised here.
    insertTemplate: vi.fn((source: string, range: { start: number; end: number }, template: string) => {
      const text = source.slice(range.start, range.end);
      const splice = (insert: string) => source.slice(0, range.start) + insert + source.slice(range.end);
      const sel = (start: number, len: number) => ({ start, end: start + len });
      if (template === 'link') {
        if (range.start === range.end || text.includes('\n')) return { newSource: source, selection: range };
        return { newSource: splice(`[${text}](url)`), selection: sel(range.start + 1 + text.length + 2, 3) };
      }
      if (template === 'image') {
        if (text.includes('\n')) return { newSource: source, selection: range };
        const empty = text === '';
        const alt = empty ? 'alt' : text;
        return {
          newSource: splice(`![${alt}](url)`),
          selection: empty ? sel(range.start + 2, 3) : sel(range.start + 2 + alt.length + 2, 3),
        };
      }
      const before = source.slice(0, range.start);
      const after = source.slice(range.end);
      const lead =
        before === '' ? '' : /\n[^\S\n]*\n[^\S\n]*$/.test(before) ? '' : /\n[^\S\n]*$/.test(before) ? '\n' : '\n\n';
      const trail = after === '' ? '\n' : after.startsWith('\n') ? '\n' : '\n\n';
      if (template === 'horizontalRule') {
        const insert = `${lead}---${trail}`;
        return { newSource: splice(insert), selection: sel(range.start + insert.length, 0) };
      }
      const skeleton = '| Column | Column |\n| --- | --- |\n| Cell | Cell |';
      const insert = `${lead}${skeleton}${trail}`;
      return { newSource: splice(insert), selection: sel(range.start + lead.length + skeleton.indexOf('Column'), 6) };
    }),
  });

  const mountWithToolbar = (value = 'alpha beta') => {
    const onChange = vi.fn();
    const toolbar = fakeToolbar();
    const { editor, view } = mount({ value, onChange, toolbar });
    return { editor, view, onChange, toolbar };
  };

  it('routes inline marks through the injected toggleInline', () => {
    const { editor, onChange, toolbar } = mountWithToolbar();
    editor.format('bold');
    expect(toolbar.toggleInline).toHaveBeenCalledWith('alpha beta', { start: 0, end: 0 }, 'bold');
    expect(onChange).toHaveBeenLastCalledWith('bold!alpha beta');
  });

  it.each(['italic', 'strike', 'code'] as const)('%s routes through toggleInline too', (mark) => {
    const { editor, toolbar } = mountWithToolbar();
    editor.format(mark);
    expect(toolbar.toggleInline).toHaveBeenCalledWith('alpha beta', { start: 0, end: 0 }, mark);
  });

  it('routes block toggles through the injected toggleBlock', () => {
    const { editor, onChange, toolbar } = mountWithToolbar();
    editor.format('quote');
    expect(toolbar.toggleBlock).toHaveBeenCalledWith('alpha beta', { start: 0, end: 0 }, 'quote');
    expect(onChange).toHaveBeenLastCalledWith('quote!alpha beta');
  });

  it('memoizes the built command set across calls (one formatCommands per editor)', () => {
    const { editor, toolbar } = mountWithToolbar();
    editor.format('bold');
    editor.format('quote');
    // Both dispatched against the same injected hooks — the cached set.
    expect(toolbar.toggleInline).toHaveBeenCalledTimes(1);
    expect(toolbar.toggleBlock).toHaveBeenCalledTimes(1);
  });

  it('link wraps the selection with the placeholder URL selected', () => {
    const { editor, view, onChange } = mountWithToolbar();
    view.dispatch({ selection: { anchor: 0, head: 5 } }); // "alpha"
    editor.format('link');
    expect(onChange).toHaveBeenLastCalledWith('[alpha](url) beta');
  });

  it('link is a no-op on an empty selection (nothing to wrap)', () => {
    const { editor, onChange } = mountWithToolbar();
    editor.format('link');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('image inserts the full template with the alt placeholder on an empty selection', () => {
    const { editor, onChange } = mountWithToolbar('');
    editor.format('image');
    expect(onChange).toHaveBeenLastCalledWith('![alt](url)');
  });

  it('image uses a non-empty selection as the alt text', () => {
    const { editor, view, onChange } = mountWithToolbar();
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    editor.format('image');
    expect(onChange).toHaveBeenLastCalledWith('![alpha](url) beta');
  });

  it('horizontalRule lands `---` on its own block from an empty document', () => {
    const { editor, onChange } = mountWithToolbar('');
    editor.format('horizontalRule');
    expect(onChange).toHaveBeenLastCalledWith('---\n');
  });

  it('horizontalRule pads with blank lines when inserted mid-line', () => {
    const { editor, view, onChange } = mountWithToolbar('alpha beta');
    view.dispatch({ selection: { anchor: 5 } }); // mid-line
    editor.format('horizontalRule');
    expect(onChange).toHaveBeenLastCalledWith('alpha\n\n---\n\n beta');
  });

  it('horizontalRule reuses an existing blank line above the cursor', () => {
    const { editor, view, onChange } = mountWithToolbar('alpha\n\n');
    view.dispatch({ selection: { anchor: 7 } }); // after the blank line
    editor.format('horizontalRule');
    expect(onChange).toHaveBeenLastCalledWith('alpha\n\n---\n');
  });

  it('table inserts the GFM skeleton via the core template hook', () => {
    const { editor, onChange } = mountWithToolbar('');
    editor.format('table');
    expect(onChange.mock.calls.at(-1)?.[0] as string).toMatch(/\| *-+ *\|/);
  });

  it('insertTable() rides the same template hook', () => {
    const { editor, onChange, toolbar } = mountWithToolbar('');
    editor.insertTable();
    expect(toolbar.insertTemplate).toHaveBeenCalledWith('', { start: 0, end: 0 }, 'table');
    expect(onChange.mock.calls.at(-1)?.[0] as string).toMatch(/\| *-+ *\|/);
  });

  it('core-backed commands are no-ops without the toolbar option', () => {
    const onChange = vi.fn();
    const { editor } = mount({ value: 'text', onChange });
    // Every format command — table included now (#1018) — rides the injected
    // toolbar hooks, so all are inert until the toolbar option is wired.
    editor.format('bold');
    editor.format('horizontalRule');
    editor.format('table');
    editor.insertTable();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('mountMarkdownEditor — formatDocument() handle (#629)', () => {
  // A controllable formatter fake (the production implementation is
  // @sprigedit/editor's formatDocument over the wasm core, golden-vectored in the
  // crate) — these assert the surface wiring: minimal change, caret remap,
  // and the canonical no-op.
  const fakeFormat = (newSource: string, caretMap: (pos: number) => number = (pos) => pos) => ({
    formatDocument: vi.fn(() => ({ newSource, caretMap })),
  });

  const mountWithFormat = (value: string, format: ReturnType<typeof fakeFormat>) => {
    const onChange = vi.fn();
    const { editor, view } = mount({ value, onChange, format });
    return { editor, view, onChange };
  };

  it('dispatches the formatted source through the injected formatter', () => {
    const format = fakeFormat('- alpha\n- beta\n');
    const { editor, onChange } = mountWithFormat('*   alpha\n*  beta', format);
    editor.formatDocument();
    expect(format.formatDocument).toHaveBeenCalledWith('*   alpha\n*  beta');
    expect(onChange).toHaveBeenLastCalledWith('- alpha\n- beta\n');
  });

  it('remaps the caret through the returned map (no visible jump)', () => {
    // Caret sits at 5 in the original; the formatter says that lands at 3.
    const format = fakeFormat('- alpha beta', (pos) => Math.max(0, pos - 2));
    const { editor, view } = mountWithFormat('*   alpha beta', format);
    view.dispatch({ selection: { anchor: 5 } });
    editor.formatDocument();
    expect(view.state.selection.main.head).toBe(3);
  });

  it('remaps anchor and head independently for a range selection', () => {
    const format = fakeFormat('- alpha beta', (pos) => Math.max(0, pos - 2));
    const { editor, view } = mountWithFormat('*   alpha beta', format);
    view.dispatch({ selection: { anchor: 4, head: 9 } });
    editor.formatDocument();
    const { anchor, head } = view.state.selection.main;
    expect(anchor).toBe(2);
    expect(head).toBe(7);
  });

  it('dispatches NOTHING when the document is already canonical (ADR 0014 exact-preservation)', () => {
    const format = fakeFormat('- alpha\n');
    const { editor, onChange } = mountWithFormat('- alpha\n', format);
    editor.formatDocument();
    expect(format.formatDocument).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('is a no-op without the format option', () => {
    const onChange = vi.fn();
    const { editor } = mount({ value: '*   messy', onChange });
    editor.formatDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});

// Count replace decorations currently active across the view's decoration facets.
const replaceCount = (view: EditorView): number => {
  let n = 0;
  for (const get of view.state.facet(EditorView.decorations)) {
    const set = typeof get === 'function' ? get(view) : get;
    set.between(0, view.state.doc.length, () => {
      n += 1;
    });
  }
  return n;
};

// Deterministic blank-line block segmenter over CM positions (stands in for
// @sprigedit/editor-wasm `segment()`), so these assert the surface wiring.
const blockSegment = (source: string): { start: number; end: number }[] => {
  const blocks: { start: number; end: number }[] = [];
  let offset = 0;
  for (const chunk of source.split('\n\n')) {
    if (chunk.trim().length > 0) blocks.push({ start: offset, end: offset + chunk.length });
    offset += chunk.length + 2;
  }
  return blocks;
};

describe('mountMarkdownEditor — visual mode', () => {
  // "alpha" [0,5], "beta" [7,11]; caret defaults to 0 → block 0 active.
  const DOC = 'alpha\n\nbeta';

  it('source mode (default) installs no block widgets', () => {
    const visual = { segment: vi.fn(blockSegment), renderBlock: vi.fn((s: string) => `<p>${s}</p>`) };
    const { view } = mount({ value: DOC, onChange: () => {}, visual });
    expect(replaceCount(view)).toBe(0);
    expect(visual.segment).not.toHaveBeenCalled();
  });

  it('visual mode replaces every block except the one holding the cursor', () => {
    const visual = { segment: vi.fn(blockSegment), renderBlock: vi.fn((s: string) => `<p>${s}</p>`) };
    const { view } = mount({ value: DOC, onChange: () => {}, mode: 'visual', visual });
    expect(replaceCount(view)).toBe(1); // beta rendered, alpha is active source
    expect(visual.renderBlock).toHaveBeenCalledWith('beta');
    expect(visual.renderBlock).not.toHaveBeenCalledWith('alpha');
  });

  it('toggles visual mode on and off at runtime without remounting', () => {
    const visual = { segment: blockSegment, renderBlock: (s: string) => `<p>${s}</p>` };
    const base = { value: DOC, onChange: () => {}, visual };
    const { editor, view, host } = mount(base);
    expect(replaceCount(view)).toBe(0);

    editor.update({ ...base, mode: 'visual' });
    expect(EditorView.findFromDOM(host.querySelector('.cm-editor')!)).toBe(view); // same EditorView instance
    expect(replaceCount(view)).toBe(1);

    editor.update({ ...base, mode: 'source' });
    expect(replaceCount(view)).toBe(0); // widgets gone, back to plain source
  });

  it('settle() re-segments via the imperative handle', () => {
    const segment = vi.fn(blockSegment);
    const { editor } = mount({
      value: DOC,
      onChange: () => {},
      mode: 'visual',
      visual: { segment, renderBlock: (s) => s },
    });
    segment.mockClear();
    editor.settle();
    expect(segment).toHaveBeenCalledTimes(1);
  });

  it('settle() is a harmless no-op in source mode', () => {
    const { editor } = mount({ value: DOC, onChange: () => {} });
    expect(() => editor.settle()).not.toThrow();
  });
});

describe('mountMarkdownEditor — the Find + history handle (013 · 1f/4e)', () => {
  const mounted = (value = 'alpha beta gamma beta') => mount({ value, onChange: () => {} });

  it('find() opens the band and puts the caret in the query field', () => {
    const { editor, host } = mounted();
    editor.find();
    const field = host.querySelector<HTMLInputElement>('.au-find input[name="search"]');
    expect(field).not.toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it('find() is idempotent — a second call re-focuses rather than toggling shut', () => {
    const { editor, host } = mounted();
    editor.find();
    editor.find();
    expect(host.querySelector('.au-find')).not.toBeNull();
  });

  it('findWithReplace() opens the band with the Replace row already down', () => {
    const { editor, host } = mounted();
    editor.findWithReplace();
    const replaceRow = host.querySelector('.au-find__row--replace');
    expect(replaceRow?.hasAttribute('hidden')).toBe(false);
    // …and does not toggle it shut when invoked again.
    editor.findWithReplace();
    expect(host.querySelector('.au-find__row--replace')?.hasAttribute('hidden')).toBe(false);
  });

  it('closeFind() closes an open band and is a no-op otherwise', () => {
    const { editor, host } = mounted();
    editor.closeFind(); // nothing open: no throw
    editor.find();
    editor.closeFind();
    expect(host.querySelector('.au-find')).toBeNull();
  });

  it('findNext/findPrevious step matches without focus in the field', () => {
    const { editor, host, view } = mounted();
    editor.find();
    const field = host.querySelector<HTMLInputElement>('.au-find input[name="search"]')!;
    field.value = 'beta';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    editor.findNext();
    const first = view.state.selection.main.from;
    editor.findNext();
    editor.findPrevious();
    // The commands ran against the live query: they landed on a match.
    expect(view.state.sliceDoc(first, first + 4)).toBe('beta');
    expect(host.querySelector('.au-find')).not.toBeNull();
  });

  it('undo() / redo() drive the same history the ⌘Z keymap does', () => {
    const changes: string[] = [];
    const { editor, view } = mount({ value: 'start', onChange: (v) => changes.push(v) });
    view.dispatch({ changes: { from: 5, insert: '!' }, userEvent: 'input.type' });
    editor.undo();
    expect(view.state.doc.toString()).toBe('start');
    editor.redo();
    expect(view.state.doc.toString()).toBe('start!');
  });
});

/* ── design 027 · slice 4 · 4 ──────────────────────────────────────────────
 * "A command reachable only by keystroke is not shipped on the phones."
 * Image insert was a DRAG and the slash menu was a typed `/`; neither is a
 * gesture a touch device or a menu bar can perform. These assert the two
 * handle methods that give them a second door — and, as much as the rule
 * itself, that a door with nothing behind it is never opened. */
describe('mountMarkdownEditor — the non-keyboard entries (027 · slice 4)', () => {
  const linkStrategy = { getStrategy: () => 'link' as const };
  const pickerIn = (host: HTMLElement): HTMLInputElement => host.querySelector<HTMLInputElement>('input[type="file"]')!;

  it('carries one hidden image picker per editor, accepting images and more than one', () => {
    const { host } = mount({ value: 'body', onChange: () => {}, imageInsert: linkStrategy });
    const input = pickerIn(host);
    expect(input.accept).toBe('image/*');
    expect(input.multiple).toBe(true);
    // Out of layout AND out of the tab order: it is a mechanism, not a control.
    expect(input.hidden).toBe(true);
    expect(input.tabIndex).toBe(-1);
  });

  it('insertImage() opens that picker — the path a phone and a menu row can take', () => {
    const { editor, host } = mount({ value: 'body', onChange: () => {}, imageInsert: linkStrategy });
    const click = vi.spyOn(pickerIn(host), 'click');
    editor.insertImage();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('insertImage() opens NOTHING when the host wired no image pipeline', () => {
    const { editor, host } = mount({ value: 'body', onChange: () => {} });
    const click = vi.spyOn(pickerIn(host), 'click');
    editor.insertImage();
    // A picker whose result goes nowhere is worse than no picker.
    expect(click).not.toHaveBeenCalled();
  });

  it('a picked file rides the SAME pipeline as a drop — strategy, name and all', () => {
    const changes: string[] = [];
    const { host } = mount({ value: 'body', onChange: (v) => changes.push(v), imageInsert: linkStrategy });
    const input = pickerIn(host);
    const file = new File([new Uint8Array([1, 2, 3])], 'sea wall.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
    // The `link` strategy references the file's own name, %-escaped — the same
    // markdown a drop of the same file writes.
    expect(changes.at(-1)).toContain('![sea wall](sea%20wall.png)');
  });

  it('insertBlockMenu() opens the slash menu without a typed slash', () => {
    const changes: string[] = [];
    const { editor, host } = mount({
      value: '',
      onChange: (v) => changes.push(v),
      blockInsert: { items: [{ id: 'check', label: 'Checklist', fallback: 'task list', template: '- [ ] ' }] },
    });
    editor.insertBlockMenu();
    expect(changes.at(-1)).toBe('/');
    expect(document.querySelector('.au-blockinsert')).not.toBeNull();
    expect(host.querySelector('.cm-content')).not.toBeNull();
  });

  it('insertBlockMenu() writes nothing when the host wired no catalog', () => {
    const changes: string[] = [];
    const { editor } = mount({ value: '', onChange: (v) => changes.push(v) });
    editor.insertBlockMenu();
    // Not even the anchoring `/`: a stray slash in the document would be the
    // whole defect, with the menu it exists for missing.
    expect(changes).toEqual([]);
    expect(document.querySelector('.au-blockinsert')).toBeNull();
  });

  it('onOpenFrontmatter fires for the label that names the hidden block (row 4)', () => {
    const onOpenFrontmatter = vi.fn();
    const { host } = mount({ value: '---\ntitle: x\n---\n\nbody', onChange: () => {}, onOpenFrontmatter });
    // The label is drawn by rich mode; what this asserts is the HOST seam —
    // that the event it fires reaches a listener at all, which it did not
    // before (it bubbled out of view.dom into nothing).
    host.querySelector('.cm-content')!.dispatchEvent(new CustomEvent('au-open-frontmatter', { bubbles: true }));
    expect(onOpenFrontmatter).toHaveBeenCalledTimes(1);
  });

  it('stops listening for the frontmatter door once the editor is gone', () => {
    const onOpenFrontmatter = vi.fn();
    const { editor, host } = mount({ value: 'body', onChange: () => {}, onOpenFrontmatter });
    const cm = host.querySelector('.cm-editor')!;
    editor.destroy();
    cm.dispatchEvent(new CustomEvent('au-open-frontmatter', { bubbles: true }));
    expect(onOpenFrontmatter).not.toHaveBeenCalled();
  });
});

describe('mountMarkdownEditor — create-time options', () => {
  it('a placeholder, a first-line title, a split pane and a link handler given at mount are installed', () => {
    const group = createSplitSyncGroup();
    const { host } = mount({
      value: '',
      onChange: () => {},
      placeholder: 'Title, then the body',
      firstLineTitle: true,
      sync: { group, pane: 'source' },
      onFollowLink: () => {},
    });
    expect(host.querySelector('.cm-placeholder')?.textContent).toBe('Title, then the body');
    // The split-sync controller attaches to the group on first use.
    expect(group._controller).toBeDefined();
  });

  it('a host that catches up with what the user typed dispatches nothing', () => {
    const onChange = vi.fn();
    const base = { value: 'ab', onChange };
    const { editor, view } = mount(base);
    view.dispatch({ changes: { from: 2, insert: 'c' }, selection: { anchor: 3 }, userEvent: 'input.type' });
    expect(onChange).toHaveBeenLastCalledWith('abc');
    const dispatch = vi.spyOn(view, 'dispatch');
    editor.update({ ...base, value: 'abc' });
    expect(dispatch).not.toHaveBeenCalled();
    expect(view.state.selection.main.head).toBe(3);
  });
});
