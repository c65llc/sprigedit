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

- macOS arm64 debug packaged-app smoke passes on 2026-12-10 after the CSP
  startup fix described below. Windows/Linux installed-app interaction, broader
  native acceptance and signed/optimized release qualification remain unrun.
- Hosted macOS `.app`, Windows NSIS and Linux deb package jobs pass at
  `8407f461b7884ee1546493e0b464269577b973e9`. Target-specific installed-app
  interactive acceptance remains unrun; packaging is not runtime certification.
- macOS release optimization, signing/notarization and Windows signing are unrun.
- Official web deployment wiring and preview/promotion/artifact rollback
  validation remain open. The owner confirmed there are no legacy users;
  legacy data migration, a bridge and backward data compatibility are not
  release requirements.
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

The owner confirmed on 2026-12-10 that there are no legacy users. The official
web app can launch with the standalone storage model; no import of old
OPFS/SQLite records or browser handles is required. The earlier migration-bridge
proposal is removed from scope. Validate ordinary deployment rollback,
service-worker/asset replacement and recovery for new standalone users.

## Packaged macOS UI retry — 2026-12-10

Computer-use automation recovered after resetting its runtime. A fresh launch
of the packaged app reproduced: "Sprig Edit could not start ... Load failed."
The desktop CSP's `connect-src` allowed IPC but omitted same-origin fetches.
Adding `'self'` allows the bundled WASM fetch; a fresh packaged launch then
renders the editor. No remote network destination was added.

Tested content: parent `fd2ed847263ca94e5ae3051b8a75c1394a4c8cb7` plus this
CSP change. Rebuilt with `pnpm -F sprig-edit desktop build --debug --bundles app`
and quit/relaunched the exact generated bundle on macOS arm64. Through native
UI automation, PASS:

- Native New, Open, Save As and ordinary Save; independently read the saved
  fixture from disk to confirm its contents.
- Source/Visual switching, Find (one matching result), Outline/Info inspector
  and About with the embedded source revision.
- Quit/relaunch preserves an unsaved marker. Reopening the disk copy retains
  that recovered tab separately and does not overwrite its text.
- After externally modifying the disposable fixture, Save reports an external
  change, keeps the unsaved editor text and leaves the disk change intact
  (verified by independent disk read).

The only file modified for the interaction tests was a disposable Markdown
fixture in the system temporary directory. This smoke does not certify folder
permissions, OS file associations, diagrams/assets, every menu command,
Windows/Linux interaction, or production signing/notarization.

## Shared sidebar-control and tab row — 2026-12-10

The owner requested the sidebar control and tabs on one row, with tabs tied to
the editor column. The row now shares sidebar/inspector width variables with
the workspace; collapsing the sidebar reclaims that space. Browser menus stay
above it; Tauri retains native title/menu bars. Single-document title behavior
and narrow-layout horizontal tab scrolling remain.

PASS: `pnpm -F sprig-edit run ci`, 18 cases from
`pnpm -F sprig-edit test:e2e` across Chromium/Firefox/WebKit, and
`pnpm -F sprig-edit desktop build --debug --bundles app`. The browser chrome
case verifies menu ordering, tab/sidebar-control vertical centers, editor-column
alignment, sidebar collapse and absence of document overflow at 900 and 390 px.
The Browser plugin is unavailable; production-build Playwright was used.
Light/dark desktop, collapsed-sidebar and phone screenshots were inspected.

The freshly rebuilt macOS arm64 package was quit/relaunched and inspected with
native UI automation: the shared row renders, sidebar collapse/expand works,
and selecting a tab changes its document and native title. Broader native and
Windows/Linux interaction/signing acceptance remain separate gates.

## Hosted analytics and disclosure — 2026-12-10

The owner requested Cloudflare traffic/performance analytics. Web CSP now
permits the automatically injected Cloudflare beacon script; same-origin
`/cdn-cgi/rum` was already allowed. No manual token/snippet is added. About
links to a bundled privacy page, which is precached for offline reading.
`/mermaid-frame.html` uses `no-transform` so automatic analytics injection
cannot enter the sandboxed diagram frame. The Tauri CSP is unchanged and its
bundled app receives no Cloudflare injection.

PASS: standalone CI, all 21 Chromium/Firefox/WebKit cases, and macOS debug
packaging. Added browser coverage opens the Privacy page and verifies that a
simulated official beacon can post while an unrelated script remains blocked.
Live collection and payload inspection are recorded in Amicus's deployment
record after rollout; these local cases alone do not establish ingestion.
