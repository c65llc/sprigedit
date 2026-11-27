import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRef, h, render } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { act as preactAct } from 'preact/test-utils';
import { EditorView } from '@codemirror/view';
import { MarkdownEditor, type MarkdownEditorHandle } from './index';

// Reach the live EditorView to simulate user edits deterministically
// (CodeMirror's contenteditable typing is unreliable in jsdom).
const viewOf = (root: HTMLElement): EditorView => {
  const dom = root.querySelector('.cm-editor');
  const view = dom === null ? null : EditorView.findFromDOM(dom as HTMLElement);
  if (view === null) throw new Error('no EditorView mounted');
  return view;
};

const type = (view: EditorView, at: number, text: string): void => {
  view.dispatch({
    changes: { from: at, insert: text },
    selection: { anchor: at + text.length },
    userEvent: 'input.type',
  });
};

// `act` flushes a synchronous callback's renders and effects before it
// returns; the thenable it also returns is only for async callbacks.
const act = (callback: () => void): void => {
  void preactAct(callback);
};

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  act(() => render(null, root));
  root.remove();
});

describe('MarkdownEditor (Preact)', () => {
  it('renders the initial value', () => {
    act(() => render(h(MarkdownEditor, { value: 'hello world', onChange: () => {} }), root));
    expect(root.querySelector('.cm-content')!.textContent).toContain('hello world');
  });

  it('puts au-md-editor and the caller class on its host element', () => {
    act(() => render(h(MarkdownEditor, { value: '', onChange: () => {}, className: 'composer' }), root));
    const host = root.firstElementChild!;
    expect(host.classList.contains('au-md-editor')).toBe(true);
    expect(host.classList.contains('composer')).toBe(true);
    expect(host.querySelector('.cm-editor')).not.toBeNull();
  });

  it('puts only au-md-editor on the host when the caller gives no class', () => {
    act(() => render(h(MarkdownEditor, { value: '', onChange: () => {} }), root));
    expect(root.firstElementChild!.className).toBe('au-md-editor');
  });

  it('a user edit reaches onChange', () => {
    const onChange = vi.fn();
    act(() => render(h(MarkdownEditor, { value: 'a', onChange }), root));
    act(() => type(viewOf(root), 1, 'b'));
    expect(onChange).toHaveBeenLastCalledWith('ab');
  });

  it('a host value change updates the document without calling back', () => {
    const onChange = vi.fn();
    act(() => render(h(MarkdownEditor, { value: 'first', onChange }), root));
    const view = viewOf(root);
    act(() => render(h(MarkdownEditor, { value: 'second', onChange }), root));
    expect(viewOf(root)).toBe(view);
    expect(view.state.doc.toString()).toBe('second');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('typing three characters while the host echoes each value leaves the caret after the third', () => {
    // The host echoes every value and delivers the next keystroke from its own
    // layout effect: after the wrapper's commit, before any passive effect.
    // A wrapper that hands the editor its props later than that rolls the
    // newer keystroke back to the older echoed value (#2940).
    function Host() {
      const [value, setValue] = useState('');
      const box = useRef<HTMLDivElement>(null);
      useLayoutEffect(() => {
        if (box.current === null) return;
        if (value === 'a') type(viewOf(box.current), 1, 'b');
        if (value === 'ab') type(viewOf(box.current), 2, 'c');
      }, [value]);
      return h('div', { ref: box }, h(MarkdownEditor, { value, onChange: setValue }));
    }
    act(() => render(h(Host, {}), root));
    const view = viewOf(root);
    act(() => type(view, 0, 'a'));
    expect(view.state.doc.toString()).toBe('abc');
    expect(view.state.selection.main.head).toBe(3);
  });

  it('unmount destroys the view', () => {
    act(() => render(h(MarkdownEditor, { value: 'gone soon', onChange: () => {} }), root));
    const view = viewOf(root);
    const destroy = vi.spyOn(view, 'destroy');
    act(() => render(null, root));
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.cm-editor')).toBeNull();
  });

  it('handleRef receives a stable handle that forwards to the live editor', () => {
    const ref = createRef<MarkdownEditorHandle>();
    act(() => render(h(MarkdownEditor, { handleRef: ref, value: 'one', onChange: () => {} }), root));
    const handle = ref.current!;
    expect(handle).not.toBeNull();
    // A handle, not the controller: hosts cannot reach update/destroy.
    expect('update' in handle).toBe(false);
    expect('destroy' in handle).toBe(false);
    act(() => render(h(MarkdownEditor, { handleRef: ref, value: 'two', onChange: () => {} }), root));
    expect(ref.current).toBe(handle);
    act(() => handle.spliceRange(0, 3, 'TWO'));
    expect(viewOf(root).state.doc.toString()).toBe('TWO');
    act(() => handle.scrollToOffset(1));
    expect(viewOf(root).state.selection.main.head).toBe(1);
  });

  it('the handle stays the same object when handleRef changes identity', () => {
    const seen: (MarkdownEditorHandle | null)[] = [];
    const first = (handle: MarkdownEditorHandle | null): void => void seen.push(handle);
    const second = (handle: MarkdownEditorHandle | null): void => void seen.push(handle);
    act(() => render(h(MarkdownEditor, { handleRef: first, value: 'x', onChange: () => {} }), root));
    act(() => render(h(MarkdownEditor, { handleRef: second, value: 'x', onChange: () => {} }), root));
    const handles = seen.filter((handle) => handle !== null);
    expect(handles.length).toBeGreaterThanOrEqual(2);
    expect(new Set(handles).size).toBe(1);
  });

  it('an inline state-setting handleRef settles', () => {
    let renders = 0;
    let latest: MarkdownEditorHandle | null = null;
    function Host() {
      renders += 1;
      const [handle, setHandle] = useState<MarkdownEditorHandle | null>(null);
      latest = handle;
      return h(MarkdownEditor, { handleRef: (next) => setHandle(next), value: 'x', onChange: () => {} });
    }
    act(() => render(h(Host, {}), root));
    act(() => {});
    expect(latest).not.toBeNull();
    expect(renders).toBeLessThan(5);
  });

  it('every handle method is a no-op after unmount', () => {
    let held: MarkdownEditorHandle | null = null;
    const ref = (handle: MarkdownEditorHandle | null): void => {
      if (handle !== null) held = handle;
    };
    act(() => render(h(MarkdownEditor, { handleRef: ref, value: 'x', onChange: () => {} }), root));
    act(() => render(null, root));
    const handle = held!;
    for (const [name, method] of Object.entries(handle)) {
      expect(() => (method as (...args: unknown[]) => unknown)('bold'), name).not.toThrow();
    }
    expect(handle.selectedText()).toBe('');
  });
});
