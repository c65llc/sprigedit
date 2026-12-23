# @sprigedit/markdown-editor-vue

The Markdown editor as a Vue 3 component with `v-model`, consumed as
TypeScript source: a thin wrapper over the framework-free
`@sprigedit/markdown-editor`.

## Installing

Follow [Installing](../markdown-editor/README.md#installing) in the core's
README (a git submodule, a pnpm workspace entry, Vite and the
`"types": ["vite/client"]` TypeScript setting), then depend on:

```json
{
  "dependencies": {
    "@sprigedit/editor": "workspace:*",
    "@sprigedit/markdown-editor": "workspace:*",
    "@sprigedit/markdown-editor-vue": "workspace:*",
    "vue": "^3.5.0"
  }
}
```

## Use

```ts
import { computed, createApp, defineComponent, h, ref } from 'vue';
import '@sprigedit/markdown-editor/theme.css';
import { createRichMode, createToolbarCore, initEditorCore } from '@sprigedit/editor';
import type { EditorMode } from '@sprigedit/markdown-editor/mount';
import { MarkdownEditor, type MarkdownEditorVueOptions } from '@sprigedit/markdown-editor-vue';
import { renderBlock } from './render'; // Markdown → sanitised HTML

// Stable objects, made once: a new `rich` re-reads the whole document.
const rich = createRichMode(renderBlock);
const toolbar = createToolbarCore();

const App = defineComponent({
  setup() {
    const value = ref('# Hello\n');
    const mode = ref<EditorMode>('rich'); // 'rich' is Visual
    const options = computed((): MarkdownEditorVueOptions => ({ mode: mode.value, rich, toolbar }));
    return () =>
      h('main', { class: 'ed-doc' }, [
        h('button', { onClick: () => (mode.value = mode.value === 'rich' ? 'source' : 'rich') }, 'Switch mode'),
        h(MarkdownEditor, {
          modelValue: value.value,
          'onUpdate:modelValue': (next: string) => (value.value = next),
          options: options.value,
        }),
      ]);
  },
});

await initEditorCore(); // load the wasm core before Visual mode needs it
createApp(App).mount('#app');
```

In a single-file component (with `@vitejs/plugin-vue`) the template is:

```vue
<MarkdownEditor v-model="value" :options="options" />
```

`apps/demo/src/vue.ts` is the example above, running. The core's README covers
the renderer, the [wasm core](../markdown-editor/README.md#loading-the-wasm-core),
the `ed-doc` class, the theme's custom properties and the
[Content-Security-Policy](../markdown-editor/README.md#content-security-policy).

## Props and events

Without a `mode` the editor opens in Source; pass `'rich'` for Visual.

| Prop / event        | What                                                                              |
| ------------------- | --------------------------------------------------------------------------------- |
| `modelValue`        | The document (`v-model`).                                                         |
| `update:modelValue` | Emitted with the new document on every edit.                                      |
| `options`           | Every other [editor option](../markdown-editor/README.md#options), as one object. |
| `class`, attributes | Fall through to the host `div`, beside `au-md-editor`.                            |

A template ref on the component is the
[handle](../markdown-editor/README.md#the-handle).

What reaches the editor: a new `modelValue`, a new `options` object, and a new
value for a top-level key of a reactive `options` object changed in place
(`options.mode = 'source'`). A change deeper than that (`options.rich.x = …`)
is not seen; replace the object. Each top-level option reaches the editor with
Vue's proxy removed, so objects with private fields pass through intact; an
object nested inside one of them is not unwrapped, so pass plain values there.

Only the editor is ported to Vue. The React package's outline rail, mode
switcher and inspector are React only.
