// What the three pages share: the sample document and the editor's options
// that do not depend on the framework.
import { createRichMode, createToolbarCore } from '@sprigedit/editor';
import type { EditorMode } from '@sprigedit/markdown-editor/mount';
import { renderBlock } from './render';

// The editor's own stylesheet loads with it; the theme supplies the colours,
// type and measures it reads. A host with its own design system declares those
// instead.
import '@sprigedit/markdown-editor/theme.css';
import './demo.css';

export { initEditorCore } from '@sprigedit/editor';

/**
 * Visual mode's dependencies. Built once, at module scope: the editor treats a
 * new object as a new configuration and re-reads the whole document.
 */
export const rich = createRichMode(renderBlock);

/** The selection toolbar and its shortcuts (⌘B, ⌘I, …). Create-time config. */
export const toolbar = createToolbarCore();

/** The two modes the demo offers. The internal id of Visual is `rich`. */
export const MODES: readonly { readonly id: EditorMode; readonly label: string }[] = [
  { id: 'rich', label: 'Visual' },
  { id: 'source', label: 'Source' },
];

export const SAMPLE = `# Sprig Edit

A Markdown editor with **bold**, *italic*, \`code\` and [links](https://example.com).
Switch to Source to see the Markdown it keeps.

## Lists

- Plain text in, plain text out
- Nested lists, task lists and tables
  - Like this one

- [x] Render Markdown as you type
- [ ] Try it in your own app

> A quotation, set off from the text.

\`\`\`ts
const greeting: string = 'hello';
\`\`\`

| Mode   | Shows                 |
| ------ | --------------------- |
| Visual | The rendered document |
| Source | The Markdown          |
`;

/** "1,234 characters": the host's own copy of the document, to show edits arrive. */
export const describeLength = (value: string): string => `${value.length.toLocaleString('en')} characters`;
