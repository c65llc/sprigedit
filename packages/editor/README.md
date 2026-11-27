# @amicus/editor

Host-side glue around the wasm editor core (`@amicus/editor-wasm`, ADR 0014).
Lets the document apps (wiki, drafts, sosta) wire `@amicus/ui`'s `visualMode`
by injecting **only their renderer** — the `segment` half and eager init are
shared here, so `@amicus/ui` stays free of a wasm dependency.

## API

- `initEditorCore()` — load the wasm core; call once in an app's boot (before
  render) so Visual mode's synchronous `segment()` is ready on toggle.
- `segmentForEditor(source)` — segment a document into block ranges in
  **CodeMirror (UTF-16)** positions (wraps the core's `segment` + `toCmBlocks`).
- `createVisualMode(renderBlock)` — build the `<MarkdownEditor visual={…}>`
  options; only `renderBlock` (app sigils + renderer + DOMPurify) differs per app.
  Wires `segment`, `renderBlock`, and `mapToSource` (below).
- `mapVisualToSource(blockSource, visualCharOffset)` — map a block's visual
  (rendered-text) character offset back to its source character offset via the
  core's offset map, so a click inside a Visual-mode block lands the caret on the
  exact source character even across collapsed delimiters (#451).
- `toCmBlocks(blocks, source)` — the pure character→UTF-16 offset adapter.
- `selectionContext(source, range)` — the floating toolbar's state for a
  selection (#467): active inline marks (bold/italic/strike/inline code/link)
  plus the block context (heading level, quote, fence, list kind) of the
  range's **start line** (the Trellis convention for multi-line selections).
  Offsets are **character** offsets; convert from CM UTF-16 at the boundary.
- `toggleBlock(source, range, kind)` — the exact mutation + new selection for
  a block-level command (`heading1`–`heading6`, `bulletList`, `orderedList`,
  `taskList`, `quote`, `codeFence`); apply both verbatim. Inside an existing
  code fence, heading/list/quote commands return the source unchanged.

## Usage

```ts
// boot — warm the core OFF the critical boot path (#735): the ~224 KB wasm
// fetch+instantiate is scheduled post-paint (requestIdleCallback) instead of
// awaited before leader/follower election + first paint. Do NOT await this.
import { warmEditorCore } from '@amicus/editor';
warmEditorCore();

// editor wiring
import { createVisualMode } from '@amicus/editor';
import { renderBlockHtml } from './markdown';
export const appVisual = createVisualMode(renderBlockHtml);

// mode-readiness — a Visual/Rich surface can mount before the warm-up resolves;
// `segment()` yields no blocks (the doc stays raw, editable source) until then.
// Re-segment the moment the core is ready so widgets appear without a keystroke:
import { onEditorCoreReady } from '@amicus/editor';
useEffect(() => onEditorCoreReady(() => editorRef.current?.settle()), []);
```

`initEditorCore()` (idempotent singleton) still exists for surfaces that legitimately
want to await readiness; `whenEditorCoreReady()` / `isEditorCoreReady()` expose the
same state as promise / boolean.
