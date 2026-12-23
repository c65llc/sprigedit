# @sprigedit/markdown-editor-preact

The Markdown editor as a Preact 10 component, consumed as TypeScript source: a
thin wrapper over the framework-free `@sprigedit/markdown-editor`. It imports
nothing from `preact/compat`, so it does not change how the rest of your app
behaves.

## Installing

Follow [Installing](../markdown-editor/README.md#installing) in the core's
README (a git submodule, a pnpm workspace entry, Vite and the
`"types": ["vite/client"]` TypeScript setting), then depend on:

```json
{
  "dependencies": {
    "@sprigedit/editor": "workspace:*",
    "@sprigedit/markdown-editor": "workspace:*",
    "@sprigedit/markdown-editor-preact": "workspace:*",
    "preact": "^10.0.0"
  }
}
```

## Use

```tsx
/** @jsxImportSource preact */
import { render } from 'preact';
import { useState } from 'preact/hooks';
import '@sprigedit/markdown-editor/theme.css';
import { createRichMode, createToolbarCore, initEditorCore } from '@sprigedit/editor';
import type { EditorMode } from '@sprigedit/markdown-editor/mount';
import { MarkdownEditor } from '@sprigedit/markdown-editor-preact';
import { renderBlock } from './render'; // Markdown → sanitised HTML

// Stable objects, made once: a new `rich` re-reads the whole document.
const rich = createRichMode(renderBlock);
const toolbar = createToolbarCore();

function App() {
  const [value, setValue] = useState('# Hello\n');
  const [mode, setMode] = useState<EditorMode>('rich'); // 'rich' is Visual
  return (
    <main class="ed-doc">
      <button onClick={() => setMode(mode === 'rich' ? 'source' : 'rich')}>Switch mode</button>
      <MarkdownEditor value={value} onChange={setValue} mode={mode} rich={rich} toolbar={toolbar} />
    </main>
  );
}

await initEditorCore(); // load the wasm core before Visual mode needs it
render(<App />, document.getElementById('app')!);
```

Add `"jsx": "react-jsx"` to the TypeScript settings. The pragma on the first
line points JSX at Preact; set `"jsxImportSource": "preact"` in
`tsconfig.json` instead to do it for every file.
`apps/demo/src/preact.tsx` is this, running. The core's README covers the
renderer, the [wasm core](../markdown-editor/README.md#loading-the-wasm-core),
the `ed-doc` class, the theme's custom properties and the
[Content-Security-Policy](../markdown-editor/README.md#content-security-policy).

## Props

Without a `mode` the editor opens in Source; pass `'rich'` for Visual.

Every [editor option](../markdown-editor/README.md#options) is a prop, plus:

| Prop        | What                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------- |
| `className` | Added to the host `div`, beside `au-md-editor`.                                               |
| `handleRef` | A ref object or callback that receives the [handle](../markdown-editor/README.md#the-handle). |

It is `handleRef`, not `ref`: without `preact/compat`, Preact keeps `ref` for
the component instance. The handle is one object for the component's life.

Only the editor is ported to Preact. The React package's outline rail, mode
switcher and inspector are React only.
