// Fence grammar and mutation live in `amicus-editor` and are injected into the
// UI by `@sprigedit/editor`. This module intentionally contains presentation
// choices only, so a host cannot grow a second CommonMark parser by accident.

/**
 * The language choices the picker offers, in menu order: the nine the platform
 * highlights (`fenceLanguages`, #572), `mermaid` (which renders as a diagram
 * rather than as code), `json` and `md` (no grammar, but the two info strings
 * technical writing produces most after those), and Plain text.
 *
 * Offering a language with no highlighter is deliberate. An info string is a
 * fact about the code — a reader, a linter and every other markdown tool read
 * it — and withholding the label because *this* editor has no colours for it
 * would be putting our capability ahead of the document's accuracy.
 *
 * `value` is what lands in the document — the lowercase token an info string
 * actually carries — while `label` is what the reader is shown. They differ on
 * purpose: `TypeScript` is the language's name, `ts` is the markdown.
 */
export interface FenceLanguageChoice {
  readonly label: string;
  readonly value: string;
}

export const FENCE_LANGUAGE_CHOICES: readonly FenceLanguageChoice[] = [
  { label: 'Plain text', value: '' },
  { label: 'Bash', value: 'bash' },
  { label: 'HTML', value: 'html' },
  { label: 'JavaScript', value: 'js' },
  { label: 'JSON', value: 'json' },
  { label: 'Markdown', value: 'md' },
  { label: 'Mermaid', value: 'mermaid' },
  { label: 'Python', value: 'python' },
  { label: 'Rust', value: 'rust' },
  { label: 'Swift', value: 'swift' },
  { label: 'TypeScript', value: 'ts' },
  { label: 'XML', value: 'xml' },
  { label: 'YAML', value: 'yaml' },
];

/**
 * Whether `info` is one of the offered choices — i.e. whether the picker can
 * show it as checked, or has to show it as the author's own word. An info string
 * is free text, and Edit is a lens over a file it did not write: a `` ```diff ``
 * block keeps saying `diff` and the picker says so rather than pretending the
 * block is plain text.
 */
export const isOfferedLanguage = (info: string): boolean =>
  FENCE_LANGUAGE_CHOICES.some((c) => c.value === info.trim().toLowerCase());
