// Code-split entry point for <MarkdownEditor> (#740).
//
// The editor's implementation statically pulls in the entire CodeMirror 6 stack
// (@codemirror/view, /state, /commands, /lang-markdown, /language,
// /autocomplete, plus visual/rich mode, the floating toolbar and code
// highlighting). Imported eagerly through an app's component barrel, that whole
// graph landed in every app's INITIAL chunk — even on first paints that never
// mount an editor.
//
// This module keeps the heavy graph behind a `React.lazy` dynamic `import()`:
// the bundler emits `markdown-editor-impl` (and its CM6 dependencies) as a
// separate async chunk, fetched only when an app actually renders the editor.
// The public surface is unchanged — same component name, same props, same `ref`
// handle, same re-exported types — so consumers need no code changes. A
// `Suspense` boundary inside the wrapper renders the editor's empty host `div`
// while the chunk loads, so layout (and the `className`) stays stable.

import { lazy, Suspense } from 'react';
import type { MarkdownEditorProps } from './markdown-editor-impl';

// Type re-exports are erased at compile time, so naming them here does NOT pull
// the implementation into this module's runtime graph — only the dynamic
// `import()` below does, and bundlers split that into its own chunk.
export type {
  MarkdownEditorHandle,
  MarkdownEditorProps,
  FormatCommandId,
  EditorMode,
  EditorSigil,
  MentionSource,
  MentionOption,
  VisualModeOptions,
  VisualBlock,
  RichModeOptions,
  RichRun,
  RichRunKind,
  RichRunClass,
  RichAffordance,
  RichBlockProjection,
  FloatingToolbarOptions,
  FormatDocumentOptions,
  FormatDocumentResult,
  ImageInsertOptions,
  AssetPutFn,
  BlockInsertOptions,
  BlockInsertItem,
  BlockInsertIcon,
  PaneSyncOptions,
} from './markdown-editor-impl';

/** The lazily-loaded heavy implementation (the CM6 editor + its extension stack). */
const LazyMarkdownEditor = lazy(() => import('./markdown-editor-impl'));

/**
 * Shared markdown **editor** surface (CodeMirror 6). Code-split out of the
 * initial chunk (#740): the CM6 stack loads on first render via a dynamic
 * `import()`. The fallback is the editor's empty host `div` (with the caller's
 * `className`) so layout holds steady while the chunk arrives. Public API,
 * props and the `ref` handle are identical to the underlying implementation.
 */
export const MarkdownEditor = (props: MarkdownEditorProps): React.JSX.Element => (
  <Suspense fallback={<div className={['au-md-editor', props.className].filter(Boolean).join(' ')} />}>
    <LazyMarkdownEditor {...props} />
  </Suspense>
);

// Source ink (036 · R18): the intensity vocabulary, beside the mode's.
export type { SourceHighlighting } from '@sprigedit/markdown-editor';
