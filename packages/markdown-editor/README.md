# @amicus/markdown-editor

The framework-free core of the Markdown editor (CodeMirror 6), consumed as
TypeScript source.

It imports no UI framework (React, Preact, Vue) and depends on neither
`@amicus/core` nor `@amicus/ui`. The React components are in
`@amicus/markdown-editor-react`.

| Subpath              | What                                                                   |
| -------------------- | ---------------------------------------------------------------------- |
| `.`                  | Editor extensions, rendered-content helpers, Mermaid, image insertion  |
| `./mount`            | `mountMarkdownEditor`: load it with `import()` to keep CodeMirror lazy |
| `./editor-modes`     | Which editor modes a build offers and a reader turns on                |
| `./asset-names`      | Recognizing and classifying `.assets/<name>` image refs                |
| `./image-dimensions` | Reading PNG, JPEG and WebP sizes from the header bytes                 |
| `./theme.css`        | Default colours, type and measures for a host with no design system    |

`@amicus/core` re-exports `./editor-modes`, `./asset-names` and
`./image-dimensions` at their previous paths.

Add an export here together with its alias: apps derive Vite aliases from this
package's `exports` map, and each app's `tsconfig.app.json` lists the paths by
hand. (`./theme.css` needs no `paths` entry: no app imports it.)

## Theming

The editor's CSS reads custom properties (`--ink`, `--surface`, `--accent`,
`--font-sans`, `--space-2`, …) and declares almost none of them. Pigeonpile's
apps get them from their design system. Any other host imports the default
theme once:

```ts
import '@amicus/markdown-editor/theme.css';
```

It gives plain neutral colours with a blue accent, the platform's system
fonts, and a dark scheme under `prefers-color-scheme: dark`. It also paints
the editor's and the reader's own background (`.au-md-editor`,
`.au-markdown`), which the editor otherwise leaves to the host.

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

Two properties are left to the host on purpose, because every read already has
a fallback: `--au-zoom` (text zoom, default `1`) and `--au-reading-width` (the
reading column, default `640px`).

What the theme does not supply: a page reset, and the split view's
`.cm-au-counterpart` band (the line in one pane that matches the caret in the
other). Pigeonpile's apps style that band themselves; without it, split view
works but does not highlight the matching line.
