// The framework-free core under <MarkdownEditor>.
// These assert `mountMarkdownEditor` directly, with no React anywhere: the same
// contract the component tests hold through `render()`, so the React, Preact and
// Vue wrappers can all stand on it.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EditorView } from '@codemirror/view';
import { Transaction } from '@codemirror/state';
import { externalSync } from './editor-extensions';
import { mountMarkdownEditor, type MarkdownEditorController, type MarkdownEditorOptions } from './mount';
import type { VisualModeOptions } from './visual-mode';

const hosts: HTMLElement[] = [];
const controllers: MarkdownEditorController[] = [];

const mount = (
  options: MarkdownEditorOptions,
): { host: HTMLElement; editor: MarkdownEditorController; view: EditorView } => {
  const host = document.createElement('div');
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

const type = (view: EditorView, at: number, text: string): void =>
  view.dispatch({
    changes: { from: at, insert: text },
    selection: { anchor: at + text.length },
    userEvent: 'input.type',
  });

describe('mountMarkdownEditor — value', () => {
  it('reconciles an external value as the minimal splice, tagged externalSync, out of history, never echoed', () => {
    const onChange = vi.fn();
    const base = { value: 'hello world', onChange };
    const { editor, view } = mount(base);
    view.dispatch({ selection: { anchor: 11 } });
    const dispatch = vi.spyOn(view, 'dispatch');
    editor.update({ ...base, value: 'hello brave world' });
    expect(view.state.doc.toString()).toBe('hello brave world');
    expect(dispatch).toHaveBeenCalledTimes(1);
    const spec = dispatch.mock.calls[0]![0] as { changes: unknown; annotations: unknown[] };
    // The 6-character insertion, not a whole-document replace.
    expect(spec.changes).toEqual({ from: 6, to: 6, insert: 'brave ' });
    expect(spec.annotations).toEqual([externalSync.of(true), Transaction.addToHistory.of(false)]);
    // The caret mapped through the change rather than resetting.
    expect(view.state.selection.main.head).toBe(17);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('an update with an unchanged value dispatches nothing', () => {
    const base = { value: 'same', onChange: () => {} };
    const { editor, view } = mount(base);
    const dispatch = vi.spyOn(view, 'dispatch');
    editor.update({ ...base });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('does not reconcile a stale unchanged value over what the user typed', () => {
    const base = { value: 'ab', onChange: () => {} };
    const { editor, view } = mount(base);
    type(view, 2, 'c');
    editor.update({ ...base }); // the host has not caught up yet: still 'ab'
    expect(view.state.doc.toString()).toBe('abc');
  });

  it('undo() after an external value change does not revert it', () => {
    const base = { value: 'one', onChange: () => {} };
    const { editor, view } = mount(base);
    type(view, 3, ' two');
    editor.update({ ...base, value: 'one two three' });
    editor.undo();
    // The user's own edit is undone; the external one is not in this history.
    expect(view.state.doc.toString()).toBe('one three');
  });
});

describe('mountMarkdownEditor — live reconfiguration', () => {
  const fakeVisual = {} as VisualModeOptions;
  const changes: [string, Partial<MarkdownEditorOptions>][] = [
    ['mode', { mode: 'source', sourceHighlighting: 'quiet' }],
    ['visual', { visual: fakeVisual }],
    ['rich', { rich: {} as never }],
    ['sourceHighlighting', { sourceHighlighting: 'quiet' }],
    ['lineNumbers', { lineNumbers: false }],
    ['firstLineTitle', { firstLineTitle: true }],
    ['aria-label', { 'aria-label': 'Body' }],
    ['placeholder', { placeholder: 'Write…' }],
    ['submitOnEnter', { submitOnEnter: true }],
  ];

  it.each(changes)('%s reconfigures the live view once when it changes, and never when it does not', (_, patch) => {
    const base: MarkdownEditorOptions = { value: 'body', onChange: () => {} };
    const { editor, view } = mount(base);
    const dispatch = vi.spyOn(view, 'dispatch');
    const next = { ...base, ...patch };
    editor.update(next);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const spec = dispatch.mock.calls[0]![0] as { changes?: unknown; effects?: unknown };
    expect(spec.changes).toBeUndefined();
    expect(spec.effects).toBeDefined();
    editor.update({ ...next });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('defaults are what an absent option compares as (no spurious reconfigure)', () => {
    const base: MarkdownEditorOptions = { value: 'body', onChange: () => {} };
    const { editor, view } = mount(base);
    const dispatch = vi.spyOn(view, 'dispatch');
    editor.update({ ...base, mode: 'source', sourceHighlighting: 'full', lineNumbers: true, firstLineTitle: false });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('the reconfigurations land on the DOM', () => {
    const base: MarkdownEditorOptions = { value: '', onChange: () => {}, 'aria-label': 'New entry' };
    const { editor, host } = mount(base);
    editor.update({ ...base, 'aria-label': 'Edit entry', placeholder: 'Write…', submitOnEnter: true });
    const content = host.querySelector('.cm-content')!;
    expect(content.getAttribute('aria-label')).toBe('Edit entry');
    expect(content.getAttribute('aria-multiline')).toBe('false');
    expect(host.querySelector('.cm-placeholder')?.textContent).toBe('Write…');
  });
});

describe('mountMarkdownEditor — callbacks', () => {
  it('always calls the latest onChange and onSubmit', () => {
    const first = { change: vi.fn(), submit: vi.fn() };
    const second = { change: vi.fn(), submit: vi.fn() };
    const base = { value: 'note', onChange: first.change, onSubmit: first.submit };
    const { editor, view } = mount(base);
    editor.update({ ...base, onChange: second.change, onSubmit: second.submit });
    type(view, 4, '!');
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    expect(second.change).toHaveBeenCalledWith('note!');
    expect(second.submit).toHaveBeenCalledTimes(1);
    expect(first.change).not.toHaveBeenCalled();
    expect(first.submit).not.toHaveBeenCalled();
  });

  it('calls the latest onSelectionChange when one was present at mount', () => {
    const first = vi.fn();
    const second = vi.fn();
    const base = { value: 'alpha beta', onChange: () => {}, onSelectionChange: first };
    const { editor, view } = mount(base);
    editor.update({ ...base, onSelectionChange: second });
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    expect(second).toHaveBeenCalledWith('alpha');
    expect(first).not.toHaveBeenCalled();
  });

  it('onSelectionChange / onFindQuery / onReadingPosition / onFollowLink absent at mount stay absent', () => {
    const base: MarkdownEditorOptions = { value: 'alpha beta', onChange: () => {} };
    const { editor, view } = mount(base);
    const late = vi.fn();
    editor.update({
      ...base,
      onSelectionChange: late,
      onFindQuery: late,
      onReadingPosition: late,
      onFollowLink: late,
    });
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    editor.find();
    const field = view.dom.querySelector<HTMLInputElement>('input[name="search"]')!;
    field.value = 'beta';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    expect(late).not.toHaveBeenCalled();
  });

  it('calls the latest onFindQuery when one was present at mount', () => {
    const first = vi.fn();
    const second = vi.fn();
    const base = { value: 'alpha beta', onChange: () => {}, onFindQuery: first };
    const { editor, view } = mount(base);
    editor.update({ ...base, onFindQuery: second });
    editor.find();
    const field = view.dom.querySelector<HTMLInputElement>('input[name="search"]')!;
    field.value = 'beta';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    expect(second).toHaveBeenCalledWith('beta');
    expect(first).not.toHaveBeenCalled();
  });

  it('onOpenFrontmatter is NOT fixed at mount: added later, it is called', () => {
    const base: MarkdownEditorOptions = { value: 'body', onChange: () => {} };
    const { editor, view } = mount(base);
    const late = vi.fn();
    editor.update({ ...base, onOpenFrontmatter: late });
    view.contentDOM.dispatchEvent(new CustomEvent('au-open-frontmatter', { bubbles: true }));
    expect(late).toHaveBeenCalledTimes(1);
  });
});

describe('mountMarkdownEditor — owned DOM and destroy', () => {
  it('owns the hidden image input, ahead of the editor, and the frontmatter listener', () => {
    const onOpenFrontmatter = vi.fn();
    const { host, view } = mount({ value: 'body', onChange: () => {}, onOpenFrontmatter });
    const input = host.firstElementChild as HTMLInputElement;
    expect(input.tagName).toBe('INPUT');
    expect(input.type).toBe('file');
    expect(input.accept).toBe('image/*');
    expect(input.multiple).toBe(true);
    expect(input.hidden).toBe(true);
    expect(input.tabIndex).toBe(-1);
    expect(host.children[1]).toBe(view.dom);
    view.contentDOM.dispatchEvent(new CustomEvent('au-open-frontmatter', { bubbles: true }));
    expect(onOpenFrontmatter).toHaveBeenCalledTimes(1);
  });

  it('destroy() removes the input, the editor and the listener', () => {
    const onOpenFrontmatter = vi.fn();
    const { host, editor, view } = mount({ value: 'body', onChange: () => {}, onOpenFrontmatter });
    const dom = view.dom;
    editor.destroy();
    expect(host.childElementCount).toBe(0);
    dom.dispatchEvent(new CustomEvent('au-open-frontmatter', { bubbles: true }));
    expect(onOpenFrontmatter).not.toHaveBeenCalled();
  });

  it('every handle method is a no-op after destroy()', () => {
    const base: MarkdownEditorOptions = {
      value: 'body',
      onChange: () => {},
      imageInsert: { getStrategy: () => 'link' },
      blockInsert: { items: [] },
      format: { formatDocument: (s: string) => ({ formatted: s, offsetMap: [] }) as never },
      toolbar: {} as never,
    };
    const { host, editor } = mount(base);
    editor.destroy();
    expect(() => {
      editor.focus();
      editor.insertTable();
      editor.settle();
      editor.insertBlock('x');
      editor.format('bold');
      editor.format('table');
      editor.formatDocument();
      editor.scrollToOffset(1);
      editor.spliceRange(0, 1, 'x');
      editor.find();
      editor.findWithReplace();
      editor.findNext();
      editor.findPrevious();
      editor.undo();
      editor.redo();
      editor.replaceSelection('x');
      editor.deleteSelection();
      editor.closeFind();
      editor.insertBlockMenu();
      editor.insertImage();
      editor.update({ ...base, value: 'changed', mode: 'source', placeholder: 'p' });
      editor.destroy();
    }).not.toThrow();
    expect(editor.selectedText()).toBe('');
    expect(host.childElementCount).toBe(0);
  });

  it('destroy() then focus() does not throw and leaves the host empty', () => {
    const { host, editor } = mount({ value: 'body', onChange: () => {} });
    editor.destroy();
    expect(() => editor.focus()).not.toThrow();
    expect(host.childElementCount).toBe(0);
  });

  it('autoFocus focuses the editable region on mount', () => {
    const { view } = mount({ value: 'body', onChange: () => {}, autoFocus: true });
    expect(document.activeElement).toBe(view.contentDOM);
  });
});

describe('mountMarkdownEditor — the live handle', () => {
  it('calls the latest onReadingPosition when one was present at mount', () => {
    const first = vi.fn();
    const second = vi.fn();
    const base = { value: 'body', onChange: () => {}, onReadingPosition: first };
    const { editor, view } = mount(base);
    editor.update({ ...base, onReadingPosition: second });
    type(view, 4, '!');
    expect(second).toHaveBeenCalled();
    expect(first).not.toHaveBeenCalled();
  });

  it('insertBlock() replaces an empty line in place and separates a non-empty one', () => {
    const { editor, view } = mount({ value: 'para', onChange: () => {} });
    view.dispatch({ selection: { anchor: 4 } });
    editor.insertBlock('```pp\n```');
    expect(view.state.doc.toString()).toBe('para\n\n```pp\n```');
    view.dispatch({
      changes: { from: view.state.doc.length, insert: '\n' },
      selection: { anchor: view.state.doc.length + 1 },
    });
    editor.insertBlock('X');
    expect(view.state.doc.toString()).toBe('para\n\n```pp\n```\nX');
  });

  it('selection commands: selectedText, replaceSelection, deleteSelection, scrollToOffset', () => {
    const changes: string[] = [];
    const { editor, view } = mount({ value: 'alpha beta', onChange: (v) => changes.push(v) });
    expect(editor.selectedText()).toBe('');
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    expect(editor.selectedText()).toBe('alpha');
    editor.replaceSelection('ALPHA');
    expect(view.state.doc.toString()).toBe('ALPHA beta');
    editor.deleteSelection(); // collapsed: nothing
    expect(changes).toEqual(['ALPHA beta']);
    view.dispatch({ selection: { anchor: 5, head: 10 } });
    editor.deleteSelection();
    expect(view.state.doc.toString()).toBe('ALPHA');
    editor.scrollToOffset(99);
    expect(view.state.selection.main.head).toBe(5);
    editor.spliceRange(-3, 2, 'al');
    expect(view.state.doc.toString()).toBe('alPHA');
  });

  it('undo() then redo() round-trips a user edit', () => {
    const { editor, view } = mount({ value: 'one', onChange: () => {} });
    type(view, 3, ' two');
    editor.undo();
    expect(view.state.doc.toString()).toBe('one');
    editor.redo();
    expect(view.state.doc.toString()).toBe('one two');
  });

  it('insertImage() shapes the picker for camera and crop, and an empty pick inserts nothing', () => {
    const changes: string[] = [];
    const { host, editor } = mount({
      value: 'body',
      onChange: (v) => changes.push(v),
      imageInsert: { getStrategy: () => 'link' },
    });
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const click = vi.spyOn(input, 'click').mockImplementation(() => {});
    editor.insertImage('camera');
    expect(input.getAttribute('capture')).toBe('environment');
    expect(input.multiple).toBe(false);
    editor.insertImage('crop');
    expect(input.hasAttribute('capture')).toBe(false);
    expect(input.dataset['cropSquare']).toBe('true');
    expect(click).toHaveBeenCalledTimes(2);
    input.dispatchEvent(new Event('change'));
    expect(changes).toEqual([]);
  });
});
