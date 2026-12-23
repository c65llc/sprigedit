// The Vue 3 component for the Markdown editor: a thin wrapper over the
// framework-free `mountMarkdownEditor`, with `v-model` for the document. It
// renders the host `div`, mounts the editor into it, hands it the full current
// options whenever a prop changes, and destroys it on unmount — the same
// contract as the React component in `@sprigedit/markdown-editor-react`.
import { defineComponent, h, onBeforeUnmount, onMounted, shallowRef, toRaw, watch, type PropType } from 'vue';
import {
  mountMarkdownEditor,
  type MarkdownEditorController,
  type MarkdownEditorHandle,
  type MarkdownEditorOptions,
} from '@sprigedit/markdown-editor/mount';

export type { MarkdownEditorHandle, MarkdownEditorOptions } from '@sprigedit/markdown-editor/mount';

/** Every editor option except the document, which travels as `v-model`. */
export type MarkdownEditorVueOptions = Omit<MarkdownEditorOptions, 'value' | 'onChange'>;

/**
 * The Markdown editor as a Vue component. Bind the document with `v-model`
 * (`modelValue` + `update:modelValue`) and pass every other option in
 * `options`. A template ref receives a `MarkdownEditorHandle` that forwards to
 * the live editor: its methods are no-ops before mount and after unmount.
 * Fallthrough attributes (`class` among them) land on the host `div`.
 *
 * What reaches the editor: a new `modelValue`, a new `options` object, and a
 * new value for any top-level key of a reactive `options` object mutated in
 * place (`opts.mode = 'source'`). NOT tracked: mutations deeper than that
 * (`opts.visual.foo = …`) — replace the nested object instead. Several options
 * are create-time only whichever way they change (see `MarkdownEditorOptions`).
 * Each top-level option reaches the editor as a raw value (refs unwrapped,
 * `toRaw` applied), so a class instance with `#private` fields or a wasm object
 * passes through intact at that level. Only that level: a proxy nested inside
 * a plain option object (`{ visual: { model: reactive(…) } }`) still reaches the
 * editor as a proxy — pass raw values there.
 */
export const MarkdownEditor = defineComponent({
  name: 'MarkdownEditor',
  props: {
    modelValue: { type: String, required: true },
    options: { type: Object as PropType<MarkdownEditorVueOptions>, default: () => ({}) },
  },
  emits: {
    'update:modelValue': (value: string) => typeof value === 'string',
  },
  setup(props, { emit, expose }) {
    const host = shallowRef<HTMLDivElement | null>(null);
    let editor: MarkdownEditorController | null = null;

    const onChange = (value: string): void => emit('update:modelValue', value);
    // Read at call time, so mount sees the props as they are when it runs.
    // Each top-level value is read THROUGH the options object, so a reactive
    // one unwraps the refs it holds (the raw target would hand over the
    // RefImpl), and then unwrapped with `toRaw`, because a nested object read
    // off a reactive one comes back as a proxy.
    const current = (): MarkdownEditorOptions => {
      const options = props.options as Record<string, unknown>;
      const raw: Record<string, unknown> = {};
      for (const key of Object.keys(options)) raw[key] = toRaw(options[key]);
      return { ...(raw as MarkdownEditorVueOptions), value: props.modelValue, onChange };
    };

    // The handle, never the controller: a host must not reach update/destroy.
    const handle: MarkdownEditorHandle = {
      focus: () => editor?.focus(),
      insertTable: () => editor?.insertTable(),
      settle: () => editor?.settle(),
      insertBlock: (source) => editor?.insertBlock(source),
      format: (command) => editor?.format(command),
      formatDocument: () => editor?.formatDocument(),
      scrollToOffset: (offset) => editor?.scrollToOffset(offset),
      spliceRange: (start, end, text) => editor?.spliceRange(start, end, text),
      find: () => editor?.find(),
      findWithReplace: () => editor?.findWithReplace(),
      findNext: () => editor?.findNext(),
      findPrevious: () => editor?.findPrevious(),
      undo: () => editor?.undo(),
      redo: () => editor?.redo(),
      selectedText: () => editor?.selectedText() ?? '',
      replaceSelection: (text) => editor?.replaceSelection(text),
      deleteSelection: () => editor?.deleteSelection(),
      closeFind: () => editor?.closeFind(),
      insertBlockMenu: () => editor?.insertBlockMenu(),
      insertImage: (source) => editor?.insertImage(source),
    };
    expose(handle);

    // The host `div` is rendered by the time this runs.
    onMounted(() => {
      editor = mountMarkdownEditor(host.value!, current());
    });

    // Synchronous, so the editor hears a new value the moment the prop changes,
    // before the browser can deliver another input: a deferred update could
    // overwrite a newer keystroke with an older echoed value (#2940). `update`
    // itself dispatches only what changed.
    const push = (): void => editor?.update(current());
    watch(() => props.modelValue, push, { flush: 'sync' });
    // One level deep: a new options object, or a new top-level value on a
    // reactive one mutated in place. (Its own watcher: with an array source the
    // array itself would use up the one level.)
    watch(() => props.options, push, { flush: 'sync', deep: 1 });

    onBeforeUnmount(() => {
      editor?.destroy();
      editor = null;
    });

    return () => h('div', { ref: host, class: 'au-md-editor' });
  },
});
