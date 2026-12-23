/** @jsxImportSource preact */
// The editor in Preact. No preact/compat: the component is plain Preact.
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { MarkdownEditor } from '@sprigedit/markdown-editor-preact';
import type { EditorMode } from '@sprigedit/markdown-editor/mount';
import { MODES, SAMPLE, describeLength, initEditorCore, rich, toolbar } from './shared';

function App() {
  const [value, setValue] = useState(SAMPLE);
  const [mode, setMode] = useState<EditorMode>('rich');
  return (
    <>
      <div class="demo-controls">
        <div role="group" aria-label="Mode" class="demo-modes">
          {MODES.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}>
              {label}
            </button>
          ))}
        </div>
        <span data-testid="length">{describeLength(value)}</span>
      </div>
      <main class="ed-doc">
        <MarkdownEditor
          value={value}
          onChange={setValue}
          mode={mode}
          rich={rich}
          toolbar={toolbar}
          aria-label="Document"
        />
      </main>
    </>
  );
}

// Visual mode reads the document through the wasm core, so load it first.
await initEditorCore();
render(<App />, document.getElementById('app')!);
