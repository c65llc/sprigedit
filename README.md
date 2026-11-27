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
  `cargo install cargo-llvm-cov`.
- rustup itself installs the pinned toolchain on first use.
- wasm-pack, when it runs, also checks online for a newer version of itself.

## Licence

Copyright (C) 2026 C65 LLC. Licensed under the GNU Affero General Public License v3.0; see LICENSE.
