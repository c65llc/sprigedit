# @sprigedit/editor

Host-side glue around the wasm editor core (`@sprigedit/editor-wasm`, ADR 0014):
it loads the core and builds the editor's mode options, so a host supplies
**only its renderer**.

## API

- `initEditorCore()` — load the wasm core; call once in an app's boot (before
  render) so Visual mode's synchronous `segment()` is ready on toggle.
- `segmentForEditor(source)` — segment a document into block ranges in
  **CodeMirror (UTF-16)** positions (wraps the core's `segment` + `toCmBlocks`).
- `createRichMode(renderBlock)` — build the `<MarkdownEditor rich={…}>` options
  for Visual mode (mode id `rich`); only `renderBlock` (the host's renderer and
  sanitiser) differs per host.
- `createVisualMode(renderBlock)` — the same for the `visual` (Block) mode.
  Both wire `segment`, `renderBlock`, and `mapToSource` (below).
- `createToolbarCore()` — the selection toolbar's hooks, for the `toolbar` option.
- `formatDocument` — pass `{ formatDocument }` as the `format` option.
- `mapVisualToSource(blockSource, visualCharOffset)` — map a block's visual
  (rendered-text) character offset back to its source character offset via the
  core's offset map, so a click inside a Visual-mode block lands the caret on the
  exact source character even across collapsed delimiters (#451).
- `toCmBlocks(blocks, source)` — the pure character→UTF-16 offset adapter.
- `selectionContext(source, range)` — the floating toolbar's state for a
  selection (#467): active inline marks (bold/italic/strike/inline code/link)
  plus the block context (heading level, quote, fence, list kind) of the
  range's **start line** (the convention for multi-line selections).
  Offsets are **character** offsets; convert from CM UTF-16 at the boundary.
- `toggleBlock(source, range, kind)` — the exact mutation + new selection for
  a block-level command (`heading1`–`heading6`, `bulletList`, `orderedList`,
  `taskList`, `quote`, `codeFence`); apply both verbatim. Inside an existing
  code fence, heading/list/quote commands return the source unchanged.

## Usage

```ts
// Before the first render: wait for the core…
import { initEditorCore } from '@sprigedit/editor';
await initEditorCore();

// …or keep the ~450 KB fetch off first paint. `warmEditorCore()` loads it when
// the browser is idle and retries a failed load. Until it is ready, Visual
// mode shows the document as plain, editable Markdown, so re-read it once the
// core arrives. Do NOT await this.
import { warmEditorCore, onEditorCoreReady } from '@sprigedit/editor';
warmEditorCore();
const stop = onEditorCoreReady(() => handle.settle()); // `handle`: the editor's handle

// The editor's options, made once at module scope:
import { createRichMode, createToolbarCore } from '@sprigedit/editor';
import { renderBlock } from './render';
export const rich = createRichMode(renderBlock);
export const toolbar = createToolbarCore();
```

`initEditorCore()` (idempotent singleton) resolves when the core is ready;
`whenEditorCoreReady()` / `isEditorCoreReady()` expose the same state as
promise / boolean. The CSP the core needs (`'wasm-unsafe-eval'`) is in
[the editor's README](../markdown-editor/README.md#content-security-policy).
