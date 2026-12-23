//! Web / Tauri-frontend binding (`feature = "wasm"`).
//!
//! Phase 0 only **compile-checks** these wrappers (mirroring `amicus-search`);
//! the `wasm-pack` → `@sprigedit/editor-wasm` packaging step is Phase 1.
//!
//! Build (Phase 1): `wasm-pack build crates/amicus-editor --features wasm --target web`.
//!
//! Typed boundary: every facade type derives `tsify_next::Tsify`, so these
//! functions return / accept plain objects (`Block[]`, `OffsetMap`,
//! `EditResult`, …) — no JSON strings — and wasm-pack emits the matching `.d.ts`.

// Binding-boundary lint (#1811): unwrap/expect are banned here — see the
// `disallowed-methods` list in clippy.toml. Map failures into the binding's
// typed error instead of panicking across the boundary.
#![deny(clippy::disallowed_methods)]

use wasm_bindgen::prelude::*;

use crate::HighlightClass;
use crate::{
    Block, BlockRender, BlockToggle, BlockToggleOpts, DocumentAnalysis, DocumentAnalysisOpts,
    EditResult, EvenLine, EvenLinesOpts, ExportDialect, ExportOpts, FenceBlock, FootnoteIndex,
    FormatOpts, FormatResult, Frontmatter, GfmTable, HeadingStyle, HighlightOpts, HighlightSpan,
    InlineMark, InsertTemplate, ListShift, MapOpts, MeasuredWord, OffsetMap, PpBlock, Range,
    RenderOpts, RichOpts, RichProjection, SegmentOpts, SelectionContext, SourceInkStyle,
    SourceIntensity, SourceRole, TableAlign, TaskListItem,
};

/// Result wrapper for [`segment`] — a typed object carrying the block list (a
/// bare `Vec<Block>` is not a wasm-bindgen return type).
#[derive(serde::Serialize, serde::Deserialize, tsify_next::Tsify)]
#[tsify(into_wasm_abi)]
pub struct SegmentResult {
    /// The document's blocks, in source order.
    pub blocks: Vec<Block>,
}

/// Split a document into blocks (see [`crate::segment`]).
#[wasm_bindgen(js_name = segment)]
pub fn segment(source: &str, opts: SegmentOpts) -> SegmentResult {
    SegmentResult {
        blocks: crate::segment(source, &opts),
    }
}

/// Parse a fenced block using the core's canonical delimiter grammar.
#[wasm_bindgen(js_name = parseFenceBlock)]
pub fn parse_fence_block(block_source: &str) -> Option<FenceBlock> {
    crate::parse_fence_block(block_source)
}

/// Replace a fenced block's language token while preserving its other bytes.
#[wasm_bindgen(js_name = setFenceLanguage)]
pub fn set_fence_language(block_source: &str, language: &str) -> Option<String> {
    crate::set_fence_language(block_source, language)
}

/// Return a fenced block's body with delimiter-adjacent line ending removed.
#[wasm_bindgen(js_name = fenceBody)]
pub fn fence_body(block_source: &str) -> Option<String> {
    crate::fence_body(block_source)
}

/// Build one coherent settled-document analysis snapshot.
#[wasm_bindgen(js_name = analyzeDocument)]
pub fn analyze_document(source: &str, opts: DocumentAnalysisOpts) -> DocumentAnalysis {
    crate::analyze_document(source, &opts)
}

/// Build the raw↔visual offset map (see [`crate::offset_map`]).
#[wasm_bindgen(js_name = offsetMap)]
pub fn offset_map(source: &str, opts: MapOpts) -> OffsetMap {
    crate::offset_map(source, &opts)
}

/// Translate a source offset to a visual offset (see [`crate::map_to_visual`]).
#[wasm_bindgen(js_name = mapToVisual)]
pub fn map_to_visual(map: OffsetMap, source_off: u32) -> u32 {
    crate::map_to_visual(&map, source_off)
}

/// Translate a visual offset to a source offset (see [`crate::map_to_source`]).
#[wasm_bindgen(js_name = mapToSource)]
pub fn map_to_source(map: OffsetMap, visual_off: u32) -> u32 {
    crate::map_to_source(&map, visual_off)
}

/// Toggle an inline mark over a range (see [`crate::toggle_inline`]).
#[wasm_bindgen(js_name = toggleInline)]
pub fn toggle_inline(source: &str, range: Range, mark: InlineMark) -> EditResult {
    crate::toggle_inline(source, range, mark)
}

/// Report the toolbar state for a selection (see [`crate::selection_context`]).
#[wasm_bindgen(js_name = selectionContext)]
pub fn selection_context(source: &str, range: Range) -> SelectionContext {
    crate::selection_context(source, range)
}

/// Toggle a block-level command over a range (see [`crate::toggle_block`]).
#[wasm_bindgen(js_name = toggleBlock)]
pub fn toggle_block(source: &str, range: Range, kind: BlockToggle) -> EditResult {
    crate::toggle_block(source, range, kind)
}

/// [`toggle_block`] with ambient options — the heading spelling it writes
/// (see [`crate::toggle_block_with`]).
#[wasm_bindgen(js_name = toggleBlockWith)]
pub fn toggle_block_with(
    source: &str,
    range: Range,
    kind: BlockToggle,
    opts: BlockToggleOpts,
) -> EditResult {
    crate::toggle_block_with(source, range, kind, &opts)
}

/// What ⏎ should do inside a list or quote (see [`crate::list_continuation`]).
#[wasm_bindgen(js_name = listContinuation)]
pub fn list_continuation(source: &str, range: Range) -> Option<EditResult> {
    crate::list_continuation(source, range)
}

/// Indent or outdent the list items under a selection (see
/// [`crate::shift_list_items`]).
#[wasm_bindgen(js_name = shiftListItems)]
pub fn shift_list_items(source: &str, range: Range, shift: ListShift) -> Option<EditResult> {
    crate::shift_list_items(source, range, shift)
}

/// The ⏎ repair for a horizontal rule (see [`crate::input_rule`]).
#[wasm_bindgen(js_name = inputRule)]
pub fn input_rule(source: &str, range: Range) -> Option<EditResult> {
    crate::input_rule(source, range)
}

/// The first keystroke into a blank document opens its title (see
/// [`crate::first_line_title`]).
#[wasm_bindgen(js_name = firstLineTitle)]
pub fn first_line_title(source: &str, range: Range, inserted: &str) -> Option<EditResult> {
    crate::first_line_title(source, range, inserted)
}

/// Keep a typed task label separated from its bare checkbox marker.
#[wasm_bindgen(js_name = taskMarkerSpace)]
pub fn task_marker_space(source: &str, range: Range, inserted: &str) -> Option<EditResult> {
    crate::task_marker_space(source, range, inserted)
}

/// The file-name stem a scratch document earns from its first line (see
/// [`crate::scratch_file_stem`]).
#[wasm_bindgen(js_name = scratchFileStem)]
pub fn scratch_file_stem(source: &str) -> Option<String> {
    crate::scratch_file_stem(source)
}

/// Splice an insertion template into a range (see [`crate::insert_template`]).
#[wasm_bindgen(js_name = insertTemplate)]
pub fn insert_template(source: &str, range: Range, template: InsertTemplate) -> EditResult {
    crate::insert_template(source, range, template)
}

/// Build the render model for an inactive block (see [`crate::render_model`]).
#[wasm_bindgen(js_name = renderModel)]
pub fn render_model(block_source: &str, opts: RenderOpts) -> BlockRender {
    crate::render_model(block_source, &opts)
}

/// Format a document into the canonical markdown style (see
/// [`crate::format_source`]). The result carries the formatted text plus the
/// original→formatted offset map; keep the caret stable with
/// `mapToVisual(result.map, caret)`.
#[wasm_bindgen(js_name = formatSource)]
pub fn format_source(source: &str, opts: FormatOpts) -> FormatResult {
    crate::format_source(source, &opts)
}

/// Rewrite every heading to one spelling (see [`crate::canonicalise_headings`]).
#[wasm_bindgen(js_name = canonicaliseHeadings)]
pub fn canonicalise_headings(source: &str, style: HeadingStyle) -> String {
    crate::canonicalise_headings(source, style)
}

/// Result wrapper for [`highlight_spans`] — a typed object carrying the span
/// list (a bare `Vec<HighlightSpan>` is not a wasm-bindgen return type).
#[derive(serde::Serialize, serde::Deserialize, tsify_next::Tsify)]
#[tsify(into_wasm_abi)]
pub struct HighlightResult {
    /// The classified spans, sorted and covering the whole source.
    pub spans: Vec<HighlightSpan>,
}

/// Classify source-mode highlight spans (see [`crate::highlight_spans`]).
#[wasm_bindgen(js_name = highlightSpans)]
pub fn highlight_spans(source: &str, opts: HighlightOpts) -> HighlightResult {
    HighlightResult {
        spans: crate::highlight_spans(source, &opts),
    }
}

/// The Source-ink role a highlight class plays (see [`crate::source_role`]).
#[wasm_bindgen(js_name = sourceRole)]
pub fn source_role(kind: HighlightClass) -> SourceRole {
    crate::source_role(kind)
}

/// The ink a role wears at an intensity, as Daylight token names (see
/// [`crate::source_ink`]).
#[wasm_bindgen(js_name = sourceInk)]
pub fn source_ink(role: SourceRole, intensity: SourceIntensity) -> SourceInkStyle {
    crate::source_ink(role, intensity)
}

/// One role's ink at both intensities — a row of [`SourceInkTable`].
#[derive(serde::Serialize, serde::Deserialize, tsify_next::Tsify)]
#[serde(rename_all = "camelCase")]
#[tsify(into_wasm_abi)]
pub struct SourceInkRow {
    /// The role.
    pub role: SourceRole,
    /// Its ink at FULL.
    pub full: SourceInkStyle,
    /// Its ink at QUIET.
    pub quiet: SourceInkStyle,
}

/// The whole Source-ink table, every role in declaration order — what a home
/// whose highlighter is not keyed on [`HighlightClass`] (the web's Lezer tree)
/// pins its own table against.
#[derive(serde::Serialize, serde::Deserialize, tsify_next::Tsify)]
#[tsify(into_wasm_abi)]
pub struct SourceInkTable {
    /// One row per role.
    pub rows: Vec<SourceInkRow>,
}

/// The Source-ink table at both intensities (see [`crate::source_ink`]).
#[wasm_bindgen(js_name = sourceInkTable)]
pub fn source_ink_table() -> SourceInkTable {
    SourceInkTable {
        rows: crate::source_roles()
            .into_iter()
            .map(|role| SourceInkRow {
                role,
                full: crate::source_ink(role, SourceIntensity::Full),
                quiet: crate::source_ink(role, SourceIntensity::Quiet),
            })
            .collect(),
    }
}

/// The document's whole footnote picture in one call — labels, references and
/// definitions (see [`crate::footnote_labels`]).
///
/// One call rather than three because a surface always wants all of it: the
/// labels feed [`RichOpts::footnote_labels`], the references drive the peek,
/// and the definitions draw the Notes region. Three crossings to build one view
/// would be three chances for them to disagree.
#[wasm_bindgen(js_name = footnoteIndex)]
pub fn footnote_index(source: &str) -> FootnoteIndex {
    crate::footnote_index(source)
}

/// The document's frontmatter as an ordered, span-carrying view, or `undefined`
/// when it has none (see [`crate::frontmatter`]).
#[wasm_bindgen(js_name = frontmatter)]
pub fn frontmatter(source: &str) -> Option<Frontmatter> {
    crate::frontmatter(source)
}

/// The document’s name (see [`crate::display_name`]) — frontmatter title, then
/// filename, then `Untitled` (029 · 1 · Rule 4).
#[wasm_bindgen(js_name = displayName)]
pub fn display_name(source: &str, file_name: Option<String>) -> String {
    crate::display_name(source, file_name.as_deref())
}

/// Build the seamless rich projection for one block (see
/// [`crate::rich_projection`]).
#[wasm_bindgen(js_name = richProjection)]
pub fn rich_projection(block_source: &str, opts: RichOpts) -> RichProjection {
    crate::rich_projection(block_source, &opts)
}

/// Result wrapper for [`fully_replaced_lines`] — a typed object carrying the
/// range list (a bare `Vec<Range>` is not a wasm-bindgen return type).
#[derive(serde::Serialize, serde::Deserialize, tsify_next::Tsify)]
#[tsify(into_wasm_abi)]
pub struct FullyReplacedLines {
    /// Block-relative source ranges, in source order.
    pub lines: Vec<Range>,
}

/// Lines a projection leaves with no real text (see [`crate::fully_replaced_lines`]).
#[wasm_bindgen(js_name = fullyReplacedLines)]
pub fn fully_replaced_lines(block_source: &str, projection: RichProjection) -> FullyReplacedLines {
    FullyReplacedLines {
        lines: crate::fully_replaced_lines(block_source, &projection),
    }
}

/// Map a block-source offset to its rich offset (see [`crate::source_to_rich`]).
#[wasm_bindgen(js_name = sourceToRich)]
pub fn source_to_rich(projection: RichProjection, source_off: u32) -> u32 {
    crate::source_to_rich(&projection, source_off)
}

/// Map a rich offset back to its block-source offset (see
/// [`crate::rich_to_source`]).
#[wasm_bindgen(js_name = richToSource)]
pub fn rich_to_source(projection: RichProjection, rich_off: u32) -> u32 {
    crate::rich_to_source(&projection, rich_off)
}

// --- GFM table model (#722) ---
//
// `Option<GfmTable>` crosses the wasm boundary as `GfmTable | undefined`; the
// `@sprigedit/editor` host adapter normalizes `undefined` → `null` to keep the
// `gfm-table.ts` signatures (which return `null`) stable for `@amicus/ui`.

/// Parse a block's source as a GFM table (see [`crate::parse_gfm_table`]).
#[wasm_bindgen(js_name = parseGfmTable)]
pub fn parse_gfm_table(source: &str) -> Option<GfmTable> {
    crate::parse_gfm_table(source)
}

/// Serialize a table to canonical GFM source (see [`crate::serialize_gfm_table`]).
#[wasm_bindgen(js_name = serializeGfmTable)]
pub fn serialize_gfm_table(table: GfmTable) -> String {
    crate::serialize_gfm_table(&table)
}

/// Terminal-style display width of `text` (see [`crate::table_display_width`]).
#[wasm_bindgen(js_name = tableDisplayWidth)]
pub fn table_display_width(text: &str) -> u32 {
    crate::table_display_width(text)
}

/// Normalize an in-flight cell edit (see [`crate::table_normalize_cell_text`]).
#[wasm_bindgen(js_name = tableNormalizeCellText)]
pub fn table_normalize_cell_text(text: &str) -> String {
    crate::table_normalize_cell_text(text)
}

/// Replace one cell's text (see [`crate::table_set_cell`]).
#[wasm_bindgen(js_name = tableSetCell)]
pub fn table_set_cell(table: GfmTable, row: i32, col: i32, text: &str) -> Option<GfmTable> {
    crate::table_set_cell(&table, row, col, text)
}

/// Insert an empty body row at `index` (see [`crate::table_insert_row`]).
#[wasm_bindgen(js_name = tableInsertRow)]
pub fn table_insert_row(table: GfmTable, index: i32) -> Option<GfmTable> {
    crate::table_insert_row(&table, index)
}

/// Delete the body row at `index` (see [`crate::table_delete_row`]).
#[wasm_bindgen(js_name = tableDeleteRow)]
pub fn table_delete_row(table: GfmTable, index: i32) -> Option<GfmTable> {
    crate::table_delete_row(&table, index)
}

/// Insert an empty column at `index` (see [`crate::table_insert_column`]).
#[wasm_bindgen(js_name = tableInsertColumn)]
pub fn table_insert_column(table: GfmTable, index: i32) -> Option<GfmTable> {
    crate::table_insert_column(&table, index)
}

/// Delete the column at `index` (see [`crate::table_delete_column`]).
#[wasm_bindgen(js_name = tableDeleteColumn)]
pub fn table_delete_column(table: GfmTable, index: i32) -> Option<GfmTable> {
    crate::table_delete_column(&table, index)
}

/// Set one column's alignment (see [`crate::table_set_column_align`]).
#[wasm_bindgen(js_name = tableSetColumnAlign)]
pub fn table_set_column_align(table: GfmTable, index: i32, align: TableAlign) -> Option<GfmTable> {
    crate::table_set_column_align(&table, index, align)
}

/// Move a body row from `from` to `to` (see [`crate::table_move_row`]).
#[wasm_bindgen(js_name = tableMoveRow)]
pub fn table_move_row(table: GfmTable, from: i32, to: i32) -> Option<GfmTable> {
    crate::table_move_row(&table, from, to)
}

/// Move a column from `from` to `to` (see [`crate::table_move_column`]).
#[wasm_bindgen(js_name = tableMoveColumn)]
pub fn table_move_column(table: GfmTable, from: i32, to: i32) -> Option<GfmTable> {
    crate::table_move_column(&table, from, to)
}

// --- Export-to-dialect (#1631/#1633, B5) ---

/// Serialize a document into a target dialect (see
/// [`crate::export_to_dialect`]).
#[wasm_bindgen(js_name = exportToDialect)]
pub fn export_to_dialect(source: &str, dialect: ExportDialect, opts: ExportOpts) -> String {
    crate::export_to_dialect(source, dialect, &opts)
}

// --- GFM task-list model (#689, unified in #1127) ---

/// Result wrapper for [`parse_task_list`] — `items` is `null` when the block is
/// not a task list (a bare `Option<Vec<TaskListItem>>` is not a wasm-bindgen
/// return type). The thin `task-list.ts` bridge unwraps it to `TaskListItem[] | null`.
#[derive(serde::Serialize, serde::Deserialize, tsify_next::Tsify)]
#[tsify(into_wasm_abi)]
pub struct TaskListResult {
    /// The parsed items, or `null` when the block is not a task list.
    pub items: Option<Vec<TaskListItem>>,
}

/// Whether `line` is a GFM task-list line (see [`crate::is_task_line`]).
#[wasm_bindgen(js_name = isTaskLine)]
pub fn is_task_line(line: &str) -> bool {
    crate::is_task_line(line)
}

/// Parse a block source as a GFM task list (see [`crate::parse_task_list`]).
#[wasm_bindgen(js_name = parseTaskList)]
pub fn parse_task_list(source: &str) -> TaskListResult {
    TaskListResult {
        items: crate::parse_task_list(source),
    }
}

/// Toggle the `index`-th task line's checkbox (see [`crate::toggle_task_line`]).
#[wasm_bindgen(js_name = toggleTaskLine)]
pub fn toggle_task_line(source: &str, index: i32) -> String {
    crate::toggle_task_line(source, index)
}

// --- pp-block typed fences (B3, #1625) ---
//
// `Option<PpBlock>` crosses the wasm boundary as `PpBlock | undefined` (the
// `parseGfmTable` convention); the wiki-side consumer normalizes to `null`.

/// Parse a block's source as a `pp-block` typed fence (see
/// [`crate::parse_pp_block`]). `undefined` for a non-pp-block AND for a
/// malformed one — the surface renders a plain code fence, never an error.
#[wasm_bindgen(js_name = parsePpBlock)]
pub fn parse_pp_block(block_source: &str) -> Option<PpBlock> {
    crate::parse_pp_block(block_source)
}

/// The markdown degrade for a `pp-block` source (see
/// [`crate::pp_block_fallback`]) — the B5 export contract (#1635).
#[wasm_bindgen(js_name = ppBlockFallback)]
pub fn pp_block_fallback(block_source: &str) -> Option<String> {
    crate::pp_block_fallback(block_source)
}

/// A paragraph's words for [`even_lines`] (a bare `Vec` is not a wasm-bindgen
/// parameter type).
#[derive(serde::Serialize, serde::Deserialize, tsify_next::Tsify)]
#[tsify(from_wasm_abi)]
pub struct MeasuredParagraph {
    /// The words, in order.
    pub words: Vec<MeasuredWord>,
}

/// Result wrapper for [`even_lines`].
#[derive(serde::Serialize, serde::Deserialize, tsify_next::Tsify)]
#[tsify(into_wasm_abi)]
pub struct EvenLinesResult {
    /// The lines, in order; empty when nothing could be set.
    pub lines: Vec<EvenLine>,
}

/// Break a paragraph into evenly ending lines (see [`crate::even_lines`]).
#[wasm_bindgen(js_name = evenLines)]
pub fn even_lines(paragraph: MeasuredParagraph, opts: EvenLinesOpts) -> EvenLinesResult {
    EvenLinesResult {
        lines: crate::even_lines(&paragraph.words, &opts),
    }
}

// ── Per-binding smoke tests (#314) ────────────────────────────────────────────
// NOT the correctness suite — that's the per-module unit tests + the editor golden
// vectors. These prove the wasm-bindgen *binding surface*: that the #308
// vocabulary crosses the boundary as the binding declares it — the tsify `Tsify`
// records (`Range`/`OffsetMap`/`EditResult`/`BlockRender`/`RichProjection`/
// `GfmTable`/`FormatResult`/`SelectionContext` + the wrapper records
// `SegmentResult`/`HighlightResult`/`TaskListResult` that box a `Vec`/`Option`
// the bare wasm-bindgen ABI can't return), the tsify enums
// (`InlineMark`/`BlockToggle`/`InsertTemplate`/`TableAlign`/`BlockKind`), and the
// `Option`/scalar params — and that every `#[wasm_bindgen]` function is callable.
// They run on the host under `cargo test -p amicus-editor --features wasm`
// (wasm-bindgen compiles for the host target; these exports are pure Rust over
// `crate::` internals, so they run without a JS runtime). The generated `.js`/
// `.d.ts` glue is exercised by `@sprigedit/editor`'s host-adapter parity tests; the
// committed-artifact drift gate in CI proves the glue rebuilds.
#[cfg(test)]
#[allow(clippy::disallowed_methods)] // tests may unwrap
mod tests {
    use super::*;

    #[test]
    fn even_lines_boxes_the_line_list() {
        let words = ["one", "two"].map(|text| MeasuredWord {
            text: text.to_owned(),
            width: 24.0,
            space_after: 4.0,
        });
        let opts = EvenLinesOpts {
            measure: 300.0,
            em: 16.0,
            level: crate::LineEvenness::Natural,
        };
        let set = even_lines(
            MeasuredParagraph {
                words: words.to_vec(),
            },
            opts,
        );
        assert_eq!((set.lines[0].start, set.lines[0].end), (0, 2));
    }

    #[test]
    fn source_ink_exports_marshal_the_role_ink_and_table() {
        // `sourceRole` / `sourceInk` take and return the payload-free enums and
        // the `SourceInkStyle` record; `sourceInkTable` boxes every role's row at
        // both intensities (what the web's generated table is written from).
        assert_eq!(source_role(HighlightClass::BoldContent), SourceRole::Bold);
        let table = source_ink_table();
        assert_eq!(table.rows.len(), crate::source_roles().len());
        for row in &table.rows {
            assert_eq!(row.full, source_ink(row.role, SourceIntensity::Full));
            assert_eq!(row.quiet, source_ink(row.role, SourceIntensity::Quiet));
        }
    }

    #[test]
    fn segment_and_offset_map_marshal_their_records() {
        // `SegmentResult` boxes the `Vec<Block>` (Block carries the `Range` record +
        // the `BlockKind` enum).
        let seg = segment("# Heading\n\npara", SegmentOpts::default());
        assert_eq!(seg.blocks.len(), 2);
        assert!(matches!(seg.blocks[0].kind, crate::BlockKind::Heading));
        // `OffsetMap` + the offset-map translators (`Range`/`Segment` records,
        // `u32` scalars).
        let map = offset_map("**bold**", MapOpts::default());
        assert!(!map.segments.is_empty());
        let _ = map_to_visual(map.clone(), 0);
        let _ = map_to_source(map, 0);
    }

    #[test]
    fn inline_and_block_edit_exports_marshal_the_enums() {
        // `toggleInline` takes the `Range` record + the `InlineMark` enum, returns
        // the `EditResult` record.
        let res = toggle_inline("word", Range { start: 0, end: 4 }, InlineMark::Bold);
        assert!(res.new_source.contains("**"));
        // `selectionContext` → the `SelectionContext` record.
        let ctx = selection_context("**bold**", Range { start: 2, end: 6 });
        let _ = ctx; // shape marshals; contents covered by selection.rs tests
                     // `toggleBlock` takes the `BlockToggle` enum.
        let blk = toggle_block("line", Range { start: 0, end: 4 }, BlockToggle::Heading1);
        assert!(blk.new_source.starts_with("# "));
        // `insertTemplate` takes the `InsertTemplate` enum.
        let tmpl = insert_template(
            "",
            Range { start: 0, end: 0 },
            InsertTemplate::HorizontalRule,
        );
        assert!(tmpl.new_source.contains("---"));
    }

    #[test]
    fn return_key_and_reveal_exports_marshal_their_records() {
        // `inputRule` → `Option<EditResult>`: Some for an absorbed break…
        let repaired = input_rule("para\n---", Range { start: 8, end: 8 })
            .expect("an absorbed thematic break is repaired");
        assert_eq!(repaired.new_source, "para\n\n---\n");
        // …and None is a real answer the boundary has to carry.
        assert!(input_rule("just prose", Range { start: 10, end: 10 }).is_none());
        // `fullyReplacedLines` boxes the `Vec<Range>` (a bare Vec is not a
        // wasm-bindgen return type) over the projection record.
        let proj = rich_projection("> ", RichOpts::default());
        assert_eq!(fully_replaced_lines("> ", proj).lines.len(), 1);
        let proj = rich_projection("> q", RichOpts::default());
        assert!(fully_replaced_lines("> q", proj).lines.is_empty());
    }

    #[test]
    fn render_format_and_highlight_marshal_their_records() {
        // `renderModel` → the `BlockRender` record (with `Option<u32>` level).
        let render = render_model("## Sub", RenderOpts::default());
        assert!(matches!(render.kind, crate::BlockKind::Heading));
        assert_eq!(render.level, Some(2));
        // `formatSource` → the `FormatResult` record (text + an `OffsetMap`).
        let fmt = format_source("para   \n", FormatOpts::default());
        assert!(!fmt.new_source.contains("   \n")); // trailing whitespace trimmed
        assert!(!fmt.map.segments.is_empty()); // the original→formatted map crosses
                                               // `highlightSpans` → the `HighlightResult` wrapper over `Vec<HighlightSpan>`.
        let hl = highlight_spans("# H\ntext", HighlightOpts::default());
        assert!(!hl.spans.is_empty());
    }

    #[test]
    fn rich_projection_exports_marshal_the_record() {
        // `richProjection` → the `RichProjection` record; the offset translators
        // take it back with `u32` offsets.
        let proj = rich_projection("**bold**", RichOpts::default());
        let _ = source_to_rich(proj.clone(), 0);
        let _ = rich_to_source(proj, 0);
    }

    #[test]
    fn gfm_table_exports_marshal_the_optional_record() {
        // `parseGfmTable` → `Option<GfmTable>`; `serializeGfmTable` back to source.
        let src = "| a | b |\n| --- | --- |\n| 1 | 2 |";
        let table = parse_gfm_table(src).expect("a recognized GFM table");
        assert_eq!(table.align.len(), 2);
        let round = serialize_gfm_table(table.clone());
        assert!(round.contains("a") && round.contains("b"));
        // The mutators return `Option<GfmTable>` (None on an out-of-range index).
        // Index 0 is the header row; a body row inserts at >= 1.
        let with_row = table_insert_row(table.clone(), 1).expect("insert at a valid index");
        assert!(table_set_cell(with_row, 0, 0, "x").is_some());
        assert!(table_insert_row(table.clone(), 0).is_none()); // out of range → None
        let realigned =
            table_set_column_align(table.clone(), 0, TableAlign::Center).expect("realign col 0");
        assert_eq!(realigned.align[0], TableAlign::Center);
        // Scalar helpers.
        assert!(table_display_width("ab") >= 2);
        assert_eq!(table_normalize_cell_text("a\nb"), "a b");
        // A non-table source is `None`, not an error.
        assert!(parse_gfm_table("just prose").is_none());
    }

    #[test]
    fn pp_block_exports_marshal_the_optional_record() {
        // `parsePpBlock` → `Option<PpBlock>` (the record carries the enum, the
        // nested item/row records, the `Option<String>` fields, and `fallback`).
        let src = "```pp-block type=callout variant=warning\nHeads up.\n```";
        let block = parse_pp_block(src).expect("a recognized pp-block");
        assert!(matches!(block.kind, crate::PpBlockKind::Callout));
        assert_eq!(block.variant.as_deref(), Some("warning"));
        assert_eq!(block.fallback, "> Heads up.");
        assert_eq!(pp_block_fallback(src).as_deref(), Some("> Heads up."));
        // A malformed pp-block and a plain fence are both `None`, not errors.
        assert!(parse_pp_block("```pp-block type=nope\nx\n```").is_none());
        assert!(pp_block_fallback("```rust\nx\n```").is_none());
    }

    #[test]
    fn export_to_dialect_marshals_the_opts_record() {
        // `exportToDialect` takes the `ExportDialect` enum + the `ExportOpts`
        // tsify record (nested `WikilinkTarget`/`ImageMapping` records, the
        // `ImageExportMode`/`SoftBreakPolicy` enums, an optional title).
        let opts = ExportOpts {
            wikilinks: vec![crate::WikilinkTarget {
                id: "id1".into(),
                path: "p.md".into(),
                title: "P".into(),
            }],
            ..ExportOpts::default()
        };
        assert_eq!(
            export_to_dialect("See [[id1]].", ExportDialect::Gfm, opts),
            "See [P](p.md)."
        );
        assert_eq!(
            export_to_dialect("a ~~b~~", ExportDialect::CommonMark, ExportOpts::default()),
            "a <del>b</del>"
        );
        assert_eq!(
            export_to_dialect("hello", ExportDialect::Html, ExportOpts::default()),
            "<p>hello</p>"
        );
    }

    #[test]
    fn task_list_exports_marshal_the_wrapper() {
        assert!(is_task_line("- [ ] todo"));
        assert!(!is_task_line("- plain bullet"));
        // `TaskListResult` boxes the `Option<Vec<TaskListItem>>`.
        let parsed = parse_task_list("- [ ] a\n- [x] b");
        let items = parsed.items.expect("a recognized task list");
        assert_eq!(items.len(), 2);
        // Toggling flips the checkbox char.
        let toggled = toggle_task_line("- [ ] a", 0);
        assert!(toggled.contains("[x]"));
        // A non-task block → `None`.
        assert!(parse_task_list("plain paragraph").items.is_none());
    }
}

/// Canonicalise headings and return the conversion's code-point position map.
#[wasm_bindgen]
pub fn canonicalise_headings_mapped(source: &str, style: HeadingStyle) -> FormatResult {
    crate::canonicalise_headings_mapped(source, style)
}

#[cfg(test)]
mod fence_binding_tests {
    use super::*;

    #[test]
    fn fence_exports_keep_typed_record_and_optional_mutation_contract() {
        let source = "````rust,ignore\n💡\n`````";
        let Some(parsed) = parse_fence_block(source) else {
            panic!("fence record");
        };
        assert_eq!(parsed.delimiter_len, 4);
        assert_eq!(parsed.language, "rust");
        assert_eq!(fence_body(source).as_deref(), Some("💡"));
        assert_eq!(
            set_fence_language(source, "swift").as_deref(),
            Some("````swift,ignore\n💡\n`````")
        );
        let analysis = analyze_document(
            "---\nmath: inline\n---\n\n# H[^a]\n\n[^a]: note",
            DocumentAnalysisOpts::default(),
        );
        assert!(analysis.grammar.inline_math);
        assert_eq!(analysis.footnotes.labels, ["a"]);
        assert_eq!(analysis.outline.heading_count, 1);
    }
}
