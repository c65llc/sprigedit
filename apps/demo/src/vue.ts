// The editor in Vue 3, with render functions so the demo needs no SFC compiler.
// In a single-file component the same thing reads:
//
//   <MarkdownEditor v-model="value" :options="{ mode, rich, toolbar, 'aria-label': 'Document' }" />
import { computed, createApp, defineComponent, h, ref } from 'vue';
import { MarkdownEditor, type MarkdownEditorVueOptions } from '@sprigedit/markdown-editor-vue';
import type { EditorMode } from '@sprigedit/markdown-editor/mount';
import { MODES, SAMPLE, describeLength, initEditorCore, rich, toolbar } from './shared';

const App = defineComponent({
  setup() {
    const value = ref(SAMPLE);
    const mode = ref<EditorMode>('rich');
    // A new options object when the mode changes; `rich` and `toolbar` stay
    // the same objects, so the editor only switches mode.
    const options = computed((): MarkdownEditorVueOptions => ({
      mode: mode.value,
      rich,
      toolbar,
      'aria-label': 'Document',
    }));
    return () => [
      h('div', { class: 'demo-controls' }, [
        h(
          'div',
          { role: 'group', 'aria-label': 'Mode', class: 'demo-modes' },
          MODES.map(({ id, label }) =>
            h(
              'button',
              { key: id, type: 'button', 'aria-pressed': mode.value === id, onClick: () => (mode.value = id) },
              label,
            ),
          ),
        ),
        h('span', { 'data-testid': 'length' }, describeLength(value.value)),
      ]),
      h('main', { class: 'ed-doc' }, [
        h(MarkdownEditor, {
          modelValue: value.value,
          'onUpdate:modelValue': (next: string) => (value.value = next),
          options: options.value,
        }),
      ]),
    ];
  },
});

// Visual mode reads the document through the wasm core, so load it first.
await initEditorCore();
createApp(App).mount('#app');
