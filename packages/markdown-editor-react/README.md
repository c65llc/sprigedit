# @amicus/markdown-editor-react

React components for the Markdown editor, consumed as TypeScript source. It
re-exports the framework-free core, `@amicus/markdown-editor`, so a React host
needs only this package.

| Subpath          | What                                                                    |
| ---------------- | ----------------------------------------------------------------------- |
| `.`              | The components (`MarkdownEditor`, `Markdown`, `ModeSwitcher`, …) + core |
| `./eager`        | `MarkdownEditor` without the code split, for tests that read its DOM    |
| `./icon`         | `editorGlyphs`, the line glyphs the components draw, and `EditorIcon`   |
| `./rail-metrics` | `WIDE_RAIL_MIN_WIDTH`, the outline rail's viewport floor                |

`<MarkdownEditor>` loads its CodeMirror stack on first render (#740), so a page
that never shows an editor never downloads it.

It depends on neither `@amicus/core` nor `@amicus/ui`. Add an export here
together with its alias: apps derive Vite aliases from this package's `exports`
map, and each app's `tsconfig.app.json` lists the paths by hand.
