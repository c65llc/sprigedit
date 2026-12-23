// The editor in React.
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MarkdownEditor, type EditorMode } from '@sprigedit/markdown-editor-react';
import { MODES, SAMPLE, describeLength, initEditorCore, rich, toolbar } from './shared';

function App(): React.JSX.Element {
  const [value, setValue] = useState(SAMPLE);
  const [mode, setMode] = useState<EditorMode>('rich');
  return (
    <>
      <div className="demo-controls">
        <div role="group" aria-label="Mode" className="demo-modes">
          {MODES.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}>
              {label}
            </button>
          ))}
        </div>
        <span data-testid="length">{describeLength(value)}</span>
      </div>
      <main className="ed-doc">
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
createRoot(document.getElementById('app')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
