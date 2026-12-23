# amicus-editor

The **Phase-0 tracer bullet** for ADR 0014
(_cross-platform editor_). A pure, stateless text-analysis core — text (+
positions, + explicit ambient params) in, plain values out, no I/O and no
document state. Its job is to prove the **editor facade shape**: that a coarse,
value-typed interface can drive a dual-mode (source + WYSIWYG) editing surface
**without a core call per keystroke**, before any editing UI is built.

This is the contract Phase 1 (the web surface) and ADR 0015 (the mobile webview
bridge) code against.

## The facade

All offsets are **character** offsets (`u32`), never bytes.

| Function                             | Purpose                                                                                   | Called by the surface on…  |
| ------------------------------------ | ----------------------------------------------------------------------------------------- | -------------------------- |
| `segment(source, opts)`              | Split a document into blocks (`heading`/`para`/`list`/`code`/`table`) with source ranges. | settle (idle debounce)     |
| `offset_map(source, opts)`           | Build the raw↔visual span table (the StyledBuffer port).                                  | cursor/selection movement  |
| `map_to_visual` / `map_to_source`    | Translate offsets across that map.                                                        | cursor/selection movement  |
| `toggle_inline(source, range, mark)` | The exact text mutation for a bold/italic/strike command.                                 | an explicit format command |
| `toggle_block(source, range, kind)`  | The exact text mutation for a heading/list/quote/fence command (see below).               | an explicit format command |
| `selection_context(source, range)`   | Everything the floating toolbar renders its state from (see below).                       | selection change           |
| `render_model(block_source, opts)`   | What an inactive block hands its renderer (kind + visual text).                           | a block (re)render         |
| `highlight_spans(source)`            | Source-mode syntax classification covering every character (see below).                   | settle, in source mode     |
| `format_source(source, opts)`        | Canonical markdown auto-format + a caret-stability offset map (see below, #629).          | an explicit format command |

A **plain insert/delete is local to the surface** — it never calls the core.
That is the property `tests/session.rs` proves.

## Layout

```
src/lib.rs        facade types + toggle_inline + the public entry points
src/blocks.rs     block segmentation (line-based) + the shared line/fence helpers
src/selection.rs  selection_context — the floating toolbar's state (the Trellis ToolbarState port, #467)
src/block_toggle.rs toggle_block — heading/list/quote/fence mutations (the Trellis formatting.rs port, #467)
src/offset_map.rs the raw↔visual span table + render_model (visual projection)
src/format.rs     format_source — the canonical markdown source formatter (#629)
src/emphasis.rs   the formatter's inline _→* emphasis-marker normalization (CommonMark delimiter algorithm + self-check)
src/highlight.rs  source-mode syntax classification (the TrellisEdit source_spans port, ADR 0016 decision 2)
src/session.rs    the DocumentSession seam (load/apply/snapshot) — plain text now, Loro-ready (ADR 0014 decision 4)
src/wasm.rs       web / Tauri-frontend binding   (feature = "wasm", wasm-bindgen) — packaged as @sprigedit/editor-wasm
src/ffi.rs        Apple + Android binding        (feature = "ffi",  UniFFI)       — compile-check only (codegen Phase 3)
tests/vectors.json  language-neutral golden vectors — the cross-platform contract
tests/golden.rs     replays vectors.json (segment / offset_map round-trip / toggle_inline / selection_context / toggle_block / highlight_spans / format_source)
tests/format_property.rs  the formatter's property suite: render-equivalence + idempotence vs a reference renderer (pulldown-cmark, dev-only) over the vectors, a curated corpus, and a seeded fuzzer
tests/session.rs    the "no per-keystroke round trip" proof
```

## Selection context + block toggles (`selection_context` / `toggle_block`, #467)

The floating toolbar's brain (ADR 0016 decision 2): `selection_context` is what
the toolbar renders its state from; `toggle_block` is the exact mutation a
block-level button applies. Both are ports of the Trellis feature bar
(`format_toolbar.rs` detection semantics, `formatting.rs` block mutations).

`selection_context(source, range) → SelectionContext` reports:

- **Active inline marks** — `bold`, `italic`, `strike`, `inlineCode`, `inLink`.
  A mark is active when the selection is _inside_ or _exactly bracketed by_ the
  mark's delimiters (detection rides on the `highlight_spans` classification,
  so the toolbar always agrees with source-mode coloring). `***x***` is bold
  **and** italic (the Trellis `BoldItalic` rule).
- **Block context** — `headingLevel` (0–6, 0 = none), `inBlockQuote`,
  `inCodeFence`, `listKind` (`none`/`bullet`/`ordered`/`task`; an addition over
  Trellis, which had no list context). Line rules are shared with `blocks.rs`,
  so classification agrees with `segment`.

**Multi-line selections take the START line's block context** — the Trellis
convention: a selection from a heading into a paragraph reports the heading.
Inline marks are evaluated over the whole selection (no inline mark spans a
newline, so a multi-line selection reports none active).

`toggle_block(source, range, kind) → EditResult` (`kind` ∈ `heading1`–`heading6`,
`bulletList`, `orderedList`, `taskList`, `quote`, `codeFence`):

- **Heading** — replaces/inserts/removes the `#` prefix on the selection's
  **start line** (the Trellis single-line semantics); toggling the level the
  line already has clears it.
- **Bullet / ordered / task** — converts every selected non-blank line;
  ordered lists renumber `1..n`; toggling the kind the lines already have
  removes the markers; mixed or other-kind selections convert to the requested
  kind (markers replaced, never stacked).
- **Quote** — all selected lines quoted → remove `> ` everywhere, else add it
  to the lines that lack it (blank lines included, as in Trellis).
- **Code fence** — wraps the selected lines in ` ``` ` fences; a
  selection covering a complete fenced block (fence lines included) **or**
  exactly a fenced block's content unwraps it.
- **Fence safety** — inside an existing fence, heading/list/quote commands are
  no-ops (source unchanged, same selection): fence content is inert, exactly as
  `segment` treats it. The toolbar disables those buttons via
  `selection_context.inCodeFence`, but the core is safe regardless.

The returned selection covers the **same logical content shifted through each
line's marker delta** (the `toggle_inline` exactness; golden-vector pinned) —
an offset inside a removed marker clamps to just after the new one.

Deliberate divergences from the Trellis original (`lattice-makepad`
`formatting.rs` / `format_toolbar.rs`):

- **Exact selection mapping** — Trellis returns whole-line selections (and a
  collapsed caret for headings); the parity checklist requires the
  content-exact mapping above.
- **Blank lines are skipped by list toggles** — Trellis formats per block and
  never sees blank lines; a document-level toggle must not produce `- `.
  (Quote keeps the Trellis behavior: blanks become `> `.)
- **Fence rules are `segment`-aligned and safe** — fence detection uses the
  symmetric `blocks.rs::is_fence` rule (Trellis required a bare ``` to close);
  commands no-op rather than corrupt fences; content-exact selections unwrap
  (Trellis would nest a new fence there).
- **`1)` ordered markers and `*`/`+` bullets** are recognized and stripped
  (matching `blocks.rs` list detection; Trellis knew only `1.` and `-`).
- **Heading detection is `blocks.rs`'s** — column 0, space-or-EOL after the
  hashes (Trellis trimmed leading whitespace and required the space).

## Source-mode highlighting (`highlight_spans`, #471)

`highlight_spans(source) → Vec<HighlightSpan>` classifies **every character** of
the source for source-mode syntax coloring (ADR 0016 decision 2 — the TrellisEdit
`source_spans` algorithm). Each span is `{ range, kind, heading_level? }`:
classification only, no colors or fonts — each surface maps a `HighlightClass`
to its own theme. The result is sorted by start, non-overlapping, and its total
length equals the source's char count (golden-vector enforced).

**Span taxonomy** (`HighlightClass`):

| Group    | Classes                                                                                                   |
| -------- | --------------------------------------------------------------------------------------------------------- |
| Headings | `headingMarker`, `headingText` (the span carries `headingLevel` 1–6)                                      |
| Emphasis | `boldDelimiter`/`boldContent`, `italicDelimiter`/`italicContent`, `strikeDelimiter`/`strikeContent`       |
| Links    | `linkBracket` (`[`, `](`, `)`), `linkText`, `linkUrl`                                                     |
| Code     | `inlineCodeDelimiter`, `codeFence` (fence line incl. language tag), `codeContent` (fenced **and** inline) |
| Blocks   | `quoteMarker`/`quoteText`, `listMarker`, `horizontalRule`                                                 |
| Tables   | `tablePipe`, `tableSeparator`, `tableHeaderCell`, `tableCell`                                             |
| Fallback | `bodyText` (plain prose, gaps, and newlines outside fenced content)                                       |

`headingLevel` rides on the span record rather than as an enum payload — the
crate keeps its cross-binding enums payload-free (the `BlockRender::level`
convention) so the same types serialize cheaply over wasm (tsify) and UniFFI.

**Divergence rule (ADR 0016 decision 2):** native surfaces (TextKit 2, Compose)
must style source mode from `highlight_spans` output exclusively — no
surface-local markdown tokenizer. The **web surface may keep CM6's highlighter**
as long as observable classification matches the core's; converging it onto core
spans is allowed but not required. The classification contract is pinned by the
`highlightSpans` golden vectors, replayed on Rust (`tests/golden.rs`) and on the
wasm binding (`packages/editor/src/golden.test.ts`).

Deliberate divergences from the Trellis original (`lattice-makepad`
`styled_buffer/source_spans.rs`):

- **Char offsets, not bytes** — the crate-wide offset convention.
- **No language-aware code highlighting** — fenced content is a single
  `codeContent` span (Trellis's `lattice_syntax`/`CodeSyntax` path is out of
  scope; a surface that wants language coloring layers it on top).
- **`strikeContent` exists** — Trellis leaves `~~…~~` content as body text,
  which would leave a native surface unable to tell which text to strike.
- **Heading detection matches `blocks.rs`** — 1–6 `#` followed by a space _or
  end of line_ (Trellis requires the space), so source-mode classification
  agrees with block segmentation.

## The canonical formatter (`format_source`, #629)

`format_source(source, opts) → { newSource, map }` rewrites a document into the
canonical markdown style and returns an **original→formatted** [`OffsetMap`] so
the surface keeps the caret stable: `map_to_visual(result.map, caret)` is the
caret's new position (visible runs are verbatim-copied characters; rewritten
spans map a caret inside them to the replacement start). Only an explicit
format command — or the format-on-mode-switch setting — calls it, so ADR 0014
exact-preservation is untouched otherwise.

**Canonical style:** `-` bullets · ATX headings at column 0 with a single
space after the hashes and no closing hash run · exactly one blank line
between blocks (runs collapsed; a blank inserted at heading/fence boundaries) ·
GFM table pipes padded and aligned (char-count widths) · `*`/`**` emphasis
markers (`_em_` → `*em*`, `__strong__` → `**strong**`, `___x___` → `***x***`) ·
trailing whitespace stripped per line (a REAL hard break becomes `\`) · a
single trailing newline. Fenced-code, indented-code, inline-code and raw-HTML
content is byte-for-byte untouched.

**The safety rule — semantics-preserving by construction.** The formatter is
line-based like the rest of the crate, so every normalization is applied only
where the line-based reading is provably the CommonMark reading and anything
ambiguous is preserved byte-for-byte. Two laws are property-tested against a
reference CommonMark+GFM renderer (pulldown-cmark, a dev-dependency only) over
the golden vectors, a curated adversarial corpus, and a seeded fuzz corpus
(`tests/format_property.rs`; development soak: 20 seeds × 40k documents):

1. `render(format(x)) == render(x)` — the rendered output never changes
2. `format(format(x)) == format(x)` — formatting is idempotent

**Deliberately preserved (not normalized), and why:**

- **Setext headings** — converting to ATX is structure-rewriting for no
  rendering gain.
- **Mixed-marker bullet runs** (`- a` next to `* b`) — a marker change splits
  lists, so rewriting would MERGE adjacent lists (uniform runs do rewrite).
- **List indentation / nesting, and any marker at ≥4 columns** — relative
  indentation decides item-content vs indented-code; re-indenting is risky.
- **Ordered-marker style** (`1)` stays `1)`; no renumbering).
- **Blockquote interiors** — only inert trailing whitespace is stripped; a
  possible hard break inside a quote is kept verbatim.
- **List regions containing fence-looking lines** — fence extents inside items
  are container-relative; the whole region is preserved.
- **Tables that would have to interrupt a paragraph**, and text in a table's
  row shadow (pipe-less lines directly after a table) — renderers diverge on
  both, so those bytes (and their `_` emphasis) are left alone.
- **Hard breaks whose reality is renderer-divergent** (e.g. before an ordered
  item not numbered 1 inside a list, before a possible table header) — kept
  verbatim rather than stripped or escaped.
- A document ending inside code/raw-HTML **without a final newline** keeps the
  missing newline — appending one would change the code's bytes.
- **Column-width padding counts chars**, not display width (CJK/emoji cells
  align by char count — the crate-wide offset discipline).

The conversion engine for emphasis (`src/emphasis.rs`) runs the CommonMark
delimiter algorithm (flanking + rule-of-three + bracket balance), converts only
fully-and-exclusively matched `_` pairs outside code spans / links / autolinks /
URL-ish tokens, then re-runs the algorithm on the converted text and requires
**identical pairing geometry** — a converted run that would merge with a
neighbouring `*` run and re-pair differently (`*a*_b_` → `*a**b*` parses as ONE
emphasis) is rejected and left as `_`.

## How each platform consumes it

| Platform                 | Mechanism    | Status (Phase 0)                                                                                              |
| ------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------- |
| **Rust / Tauri backend** | plain `rlib` | live — `cargo test -p amicus-editor`                                                                          |
| **Web / Tauri frontend** | wasm-bindgen | packaged as `@sprigedit/editor-wasm` (committed, drift-checked in CI); the web surface consumes it in Phase 1 |
| **Apple (Swift)**        | UniFFI       | wrappers compile-check; codegen lands with the native surface                                                 |
| **Android (Kotlin)**     | UniFFI       | wrappers compile-check; codegen lands with the native surface                                                 |

## The conformance contract

`tests/vectors.json` is the single source of truth for core behaviour. The Rust
suite replays it (`cargo test`); every later binding (wasm, UniFFI) and every
surface replays the **same file** and asserts identical output — the ADR 0012
"shared test suite" mechanism. `offset_map` round-trips losslessly
(`map_to_source ∘ map_to_visual == id`) on every **visible** source offset (the
positions a caret occupies in Visual mode); offsets inside a collapsed delimiter
map to the delimiter's visual position by design.

## Deliberately out of scope (Phase 0)

- **Loro + persistence wiring** — the `DocumentSession` seam exists
  (`src/session.rs`: `load` / `apply` / `snapshot`, with the in-memory
  `PlainTextSession` impl), but the Loro-backed impl and the storage round-trip
  that persists a `Snapshot` land with ADR 0013 / the driving surface. The seam's
  contract (opaque, self-describing snapshot bytes; char-range splice edits) is
  fixed so that swap touches no editing surface.
- **The web surface, native surfaces, and the mobile webview** — Phases 1–3.
  (The `@sprigedit/editor-wasm` package is consumed by `@sprigedit/editor`.)

## Open questions carried into Phase 1

- Offset-map representation (span table vs. delimiter list) — what serializes
  cheapest across wasm/UniFFI.
- How much structure `render_model` returns before rendering leaks into the core.
- Undo grouping — core hints vs. wholly the surface's concern.
- `segment` incrementality for large documents.
