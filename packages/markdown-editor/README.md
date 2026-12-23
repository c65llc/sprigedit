# @sprigedit/markdown-editor

The framework-free Markdown editor (CodeMirror 6), consumed as TypeScript
source. It imports no UI framework. The components wrap it:

| Package                                      | For                                                              |
| -------------------------------------------- | ---------------------------------------------------------------- |
| `@sprigedit/markdown-editor`                 | Any page: `mountMarkdownEditor(element, options)`                |
| [`@sprigedit/markdown-editor-react`][react]  | React 19: `<MarkdownEditor>`, plus the outline rail and switches |
| [`@sprigedit/markdown-editor-preact`][preac] | Preact 10: `<MarkdownEditor>`                                    |
| [`@sprigedit/markdown-editor-vue`][vue]      | Vue 3: `<MarkdownEditor v-model>`                                |
| [`@sprigedit/editor`][editor]                | The wasm core's loader and the helpers that build mode options   |

[react]: ../markdown-editor-react/README.md
[preac]: ../markdown-editor-preact/README.md
[vue]: ../markdown-editor-vue/README.md
[editor]: ../editor/README.md

`apps/demo` runs the editor in all three frameworks and is the working example
for everything below.

| Subpath              | What                                                                   |
| -------------------- | ---------------------------------------------------------------------- |
| `.`                  | Editor extensions, rendered-content helpers, Mermaid, image insertion  |
| `./mount`            | `mountMarkdownEditor`: load it with `import()` to keep CodeMirror lazy |
| `./editor-modes`     | Which editor modes a build offers and a reader turns on                |
| `./asset-names`      | Recognizing and classifying `.assets/<name>` image refs                |
| `./image-dimensions` | Reading PNG, JPEG and WebP sizes from the header bytes                 |
| `./theme.css`        | Default colours, type and measures for a host with no design system    |

A host that aliases this package's subpaths by hand (rather than resolving the
`exports` map) must add a new subpath to its aliases when one is added here.

## Installing

The packages are not published to a registry. Add this repository to yours as
a git submodule and let pnpm link the packages from it:

```sh
git submodule add https://github.com/c65llc/sprigedit.git sprigedit
```

List its packages in your `pnpm-workspace.yaml`:

```yaml
packages:
  - '.' # or wherever your app lives
  - 'sprigedit/packages/*'
```

Apply the CodeMirror patch the editor is tested with, in your root
`package.json` (pnpm reads `patchedDependencies` only from the workspace root):

```json
{
  "pnpm": {
    "patchedDependencies": {
      "@codemirror/view@6.43.15": "sprigedit/patches/@codemirror__view@6.43.15.patch"
    }
  }
}
```

Then depend on the packages you use. A plain-DOM host needs these two:

```json
{
  "dependencies": {
    "@sprigedit/editor": "workspace:*",
    "@sprigedit/markdown-editor": "workspace:*"
  }
}
```

and runs `pnpm install`. Node 24 and pnpm 9 are what the repository is built
and tested with.

### Bundler and TypeScript

The packages ship TypeScript source, not JavaScript, and they are written for
**Vite**, which needs no configuration for them. Another bundler works only if
it does all four of these:

- compiles TypeScript inside the linked packages;
- defines `import.meta.env.DEV` (the editor reads it to decide whether to offer
  a development-only mode, and the module throws on load where
  `import.meta.env` is undefined);
- handles the packages' side-effect CSS imports (`import './editor.css'`);
- resolves `new URL('amicus_editor_bg.wasm', import.meta.url)` to an emitted
  asset (see the next section).

Type-checking your app type-checks the packages too. Your `tsconfig.json`
needs:

```json
{
  "compilerOptions": {
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "types": ["vite/client"],
    "skipLibCheck": true
  }
}
```

`vite/client` declares `import.meta.env` and the CSS imports; without it `tsc`
reports `Property 'env' does not exist on type 'ImportMeta'` and cannot find
the CSS modules. `skipLibCheck` is needed because Mermaid's published types
refer to a package Mermaid does not install (`type-fest`). The packages are
written to `strict`, `noUncheckedIndexedAccess` and
`exactOptionalPropertyTypes`, so you may turn any of those on.

## Loading the wasm core

Visual mode reads the document through a Rust core compiled to WebAssembly
(`@sprigedit/editor-wasm`, about 450 KB). Load it once, before the editor needs
it. The simplest way is to wait for it before you render:

```ts
import { initEditorCore } from '@sprigedit/editor';

await initEditorCore();
// …then mount the editor.
```

`initEditorCore()` fetches the `.wasm` file from a URL the bundler resolves
(`new URL('amicus_editor_bg.wasm', import.meta.url)`). Vite copies the file and
rewrites the URL with no configuration.

To keep the fetch off your first paint, warm it instead and re-read the
document when it arrives. Until then the editor shows plain Markdown, still
editable:

```ts
import { warmEditorCore, onEditorCoreReady } from '@sprigedit/editor';

warmEditorCore(); // starts the load when the browser is idle; retries on failure
const stop = onEditorCoreReady(() => editor.settle()); // re-segment once ready
```

## Mounting without a framework

```ts
import '@sprigedit/markdown-editor/theme.css';
import { createRichMode, createToolbarCore, initEditorCore } from '@sprigedit/editor';
import { mountMarkdownEditor } from '@sprigedit/markdown-editor/mount';
import { renderBlock } from './render'; // your Markdown → sanitised HTML

await initEditorCore();

// The page has <main class="ed-doc"><div id="editor"></div></main> and a
// <button id="to-source">.
const host = document.querySelector<HTMLElement>('#editor')!;
host.classList.add('au-md-editor'); // the editor's stylesheet is scoped to it

let value = '# Hello\n';
const options = {
  value,
  onChange: (next: string) => {
    value = next;
  },
  mode: 'rich' as const, // Visual
  rich: createRichMode(renderBlock),
  toolbar: createToolbarCore(),
};
const editor = mountMarkdownEditor(host, options);

// When an option changes, pass the FULL options again, never a patch.
document.querySelector('#to-source')!.addEventListener('click', () => {
  editor.update({ ...options, value, mode: 'source' });
});
// When the editor goes away: editor.destroy();
```

`mountMarkdownEditor` returns a controller: every method of the handle (below)
plus `update(options)` and `destroy()`. Call `update` with the full current
options whenever any of them changes; it dispatches only what changed. If the
host keeps its own copy of the document, call `update` with the new `value`
synchronously, in the same task as the change, or a keystroke typed in between
can be undone by the older value.

### The renderer

Visual mode draws each block of the document from HTML you supply, so the
editor does not choose a Markdown dialect or a sanitiser for you. The demo's
renderer is the whole of what is needed:

```ts
import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';

const markdown = new MarkdownIt({ html: false, linkify: true });
export const renderBlock = (source: string): string => DOMPurify.sanitize(markdown.render(source));
```

What it returns goes into the page as HTML. **Sanitise it.**

### Classes the host provides

- **`au-md-editor` on the host element.** The framework components add it; a
  `mountMarkdownEditor` caller adds it itself.
- **`ed-doc` on an ancestor** (the demo puts it on `<main>`). The document
  column, the type scale and Visual mode's block styles are scoped to it.
  Without it the editor still works, but Visual mode's headings come out at
  body size and the text runs from edge to edge.

## Options

The components take these as props (Vue: in `options`, with the document as
`v-model`). **Create-time** options are read once, at mount; pass a stable
value (module scope) and remount to change them. The rest may change at any
time.

| Option               | Type                             | What                                                                                                                                |
| -------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `value`              | `string`                         | The document. Controlled.                                                                                                           |
| `onChange`           | `(value: string) => void`        | Called with the new document on every edit.                                                                                         |
| `mode`               | `'source' \| 'rich' \| 'visual'` | Default `'source'`. `'rich'` is **Visual** (every block rendered); `'source'` is Markdown. `'visual'` is Block, a development mode. |
| `rich`               | `createRichMode(renderBlock)`    | Visual mode's dependencies. Required for `'rich'`. Keep the object stable: a new one re-reads all.                                  |
| `visual`             | `createVisualMode(renderBlock)`  | The same, for the `'visual'` (Block) mode.                                                                                          |
| `toolbar`            | `createToolbarCore()`            | Create-time. The selection toolbar and ⌘B / ⌘I / ⌘K. Omit for none.                                                                 |
| `format`             | `{ formatDocument }`             | Create-time. Enables the handle's `formatDocument()`.                                                                               |
| `imageInsert`        | `ImageInsertOptions`             | Create-time. Image paste, drop and `insertImage()`. See **Images**.                                                                 |
| `placeholder`        | `string`                         | Shown in an empty document.                                                                                                         |
| `aria-label`         | `string`                         | The editable region's accessible name.                                                                                              |
| `autoFocus`          | `boolean`                        | Focus on mount.                                                                                                                     |
| `lineNumbers`        | `boolean`                        | Source mode's line numbers. Default on.                                                                                             |
| `sourceHighlighting` | `'full' \| 'quiet'`              | How much colour Source mode uses. Default `'full'`.                                                                                 |
| `firstLineTitle`     | `boolean`                        | The first character typed into an empty document starts a `# ` heading.                                                             |
| `onSubmit`           | `() => void`                     | ⌘↵ / Ctrl+↵.                                                                                                                        |
| `submitOnEnter`      | `boolean`                        | Create-time. Plain ↵ submits too: a single-line field.                                                                              |
| `sigils`             | `EditorSigil[]`                  | Create-time. Mentions to decorate (`#tag`, `@person`).                                                                              |
| `mentionSources`     | `MentionSource[]`                | Create-time. Autocomplete lists for those sigils; `nameCharacters` lets a name hold `.`, `#`…                                       |
| `onFollowLink`       | `(target, follow) => void`       | Create-time presence. ⌘-click on a `[[wikilink]]`; ⌘-click on a URL opens a new tab.                                                |
| `onSelectionChange`  | `(selected: string) => void`     | Create-time presence. The selected text, when it changes.                                                                           |
| `onFindQuery`        | `(query: string) => void`        | Create-time presence. The find field's query, when it changes.                                                                      |
| `onReadingPosition`  | `(fraction: number) => void`     | Create-time presence. Scroll position, 0 to 1.                                                                                      |
| `onOpenFrontmatter`  | `() => void`                     | Visual mode's "Metadata" label was clicked.                                                                                         |
| `blockInsert`        | `BlockInsertOptions`             | Create-time. A slash menu of blocks to insert. Omit for none.                                                                       |
| `sync`               | `PaneSyncOptions`                | Create-time. Couples two editors side by side.                                                                                      |

"Create-time presence" means: whether the callback exists is fixed at mount,
but the latest function you pass is always the one called.

## The handle

Each component hands its parent a `MarkdownEditorHandle` (React: `ref`;
Preact: `handleRef`; Vue: a template ref). It is one object for the
component's life, and every method is a no-op before mount and after unmount.

| Method                                                          | What                                                                          |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `focus()`                                                       | Focus the editor.                                                             |
| `settle()`                                                      | Re-read the document for Visual mode (after the core loads).                  |
| `format(command)`                                               | `'bold'`, `'italic'`, `'heading1'`, `'table'`, … (needs `toolbar` for marks). |
| `formatDocument()`                                              | Rewrite the document in canonical Markdown (needs `format`).                  |
| `insertTable()`, `insertBlock(source)`                          | Insert a table skeleton, or a snippet as its own block.                       |
| `insertImage(source?)`, `insertBlockMenu()`                     | Open the image picker / the slash menu (needs the options).                   |
| `find()`, `findWithReplace()`, `closeFind()`                    | The find band.                                                                |
| `findNext()`, `findPrevious()`                                  | Step through matches.                                                         |
| `undo()`, `redo()`                                              | History.                                                                      |
| `selectedText()`, `replaceSelection(text)`, `deleteSelection()` | Clipboard plumbing for a host's own Edit menu.                                |
| `scrollToOffset(offset)`                                        | Move the caret to a UTF-16 offset and scroll to it.                           |
| `spliceRange(start, end, text)`                                 | Replace a range as one undoable change; the caret stays put.                  |

## Content-Security-Policy

The demo's build ships this policy (`apps/demo/vite.config.ts`), and its
end-to-end tests fail on any violation:

```text
default-src 'self';
script-src 'self' 'wasm-unsafe-eval';
style-src 'self' 'unsafe-inline';
img-src 'self' data:;
font-src 'self';
connect-src 'self';
frame-src 'self';
object-src 'none'; base-uri 'self'; form-action 'self'
```

What the editor itself needs:

| Directive     | Value                | Why                                                                                                          |
| ------------- | -------------------- | ------------------------------------------------------------------------------------------------------------ |
| `script-src`  | `'wasm-unsafe-eval'` | Compiling the wasm core. Without it Visual mode never starts.                                                |
| `style-src`   | `'unsafe-inline'`    | CodeMirror writes its base styles into a `<style>` element at runtime. The editor does not yet take a nonce. |
| `connect-src` | the `.wasm` origin   | `initEditorCore()` fetches the core.                                                                         |
| `img-src`     | `data:`              | Only if images are inserted as data URIs (the `'dataURI'` strategy). Add the hosts your documents link to.   |
| `font-src`    | the font origin      | KaTeX's fonts, loaded only when a document has maths.                                                        |
| `frame-src`   | `'self'`             | Only if you turn on Mermaid diagrams: each renders in a sandboxed same-origin frame with its own policy.     |

The end-to-end tests exercise the first three; the last three follow from the
code paths named and are not yet covered by a test.

## Images

Pasting or dropping an image does nothing until you pass `imageInsert`. Its
`getStrategy()` returns one of:

- `'dataURI'`: the image goes into the document as a `data:` URI. Above
  `maxInlineBytes` (96 KB by default) it goes to `putAsset` instead, if you
  gave one.
- `'assetFolder'`: the editor hands the bytes to your `putAsset` and links the
  name it returns. Without a `putAsset` it falls back to `'dataURI'`.
- `'link'`: a dropped or picked file is referenced by its name and its bytes
  stay out of the document; a pasted image asks the reader which to do.

Before an image is inlined or stored, a JPEG, PNG or WebP larger than 2048 px
or 96 KB is scaled down. For stored images,
`configureImagePreparation({ keepOriginalForStorage: () => true })`, from this
package, keeps the original bytes instead; call it once at start-up.

## Theming

The editor's CSS reads custom properties (`--ink`, `--surface`, `--accent`,
`--font-sans`, `--space-2`, …) and declares almost none of them. A host with
its own design system declares them; any other host imports the default theme
once:

```ts
import '@sprigedit/markdown-editor/theme.css';
```

It gives plain neutral colours with a blue accent, the platform's system
fonts, and a dark scheme under `prefers-color-scheme: dark`. It also paints
the editor's and the reader's own background (`.au-md-editor`,
`.au-markdown`), which the editor otherwise leaves to the host.

### The properties

Declare any of these to restyle the editor. Colours have a light and a dark
value in the theme; set both if you set one.

| Group            | Properties                                                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Grounds          | `--surface`, `--surface-raised`, `--surface-sunken`, `--edge`, `--edge-strong`                                              |
| Text             | `--ink`, `--ink-muted`, `--ink-faint`                                                                                       |
| Accent           | `--accent`, `--accent-contrast`, `--accent-ink`, `--accent-soft`, `--accent-tint`, `--link`                                 |
| Roles            | `--hashtag-ink`, `--danger`, `--danger-soft`, `--warn-ink`, `--warn-wash`, `--data`, `--data-soft`, `--moss`                |
| Source colours   | `--label-amber`, `--label-blue`, `--label-clay`, `--label-moss`, `--label-plum`, `--label-slate`, `--label-teal`            |
| Outline rail     | `--nav-head-ink`, `--nav-child-ink`, `--nav-tick-ink`, `--nav-tick-1`…`3`, `--nav-dot`, `--shell-rail-w`                    |
| Inspector        | `--inspector-value-hover-fill`, `--inspector-baseline`, `--inspector-row-min`, `--inspector-pencil`                         |
| Shadows          | `--shadow-sm`, `--shadow-md`                                                                                                |
| Type             | `--font-sans`, `--font-serif`, `--font-mono`, `--fs-tiny`, `--fs-meta`, `--fs-list`, `--fs-body`, `--fs-title`, `--lh-body` |
| Space and shape  | `--space-1`…`5`, `--page-inset-x`, `--page-inset-top`, `--radius-sm`, `--radius`                                            |
| Motion           | `--dur-fast`, `--dur-mid`, `--ease`                                                                                         |
| Controls         | `--touch-min`, `--control-square`, `--switcher-h`, `--switcher-pad-x`, `--find-band-h`                                      |
| Scrolling blocks | `--scrollblock-head-h`, `--scrollblock-fade`, `--scrollblock-gutter`, `--scrollblock-track`                                 |

Two more are left to the host on purpose, because every read already has a
fallback: `--au-zoom` (text zoom, default `1`) and `--au-reading-width` (the
reading column, default `640px`).

### Overriding it

Everything in the theme sits in `@layer sprig-defaults`. Restyle by declaring
the names you want to change. Whether your declaration wins depends on layers:

- **Your tokens are in no layer:** they win over the theme on the same
  element, whatever the import order or selector specificity. A value set on a
  descendant (say, on the editor's container) wins anyway, by inheritance.
- **Your tokens are in a layer:** layers stack in the order they are first
  named, and the later layer wins. If `theme.css` is imported after your layered
  CSS, `sprig-defaults` comes last and **the theme beats your tokens**, and,
  because it declares generic names at `:root` (`--font-sans`, `--radius-sm`,
  `--shadow-sm`, …), it then overrides them site-wide, not only in the editor.
  Either import `theme.css` before your own CSS, or name the order once, up
  front, before any other CSS:

  ```css
  @layer sprig-defaults, theme, base, components, utilities;
  ```

  **Tailwind v4 is the common case:** it emits its tokens (`--font-sans`,
  `--radius-sm`, `--shadow-sm`, …) in `@layer theme`, so importing `theme.css`
  after Tailwind replaces Tailwind's fonts, radii and shadows across the site.
  Use the layer statement above, listing your Tailwind layers after
  `sprig-defaults`.

- **Your app has its own light/dark switch** (a class or `data-theme`
  attribute rather than the OS setting): the theme follows only
  `prefers-color-scheme`. Declare the colour tokens yourself for each of your
  modes, or the editor will follow the OS while the rest of your page follows
  your switch.

`src/theme-contract.test.ts` checks that the file declares every property the
editor packages read, sets every colour for dark too, and keeps text at 4.5:1
or better on every background in both schemes.

What the theme does not supply: a page reset, and the split view's
`.cm-au-counterpart` band (the line in one pane that matches the caret in the
other). A host that wants the band styles it; without it, split view works but
does not highlight the matching line.
