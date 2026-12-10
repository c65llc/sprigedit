# Sprig Edit standalone

The same Preact application runs in a browser and in a locally bundled Tauri 2
host. It uses this repository's shared editor; it imports no private app code.

## Run and build

From the repository root, use the pinned Node and pnpm versions:

```sh
pnpm install --frozen-lockfile
pnpm -F sprig-edit dev             # http://127.0.0.1:1420
pnpm -F sprig-edit build           # static output in apps/edit/dist
pnpm -F sprig-edit preview
pnpm -F sprig-edit desktop dev
pnpm -F sprig-edit desktop build   # release packages for the current OS
```

The committed WASM is used as-is. Rust and the platform's Tauri prerequisites
are needed for desktop builds: [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).
The desktop Rust workspace and lockfile live under `src-tauri` separately from
the shared editor workspace. `src-tauri/target` and generated schemas are ignored.
The public icon is neutral and can be replaced in a separately branded build.

## Editing and files

Visual/Source, formatting, tables, code, math, sandboxed Mermaid, document tabs,
folder browsing, document find, Outline, YAML metadata and Info work locally.
The workspace follows the native Mac layout: a Browse/Recent file rail, a
left-anchored 736 px reading column, tabs only when more than one document is
open, and floating icon-only Visual/Source controls. The separate Info door
leaves while the tabbed inspector is open. Sidebar filtering searches file names,
not document contents. Recent lists the files opened in this session.

The browser has a compact document title bar and Windows-style File/Edit/View/Help
menus, without OS window buttons or a top-left brand label. Tauri retains the
OS's title bar, window controls and native menus. Its title follows the active
file. Formatting remains in the editor's contextual toolbar and the Edit menu.
The narrower layout exposes Files and Inspector through their toggles.
Appearance follows the system by default and can be changed in Info.

Browsers with file pickers can open/save files and folders. Other browsers use
import and download. A requested download is never presented as an acknowledged
write to disk. The browser may not preserve the original filename or extension
unless its download settings allow it. Relative raster images resolve after
opening the document's folder; remote images do not load. Paste/drop or the
shared editor's image insertion controls can embed images as data URLs.

Every change synchronously stores recovery buffers on this origin/device;
quota failures are surfaced. Do not clear site data before exporting unsaved
work. Browser file handles are kept in IndexedDB and reconnected only when
permission is still granted. Otherwise recovered documents need Save as or
reopening. Desktop recovery retains text, but deliberately requires reopening
or Save as after a restart to regrant filesystem access. Document content is
never sent to a server. Markdown/assets remain portable between standalone and
polished native apps; their settings/session databases are separate.

Save checks the disk content against the last acknowledged version. External
changes produce an error and leave edits recoverable; use Save as to preserve
both versions. Desktop saves use a synced temporary file and atomic replacement.
This is best-effort conflict detection, not a cross-process file lock. Source
buffers are limited to 8 MB; folder enumeration is limited to 2,000 documents.
Symlinks are not traversed while browsing folders. Images cannot escape the
approved folder, and SVG images are excluded. Local Markdown links can be opened
from the folder rail; external HTTP(S)/email links use the system browser/mail app.

The service worker preloads the full app, including lazy assets and diagram
runtime, for offline use. Updates wait until old app windows close. Its own
cache names are separate from legacy app caches; it does not delete old user data.

## Verification

```sh
pnpm -F sprig-edit run ci
pnpm -F sprig-edit test:e2e  # Chromium, Firefox and WebKit; production build
cargo test --locked --manifest-path apps/edit/src-tauri/Cargo.toml
cargo clippy --locked --manifest-path apps/edit/src-tauri/Cargo.toml --all-targets -- -D warnings
```

The browser suite covers editing/recovery, metadata, fallback import/download,
external-change refusal, offline reload and sandboxed diagrams/math. Native tests
cover atomic replacement, Unicode, file grants, external changes and symlink
replacement. Hosted desktop CI builds unsigned packages on macOS/Windows/Linux;
those builds do not substitute for interactive installed-app acceptance.

## Deployment and distribution

The app builds with no C65 secrets and can be served as static `dist/` output.
For Cloudflare, set your own account and domains in `wrangler.toml`, then run
`wrangler deploy` from this directory after building. The checked-in official
routes are `app.sprigedit.com` and `next.sprigedit.com`; the existing Worker names
`edit`/`edit-next` are retained. Official deployment remains controlled by Amicus
and its qualified, pinned-source release workflow. No deployment is performed by
this implementation. A custom domain is configured, not evidence of a live cutover.

The owner confirmed there are no legacy users. Official web cutover is a clean
standalone launch: no legacy database, draft, handle or session migration bridge
is required. Validate normal preview/promotion, service-worker replacement and
rollback to a known-good standalone artifact. The app uses its own recovery
namespace and does not import the old private web app's data format.

Standalone desktop uses `com.c65.sprigedit.open` and the product name
**Sprig Edit Open**, distinct from the polished native products. No updater or
signing secrets are included. Official downloads require protected signing,
notarization, source-tag/checksum publication and target-specific acceptance.
Polished App Store desktop and mobile source, signing and store release pipelines
stay in `amicus-platform`. Publishing repository visibility and the unfinished
CLA/trademark process remain separate from building the app.

## Hosted web analytics and privacy

Our hosted web app uses Cloudflare Web Analytics for traffic and performance,
not document contents, filenames, keystrokes or editor command tracking. About
links to the bundled [web privacy disclosure](public/privacy.html). The browser
CSP permits Cloudflare's automatically injected beacon script; its metrics go
to the same-origin `/cdn-cgi/rum` endpoint. No analytics token or manual beacon
is bundled in this repository. Configure automatic injection on your own host
if desired, and disclose it in your own policy. Avoid duplicate manual snippets.

The Tauri window retains its separate restrictive CSP and receives no hosted
Cloudflare injection. This change adds no analytics to the desktop app.
