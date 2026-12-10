# Standalone implementation checkpoint

This change adds the Preact web/PWA and a Tauri 2 desktop host in `apps/edit`.
Shared editor source is unchanged. Amicus remains a consumer of that editor;
its native/store/mobile source and release pipelines are not moved here.

## Local evidence

| Check                                                        | Command                                                                                             | Result                                                    |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| App typecheck, lint, format, unit tests and production build | `pnpm -F sprig-edit run ci`                                                                         | PASS; 5 state/path tests                                  |
| Chromium, Firefox and WebKit                                 | `pnpm -F sprig-edit test:e2e`                                                                       | PASS; 18 tests, no retries                                |
| Shared editor consumer types                                 | `pnpm run typecheck`                                                                                | PASS across all packages, demo and standalone app         |
| Shared package tests                                         | `pnpm -r --filter './packages/*' run test`                                                          | PASS; 1,624 tests across six packages                     |
| Desktop file bridge                                          | `cargo test --locked --manifest-path apps/edit/src-tauri/Cargo.toml`                                | PASS; 3 tests                                             |
| Desktop lint                                                 | `cargo clippy --locked --manifest-path apps/edit/src-tauri/Cargo.toml --all-targets -- -D warnings` | PASS on macOS arm64                                       |
| Desktop package                                              | `pnpm -F sprig-edit desktop build --debug --bundles app`                                            | PASS; local unsigned/ad-hoc macOS `.app`                  |
| Repository formatting                                        | `pnpm run format:check`                                                                             | PASS                                                      |
| Source scrub and scrub regressions                           | `make scrub`                                                                                        | PASS for source; ignored build/dependency output excluded |
| Private design stub                                          | `gantry fmt`, `gantry generate`, `gantry lint` in Amicus                                            | PASS; proposed standalone ruling recorded                 |

Browser flows cover editing and recovery, YAML metadata, narrow-layout import
and download, refusing external-change overwrites, full offline reload, KaTeX
and an opaque-origin sandboxed Mermaid frame. The browser tool plugin was not
available; Playwright exercised production builds. Desktop and phone screenshots
were inspected at 1440×960 and 390×844 in light appearance.

The visual review compared the concept and render for rail/editor/inspector
layout, tab/control hierarchy, typography, green selection and neutral surfaces,
spacing, and phone overflow. The shared editor retains its existing checkbox,
table and formatting treatment. Real file counts replace fictional sample tabs;
real recovery status replaces a generic "Saved locally" claim. Phone task-marker
clipping was corrected. These are intentional functional differences from the
concept, not attempts to claim a pixel-identical screenshot clone.

## Release blockers and limits

- Native computer-use inspection failed with an expired runtime, including after
  reset. Interactive installed-app opening/saving/menus/quit acceptance is
  **BLOCKED**, not inferred from compilation and unit tests.
- Hosted macOS `.app`, Windows NSIS and Linux deb package jobs pass at
  `8407f461b7884ee1546493e0b464269577b973e9`. Target-specific installed-app
  interactive acceptance remains unrun; packaging is not runtime certification.
- macOS release optimization, signing/notarization and Windows signing are unrun.
- Official web deployment has not changed. The legacy private app remains;
  audit/migration of its OPFS/SQLite sessions and a rollback rehearsal are owed
  before any same-origin production cutover. Existing user data is not deleted.
- Publication, approved CLA/trademark/provenance terms, protected signed releases
  and official promotion remain separate steps. This repository is not made
  public and no Cloudflare or store release is performed by this implementation.
- A native restart preserves recovery text but requires regranting files via
  reopening/Save as. No in-app updater, cross-folder search, split view or focus
  mode is included in this standalone scope.

The remaining blockers keep this work at implementation/review status, not
release-certified status.

Hosted PR evidence for implementation `0b8f487`: source scrub, WASM drift,
macOS desktop packaging and the expanded browser job passed. The first root web
lane exposed a missing package-guard entry for `sprig-edit`; the follow-up adds
it and runs app unit tests/build in `make node-check`, which passes locally.
Native runtime code is unchanged by that CI correction.

## Mac-layout revision

The owner's follow-up asks for the existing Mac app's general workspace layout,
no top-left branding, and platform-appropriate title/menu bars. The reference is
the existing Mac app, not the earlier standalone concept. The implementation
uses a compact document title, Browse/Recent sidebar, file groups, leading reading
measure, multi-document tabs, floating Visual/Source icons and a separate Info
door; the inspector uses Metadata/Outline/Info icons. Browser menus follow a
Windows-style File/Edit/View/Help row; Tauri uses native menus/window controls.
File, formatting and About actions remain available through menus/Info.

The revised browser suite has 18 cases across Chromium/Firefox/WebKit, adding
branding absence, menu keyboard access, formatting dispatch and About/inspector
access. Light/dark desktop, menu/inspector states and a 390 px phone view are
checked against the Mac layout reference. This is a web/native-host adaptation:
there are no fake Mac traffic lights in the browser, no cross-folder content
search, and no private native code or branding assets copied into the public app.

## Hosted validation checkpoint — 2026-12-10

All eight check runs pass at `8407f461b7884ee1546493e0b464269577b973e9`:
web checks, Rust checks, source scrub, browser end-to-end, WASM drift and
macOS/Windows/Linux packaging. See [the source PR](https://github.com/c65llc/sprigedit/pull/1).
The browser suite has 18 cases across Chromium, Firefox and WebKit, including
menu-row placement above workspace controls and tabs.

The official legacy web app stores scratch bodies in OPFS SQLite
`sprigedit.config`, metadata in its `edit_meta`/recents/sources tables, and
file/folder handles through a separate IndexedDB namespace. Dirty file-backed
text can exist only in the old app's memory. This app does not yet import that
state. Separate recovery/handle/cache namespaces avoid overwriting it but do
not provide migration. Deploying over the old origin requires a staged bridge,
verified backup/import and recovery of post-cutover edits during rollback.
