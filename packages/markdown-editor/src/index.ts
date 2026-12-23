// @sprigedit/markdown-editor — the framework-free core of the Markdown editor.
//
// Imports no UI framework. A component package (React, Preact, Vue) mounts the
// editor through `mountMarkdownEditor`, which lives at the
// `@sprigedit/markdown-editor/mount` subpath and is deliberately NOT re-exported
// here: it pulls in the whole CodeMirror stack, so a host loads it with a
// dynamic `import()` to keep that graph out of its first chunk. Its types are
// re-exported below, because types cost nothing at runtime.
//
// Every module here is side-effect-free apart from its stylesheet imports
// (package.json `sideEffects`), so a bundler keeps only the names a host uses.

export type {
  MarkdownEditorHandle,
  MarkdownEditorOptions,
  MarkdownEditorController,
  FormatCommandId,
  EditorMode,
  EditorSigil,
  MentionSource,
  MentionOption,
  FloatingToolbarOptions,
  FormatDocumentOptions,
  FormatDocumentResult,
  ImageInsertOptions,
  AssetPutFn,
  BlockInsertOptions,
  BlockInsertItem,
  BlockInsertIcon,
  PaneSyncOptions,
  SplitPane,
} from './mount';

export { footnotePeek, openFootnotePeekEffect, closeFootnotePeekEffect } from './footnote-peek';
export type { NoteAtCaret, FootnotePeekOptions, PeekState } from './footnote-peek';
// Split-view pane sync (#2178): the CM6-free host handle — the heavy
// controller attaches lazily inside the code-split editor chunk (#740).
export { createSplitSyncGroup, type SplitSyncGroup } from './split-sync-group';
export type { LinkFollow } from './link-click';
export { extractOutline, outlineWordCount, type OutlineEntry, type OutlineKind } from './outline';
export {
  requestImageStrategyPopover,
  insertImageFiles,
  planInsert,
  STRATEGY_ROWS,
  type InsertPlan,
  type InsertImageFilesRequest,
} from './image-insert';
export { createImageInsertHost, type ImageInsertHost } from './image-insert-host';
export { configureImagePreparation, prepareImage, REDUCE_IMAGE_STORAGE_KEY } from './image-prepare';

// `settleVisualMode` comes from visual-shared, NOT visual-mode: Block's
// extension module must stay reachable only from its own dead-code-eliminable
// branch (#2435).
export { settleVisualMode, type VisualBlock } from './visual-shared';
export { visualMode, type VisualModeOptions } from './visual-mode';
export { BLOCK_MODE_AVAILABLE, modeShortcut } from './block-mode';
export {
  richMode,
  type RichModeOptions,
  type RichRun,
  type RichRunKind,
  type RichRunClass,
  type RichAffordance,
  type RichBlockProjection,
} from './rich-mode';
export { findLinkAtCaret, type LinkAtCaret } from './link-popover';
export { parseGfmTable, serializeGfmTable, type GfmTable, type TableAlign } from './gfm-table';

export { enhanceRenderedMarkdown } from './rendered-content';
export { attachEvenLines, type EvenLinesOptions, type EvenLine, type MeasuredWord } from './even-lines';
export { fenceLanguages, codeHighlighter, matchFenceLanguage, highlightCodeBlocks } from './code-highlight';
export { decorateImages, IMG_RELINK_EVENT, type ImgRelinkDetail } from './image-fallback';
export {
  mermaidThemeVariables,
  mermaidThemeConfig,
  readDaylightTokens,
  type DaylightTokenValues,
  type MermaidThemeVariables,
  type MermaidThemeConfig,
} from './mermaid-theme';
export { configureMermaidFrame, mermaidFrameUrl, enhanceMermaidBlocks, MermaidIsland } from './mermaid-diagram';
export {
  startMermaidFrame,
  renderDiagram,
  MERMAID_RENDER,
  MERMAID_RESULT,
  MERMAID_READY,
  type MermaidApi,
  type MermaidRenderRequest,
  type MermaidResultMessage,
  type MermaidReadyMessage,
  type MermaidRenderOutcome,
  type StartMermaidFrameOptions,
} from './mermaid-frame-runtime';
export { rasterizeMermaidHtml, hasMermaidIsland, type RasterizeOptions } from './mermaid-export';
export {
  configureAssetImageWorkspace,
  isAssetImageSrc,
  resolveAssetImageSrc,
  type ImageEmbedStrategy,
} from './asset-src';

export { formatKeyHint } from './shortcut-hint';
export type { SourceHighlighting } from './source-ink';
export type {
  FormatCommandSet,
  ToolbarRange,
  SelectionContext,
  EditResult,
  InlineMark,
  BlockToggle,
  ListKind,
  InsertTemplate,
} from './floating-toolbar-types';

export { shareAttachment } from './share-attachment';
