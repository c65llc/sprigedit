# @sprigedit/markdown-editor-react

React components for the Markdown editor, consumed as TypeScript source. It
re-exports the framework-free core, `@sprigedit/markdown-editor`, so a React host
needs only this package for the editor's code. React 19.

| Subpath          | What                                                                    |
| ---------------- | ----------------------------------------------------------------------- |
| `.`              | The components (`MarkdownEditor`, `Markdown`, `ModeSwitcher`, …) + core |
| `./eager`        | `MarkdownEditor` without the code split, for tests that read its DOM    |
| `./icon`         | `editorGlyphs`, the line glyphs the components draw, and `EditorIcon`   |
| `./rail-metrics` | `WIDE_RAIL_MIN_WIDTH`, the outline rail's viewport floor                |

A host that aliases these subpaths by hand must add a new one to its aliases
when one is added here.

## Installing

Follow [Installing](../markdown-editor/README.md#installing) in the core's
README (a git submodule, a pnpm workspace entry, Vite and the
`"types": ["vite/client"]` TypeScript setting), then depend on:

```json
{
  "dependencies": {
    "@sprigedit/editor": "workspace:*",
    "@sprigedit/markdown-editor": "workspace:*",
    "@sprigedit/markdown-editor-react": "workspace:*",
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  }
}
```

`@sprigedit/markdown-editor` is listed for its `theme.css`; the components come
from this package. Add `"jsx": "react-jsx"` to the TypeScript settings.

## Use

```tsx
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@sprigedit/markdown-editor/theme.css';
import { createRichMode, createToolbarCore, initEditorCore } from '@sprigedit/editor';
import { MarkdownEditor, type EditorMode } from '@sprigedit/markdown-editor-react';
import { renderBlock } from './render'; // Markdown → sanitised HTML

// Stable objects, made once: a new `rich` re-reads the whole document.
const rich = createRichMode(renderBlock);
const toolbar = createToolbarCore();

function App() {
  const [value, setValue] = useState('# Hello\n');
  const [mode, setMode] = useState<EditorMode>('rich'); // 'rich' is Visual
  return (
    <main className="ed-doc">
      <button onClick={() => setMode(mode === 'rich' ? 'source' : 'rich')}>Switch mode</button>
      <MarkdownEditor value={value} onChange={setValue} mode={mode} rich={rich} toolbar={toolbar} />
    </main>
  );
}

await initEditorCore(); // load the wasm core before Visual mode needs it
createRoot(document.getElementById('app')!).render(<App />);
```

`apps/demo/src/main.tsx` is this, running. The core's README covers the
renderer, the [wasm core](../markdown-editor/README.md#loading-the-wasm-core),
the `ed-doc` class, the theme's custom properties and the
[Content-Security-Policy](../markdown-editor/README.md#content-security-policy).

## Props

Without a `mode` the editor opens in Source; pass `'rich'` for Visual.

Every [editor option](../markdown-editor/README.md#options) is a prop, plus:

| Prop        | What                                                            |
| ----------- | --------------------------------------------------------------- |
| `className` | Added to the host `div`, beside `au-md-editor`.                 |
| `ref`       | Receives the [handle](../markdown-editor/README.md#the-handle). |

The handle is one object for the component's life, so an inline callback ref
that stores it in state settles after one render.

`<MarkdownEditor>` loads its CodeMirror stack on first render, so a page that
never shows an editor never downloads it. Until it arrives the component
renders its empty host `div`.

## The other components

React only: `Markdown` (a read-only rendered document), `ModeSwitcher` and
`ModeToggle` (the mode control), `OutlineRail` (the heading outline) and
`DocumentInspector` (front matter). They read the same theme.

### Even line endings

`<Markdown>` can choose where paragraphs break so that their lines end evenly,
with letter and word spacing changes too small to notice. It is off by default:

```tsx
import { createEvenLines } from '@sprigedit/editor';

const evenLines = createEvenLines(); // once, at module scope; 'meticulous' pulls harder

<Markdown body={body} render={render} evenLines={evenLines} />;
```

Paragraphs within a screen of the view are set at once. In a long document the
rest follow while the browser is idle, nearest first, and the text on screen
stays where it is.

The text itself does not change, so copying, find-in-page and offsets into the
rendered text work as before. Paragraphs and simple list items are set. One that
holds an image or a nested list, or is not left-aligned, left-to-right prose,
keeps the browser's own wrapping. The phrase rules (never end a line on "the")
are English. Other frameworks can call `attachEvenLines` from
`@sprigedit/markdown-editor` on any rendered, read-only element.

The line breaker is ported from [Good Rag](https://goodrag.design) (MIT, ©
Jean Chen); its licence is in `crates/amicus-editor/src/line_breaks.rs`.
