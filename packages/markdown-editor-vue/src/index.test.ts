import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, reactive, ref, shallowRef, watch, type App } from 'vue';
import { EditorView } from '@codemirror/view';
import { MarkdownEditor, type MarkdownEditorHandle, type MarkdownEditorVueOptions } from './index';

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

let root: HTMLElement;
let app: App | null = null;

beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  app?.unmount();
  app = null;
  root.remove();
});

/**
 * Mount a host that binds `v-model` to `value` and passes `options`; both are
 * refs the test may change. `onUpdate` sees every emitted value.
 */
function mountHost(
  value: { value: string },
  options: { value: MarkdownEditorVueOptions } = shallowRef({}),
  extra: Record<string, unknown> = {},
  onUpdate: (next: string) => void = () => {},
): void {
  const Host = defineComponent({
    setup() {
      return () =>
        h(MarkdownEditor, {
          modelValue: value.value,
          'onUpdate:modelValue': (next: string) => {
            onUpdate(next);
            value.value = next;
          },
          options: options.value,
          ...extra,
        });
    },
  });
  app = createApp(Host);
  app.mount(root);
}

describe('MarkdownEditor (Vue)', () => {
  it('renders the initial value', () => {
    mountHost(ref('hello world'));
    expect(root.querySelector('.cm-content')!.textContent).toContain('hello world');
  });

  it('puts au-md-editor and the caller class on its host element', () => {
    mountHost(ref(''), undefined, { class: 'composer' });
    const host = root.firstElementChild!;
    expect(host.classList.contains('au-md-editor')).toBe(true);
    expect(host.classList.contains('composer')).toBe(true);
    expect(host.querySelector('.cm-editor')).not.toBeNull();
  });

  it('a user edit reaches update:modelValue', () => {
    const onUpdate = vi.fn();
    mountHost(ref('a'), undefined, {}, onUpdate);
    type(viewOf(root), 1, 'b');
    expect(onUpdate).toHaveBeenLastCalledWith('ab');
  });

  it('a host value change updates the document without calling back', async () => {
    const onUpdate = vi.fn();
    const value = ref('first');
    mountHost(value, undefined, {}, onUpdate);
    const view = viewOf(root);
    value.value = 'second';
    await nextTick();
    expect(viewOf(root)).toBe(view);
    expect(view.state.doc.toString()).toBe('second');
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('typing three characters while the host echoes each value leaves the caret after the third', async () => {
    // The host echoes every value and delivers the next keystroke from its own
    // post-flush watcher: after it re-renders with the echo, and (being the
    // parent) before any post-flush work of the editor's. A wrapper that hands
    // the editor its props later than that rolls the newer keystroke back to
    // the older echoed value (#2940).
    const value = ref('');
    const Host = defineComponent({
      setup() {
        watch(
          value,
          (now) => {
            if (now === 'a') type(viewOf(root), 1, 'b');
            if (now === 'ab') type(viewOf(root), 2, 'c');
          },
          { flush: 'post' },
        );
        return () =>
          h(MarkdownEditor, {
            modelValue: value.value,
            'onUpdate:modelValue': (next: string) => (value.value = next),
          });
      },
    });
    app = createApp(Host);
    app.mount(root);
    const view = viewOf(root);
    type(view, 0, 'a');
    await nextTick();
    await nextTick();
    await nextTick();
    expect(value.value).toBe('abc');
    expect(view.state.doc.toString()).toBe('abc');
    expect(view.state.selection.main.head).toBe(3);
  });

  it('a keystroke that lands before the echo of the previous one is flushed survives', async () => {
    const value = ref('');
    mountHost(value);
    const view = viewOf(root);
    type(view, 0, 'a');
    type(view, 1, 'b');
    await nextTick();
    expect(value.value).toBe('ab');
    expect(view.state.doc.toString()).toBe('ab');
    expect(view.state.selection.main.head).toBe(2);
  });

  it('passes options through, and later options reach the live editor', async () => {
    const options = shallowRef<MarkdownEditorVueOptions>({ 'aria-label': 'Body' });
    mountHost(ref(''), options);
    expect(root.querySelector('[aria-label="Body"]')).not.toBeNull();
    options.value = { 'aria-label': 'Notes' };
    await nextTick();
    expect(root.querySelector('[aria-label="Notes"]')).not.toBeNull();
    expect(root.querySelector('[aria-label="Body"]')).toBeNull();
  });

  it('an options object mutated in place reaches the live editor', () => {
    const options = reactive<{ -readonly [K in keyof MarkdownEditorVueOptions]: MarkdownEditorVueOptions[K] }>({
      'aria-label': 'Body',
      placeholder: 'Before',
    });
    mountHost(ref(''), { value: options });
    expect(root.querySelector('[aria-label="Body"]')).not.toBeNull();
    // Same object, new top-level values: the watcher tracks one level deep.
    options['aria-label'] = 'Notes';
    options.placeholder = 'After';
    expect(root.querySelector('[aria-label="Notes"]')).not.toBeNull();
    expect(root.querySelector('.cm-placeholder')?.textContent).toBe('After');
  });

  it('unwraps a ref held by a reactive options object before it reaches the core', () => {
    // A reactive object unwraps its refs on read; the raw target does not.
    // The core must see the string, not the RefImpl.
    const placeholder = ref('From a ref');
    const options = reactive({ placeholder });
    mountHost(ref(''), { value: options });
    expect(root.querySelector('.cm-placeholder')?.textContent).toBe('From a ref');
    placeholder.value = 'Changed';
    expect(root.querySelector('.cm-placeholder')?.textContent).toBe('Changed');
  });

  it('hands the core raw option values, not reactive proxies', () => {
    // A class with a #private field throws when its method runs with a Proxy
    // as `this`, which is what a reactive options object would hand the core.
    class Formatter {
      #suffix = '.';
      formatDocument(source: string) {
        return { newSource: source + this.#suffix, caretMap: (pos: number) => pos };
      }
    }
    const options = reactive({ format: new Formatter() });
    const editor = ref<MarkdownEditorHandle | null>(null);
    const value = ref('done');
    const Host = defineComponent({
      setup() {
        return () =>
          h(MarkdownEditor, {
            ref: editor,
            modelValue: value.value,
            'onUpdate:modelValue': (next: string) => (value.value = next),
            options,
          });
      },
    });
    app = createApp(Host);
    app.mount(root);
    expect(() => editor.value!.formatDocument()).not.toThrow();
    expect(viewOf(root).state.doc.toString()).toBe('done.');
  });

  it('unmount destroys the view', () => {
    mountHost(ref('gone soon'));
    const view = viewOf(root);
    const destroy = vi.spyOn(view, 'destroy');
    app!.unmount();
    app = null;
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.cm-editor')).toBeNull();
  });

  it('exposes a stable handle that forwards to the live editor', async () => {
    const editor = ref<MarkdownEditorHandle | null>(null);
    const value = ref('one');
    const Host = defineComponent({
      setup() {
        return () =>
          h(MarkdownEditor, {
            ref: editor,
            modelValue: value.value,
            'onUpdate:modelValue': (next: string) => (value.value = next),
          });
      },
    });
    app = createApp(Host);
    app.mount(root);
    const handle = editor.value!;
    // A handle, not the controller: hosts cannot reach update/destroy.
    expect('update' in handle).toBe(false);
    expect('destroy' in handle).toBe(false);
    value.value = 'two';
    await nextTick();
    expect(editor.value).toBe(handle);
    handle.spliceRange(0, 3, 'TWO');
    expect(viewOf(root).state.doc.toString()).toBe('TWO');
    expect(value.value).toBe('TWO');
    handle.scrollToOffset(1);
    expect(viewOf(root).state.selection.main.head).toBe(1);
  });

  it('every handle method is a no-op after unmount', () => {
    const editor = ref<MarkdownEditorHandle | null>(null);
    let held: MarkdownEditorHandle | null = null;
    const Host = defineComponent({
      setup() {
        return () => h(MarkdownEditor, { ref: editor, modelValue: 'x' });
      },
    });
    app = createApp(Host);
    app.mount(root);
    held = editor.value;
    app.unmount();
    app = null;
    const handle = held!;
    const methods = Object.entries(handle).filter(([, method]) => typeof method === 'function');
    expect(methods.length).toBeGreaterThan(0);
    for (const [name, method] of methods) {
      expect(() => (method as (...args: unknown[]) => unknown)('bold'), name).not.toThrow();
    }
    expect(handle.selectedText()).toBe('');
  });
});
