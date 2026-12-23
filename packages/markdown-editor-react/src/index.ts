// @sprigedit/markdown-editor-react — React components for the Markdown editor.
//
// Re-exports the framework-free core (`@sprigedit/markdown-editor`), so a React
// host needs only this package. `<MarkdownEditor>` is code-split: its CodeMirror
// stack loads on first render (#740). Tests that read the live editor DOM
// synchronously import the eager component from
// `@sprigedit/markdown-editor-react/eager` instead.

export * from '@sprigedit/markdown-editor';

export { MarkdownEditor, type MarkdownEditorProps } from './markdown-editor';
export { Markdown, type MarkdownProps, type MarkdownMention } from './markdown';
export { OutlineRail, useWideViewport, type OutlineRailProps, type OutlineRailTab } from './outline-rail';
export { DocumentInspector } from './document-inspector';
export type { DocumentInspectorProps, InspectorEntry, InspectorValueKind } from './document-inspector';
export { ModeSwitcher, type ModeSwitcherProps, type ModeLabelStyle } from './mode-switcher';
export { ModeToggle, loadEntryMode, saveEntryMode, type ModeToggleProps, type EntryMode } from './mode-toggle';
export { ModeGlyph, MODE_LABELS, modeLabel, useModeAnnouncement, type ModeGlyphProps } from './mode-glyph';
export { EditorIcon, editorGlyphs, type EditorIconName, type EditorIconProps } from './icon';
export { WIDE_RAIL_MIN_WIDTH } from './rail-metrics';
