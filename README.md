# Sprig Edit

A Markdown editor built on CodeMirror 6, over a stateless Rust text-analysis
core compiled to WebAssembly.

| Path                              | What                                                                    |
| --------------------------------- | ----------------------------------------------------------------------- |
| `crates/amicus-editor`            | The Rust core (segmentation, offset maps, inline toggles, render model) |
| `packages/editor-wasm`            | The core's committed wasm-pack build (`make wasm-editor` rebuilds it)   |
| `packages/editor`                 | Host-side glue around the wasm core                                     |
| `packages/markdown-editor`        | The framework-free editor                                               |
| `packages/markdown-editor-react`  | React components                                                        |
| `packages/markdown-editor-preact` | Preact component                                                        |
| `packages/markdown-editor-vue`    | Vue 3 component                                                         |
| `packages/eslint-config`          | Shared ESLint configuration                                             |
| `apps/demo`                       | The editor running in React, Preact and Vue                             |

## Using the editor in your app

The packages are consumed as TypeScript source from a git submodule of this
repository, through a pnpm workspace, and built with Vite. Start with
[`packages/markdown-editor/README.md`](packages/markdown-editor/README.md):
installing, the bundler and TypeScript settings, loading the wasm core, the options, the theme's custom properties
and the Content-Security-Policy the editor needs. Each framework package's
README has a complete example:
[React](packages/markdown-editor-react/README.md),
[Preact](packages/markdown-editor-preact/README.md),
[Vue](packages/markdown-editor-vue/README.md).

## The demo

`apps/demo` is three small pages, one per framework, each running the editor
with the default theme. It is the place to try a change by hand, and the
working example for embedders.

```sh
pnpm install --frozen-lockfile
pnpm -F demo dev        # http://localhost:5173, /preact.html, /vue.html
pnpm -F demo test:e2e   # builds, serves and tests all three pages in Chromium
```

The end-to-end tests need Playwright's Chromium (`pnpm -F demo exec playwright
install chromium`, a download). `make ci` does not run them.

## Building

Prerequisites:

- Node 24 and pnpm 9, for the packages.
- rustup, with the toolchain named in `rust-toolchain.toml`, for the crate.
- [gitleaks](https://github.com/gitleaks/gitleaks) on `PATH`. `make scrub`
  (part of `make ci`) fails without it.
- Python 3, for the cargo-config guard that `make wasm-check` runs.

```sh
pnpm install --frozen-lockfile
make ci
```

`make help` lists the other targets. The web packages use the committed wasm
artifact, so changing only TypeScript needs no Rust toolchain.

`make wasm-check` rebuilds the wasm artifact and compares it byte for byte with
the committed one. The bytes agree only on an `aarch64-apple-darwin` host; on
any other host it reports drift for an unchanged tree, and that is not a
signal. `make wasm-hygiene` runs anywhere.

Some targets install a missing tool from the network:

- `make wasm-check` and `make wasm-editor` add the `wasm32-unknown-unknown`
  target with rustup and run `cargo install` for wasm-pack 0.13.1 and for
  wasm-bindgen-cli (the version in `Cargo.lock`, under `target/`).
- `make coverage` (part of `make ci`) adds `llvm-tools-preview` and runs
  `cargo install` for cargo-llvm-cov 0.9.1.
- rustup itself installs the pinned toolchain on first use.
- wasm-pack, when it runs, also checks online for a newer version of itself.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request: C65
LLC also ships contributed code in closed-source products, and it covers the
contributor licence agreement, what CI runs, and what to do when `make
wasm-check` cannot agree on your machine.

## Licence

Copyright (C) 2026 C65 LLC. Licensed under the GNU Affero General Public License v3.0; see LICENSE.

## Standalone app

`apps/edit` is the standalone Preact web/PWA and Tauri desktop app, using the
same shared editor packages as embedders. See [its guide](apps/edit/README.md)
for development, file recovery, packaging, self-hosting and release boundaries.
