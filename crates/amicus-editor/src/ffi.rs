//! Apple (Swift) + Android (Kotlin) binding via UniFFI (`feature = "ffi"`).
//!
//! UniFFI proc-macro mode (no `.udl`): the facade types derive `uniffi::Record` /
//! `uniffi::Enum` in `lib.rs`, `setup_scaffolding!()` is called there, and the
//! functions below are `#[uniffi::export]`ed. Phase 0 verifies these **compile**
//! under `--features ffi`; UniFFI codegen + on-device smoke tests land with the
//! native surfaces (ADR 0014 Phase 3).
//!
//! ```sh
//! cargo build -p amicus-editor --features ffi --release
//! uniffi-bindgen generate \
//!   --library target/release/libamicus_editor.dylib --language swift --out-dir bindings/swift
//! ```

// Binding-boundary lint (#1811): unwrap/expect are banned here — see the
// `disallowed-methods` list in clippy.toml. Map failures into the binding's
// typed error instead of panicking across the boundary.
#![deny(clippy::disallowed_methods)]

use crate::HighlightClass;
use crate::{
    Block, BlockRender, BlockToggle, BlockToggleOpts, DocumentAnalysis, DocumentAnalysisOpts,
    EditResult, EvenLine, EvenLinesOpts, ExportDialect, ExportOpts, FenceBlock, FootnoteDefinition,
    FootnoteIndex, FootnoteReference, FormatOpts, FormatResult, Frontmatter, GfmTable,
    HeadingStyle, HighlightOpts, HighlightSpan, HistoryStep, InlineMark, InsertTemplate, ListShift,
    MapOpts, MeasuredWord, OffsetMap, PpBlock, Range, RecordOutcome, RenderOpts, RichOpts,
    RichProjection, SegmentOpts, SelectionContext, SourceInkStyle, SourceIntensity, SourceRole,
    TableAlign, TaskListItem,
};

/// Split a document into blocks (see [`crate::segment`]).
#[uniffi::export]
pub fn segment(source: String, opts: SegmentOpts) -> Vec<Block> {
    crate::segment(&source, &opts)
}

/// Parse a fenced block using the core's canonical delimiter grammar.
#[uniffi::export]
pub fn parse_fence_block(block_source: String) -> Option<FenceBlock> {
    crate::parse_fence_block(&block_source)
}

/// Replace a fenced block's language token while preserving its other bytes.
#[uniffi::export]
pub fn set_fence_language(block_source: String, language: String) -> Option<String> {
    crate::set_fence_language(&block_source, &language)
}

/// Return a fenced block's body with delimiter-adjacent line ending removed.
#[uniffi::export]
pub fn fence_body(block_source: String) -> Option<String> {
    crate::fence_body(&block_source)
}

/// Build one coherent settled-document analysis snapshot.
#[uniffi::export]
pub fn analyze_document(source: String, opts: DocumentAnalysisOpts) -> DocumentAnalysis {
    crate::analyze_document(&source, &opts)
}

/// Build the raw↔visual offset map (see [`crate::offset_map`]).
#[uniffi::export]
pub fn offset_map(source: String, opts: MapOpts) -> OffsetMap {
    crate::offset_map(&source, &opts)
}

/// Translate a source offset to a visual offset (see [`crate::map_to_visual`]).
#[uniffi::export]
pub fn map_to_visual(map: OffsetMap, source_off: u32) -> u32 {
    crate::map_to_visual(&map, source_off)
}

/// Translate a visual offset to a source offset (see [`crate::map_to_source`]).
#[uniffi::export]
pub fn map_to_source(map: OffsetMap, visual_off: u32) -> u32 {
    crate::map_to_source(&map, visual_off)
}

/// An opaque, by-reference handle around one [`OffsetMap`] (#1438).
///
/// The bare `map_to_visual`/`map_to_source` exports take the map BY VALUE: every
/// caret/selection translation re-lowers the whole `segments: Vec<Segment>` into
/// a `RustBuffer`, ships it across the FFI, and Rust re-deserializes it — all to
/// translate one integer. A native surface that maps many offsets against the
/// SAME block map (the projection editor's per-caret + per-selection-edge
/// mapping) instead builds ONE handle per block and calls the methods below: the
/// map crosses the boundary exactly once (at construction), then each
/// translation passes only the opaque pointer + a `u32`. The handle is immutable
/// and `Send + Sync` (an `Arc<OffsetMap>`), so it is freely shared/cached.
#[derive(uniffi::Object)]
pub struct OffsetMapHandle {
    map: std::sync::Arc<OffsetMap>,
}

#[uniffi::export]
impl OffsetMapHandle {
    /// Wrap an [`OffsetMap`] for repeated by-reference translation. The map is
    /// lowered across the FFI ONCE here; subsequent `map_to_*` calls carry only
    /// the opaque handle.
    #[uniffi::constructor]
    pub fn new(map: OffsetMap) -> std::sync::Arc<Self> {
        std::sync::Arc::new(Self {
            map: std::sync::Arc::new(map),
        })
    }

    /// Translate a source offset to a visual offset — `map_to_visual` without
    /// re-marshaling the map.
    pub fn map_to_visual(&self, source_off: u32) -> u32 {
        crate::map_to_visual(&self.map, source_off)
    }

    /// Translate a visual offset to a source offset — `map_to_source` without
    /// re-marshaling the map.
    pub fn map_to_source(&self, visual_off: u32) -> u32 {
        crate::map_to_source(&self.map, visual_off)
    }
}

/// Toggle an inline mark over a range (see [`crate::toggle_inline`]).
#[uniffi::export]
pub fn toggle_inline(source: String, range: Range, mark: InlineMark) -> EditResult {
    crate::toggle_inline(&source, range, mark)
}

/// Report the toolbar state for a selection (see [`crate::selection_context`]).
#[uniffi::export]
pub fn selection_context(source: String, range: Range) -> SelectionContext {
    crate::selection_context(&source, range)
}

/// Toggle a block-level command over a range (see [`crate::toggle_block`]).
#[uniffi::export]
pub fn toggle_block(source: String, range: Range, kind: BlockToggle) -> EditResult {
    crate::toggle_block(&source, range, kind)
}

/// [`toggle_block`] with ambient options — the heading spelling it writes
/// (see [`crate::toggle_block_with`]).
#[uniffi::export]
pub fn toggle_block_with(
    source: String,
    range: Range,
    kind: BlockToggle,
    opts: BlockToggleOpts,
) -> EditResult {
    crate::toggle_block_with(&source, range, kind, &opts)
}

/// What ⏎ should do inside a list or quote (see [`crate::list_continuation`]).
#[uniffi::export]
pub fn list_continuation(source: String, range: Range) -> Option<EditResult> {
    crate::list_continuation(&source, range)
}

/// Indent or outdent the list items under a selection (see
/// [`crate::shift_list_items`]).
#[uniffi::export]
pub fn shift_list_items(source: String, range: Range, shift: ListShift) -> Option<EditResult> {
    crate::shift_list_items(&source, range, shift)
}

/// The ⏎ repair for a horizontal rule (see [`crate::input_rule`]).
#[uniffi::export]
pub fn input_rule(source: String, range: Range) -> Option<EditResult> {
    crate::input_rule(&source, range)
}

/// The first keystroke into a blank document opens its title (see
/// [`crate::first_line_title`]).
#[uniffi::export]
pub fn first_line_title(source: String, range: Range, inserted: String) -> Option<EditResult> {
    crate::first_line_title(&source, range, &inserted)
}

/// Keep a bare task marker intact when typing its label (see [`crate::task_marker_space`]).
#[uniffi::export]
pub fn task_marker_space(source: String, range: Range, inserted: String) -> Option<EditResult> {
    crate::task_marker_space(&source, range, &inserted)
}

/// The file-name stem a scratch document earns from its first line (see
/// [`crate::scratch_file_stem`]).
#[uniffi::export]
pub fn scratch_file_stem(source: String) -> Option<String> {
    crate::scratch_file_stem(&source)
}

/// Splice an insertion template into a range (see [`crate::insert_template`]).
#[uniffi::export]
pub fn insert_template(source: String, range: Range, template: InsertTemplate) -> EditResult {
    crate::insert_template(&source, range, template)
}

/// Build the render model for an inactive block (see [`crate::render_model`]).
#[uniffi::export]
pub fn render_model(block_source: String, opts: RenderOpts) -> BlockRender {
    crate::render_model(&block_source, &opts)
}

/// Classify source-mode highlight spans (see [`crate::highlight_spans`]).
#[uniffi::export]
pub fn highlight_spans(source: String, opts: HighlightOpts) -> Vec<HighlightSpan> {
    crate::highlight_spans(&source, &opts)
}

/// The Source-ink role a highlight class plays (see [`crate::source_role`]).
#[uniffi::export]
pub fn source_role(kind: HighlightClass) -> SourceRole {
    crate::source_role(kind)
}

/// The ink a role wears at an intensity, as Daylight token names (see
/// [`crate::source_ink`]).
#[uniffi::export]
pub fn source_ink(role: SourceRole, intensity: SourceIntensity) -> SourceInkStyle {
    crate::source_ink(role, intensity)
}

/// Every highlight class, in declaration order (see [`crate::highlight_classes`]).
#[uniffi::export]
pub fn highlight_classes() -> Vec<HighlightClass> {
    crate::highlight_classes()
}

/// Every Source-ink role, in declaration order (see [`crate::source_roles`]).
#[uniffi::export]
pub fn source_roles() -> Vec<SourceRole> {
    crate::source_roles()
}

/// Every footnote label in document order (see [`crate::footnote_labels`]).
#[uniffi::export]
pub fn footnote_labels(source: String) -> Vec<String> {
    crate::footnote_labels(&source)
}

/// Every footnote reference with its ordinal (see [`crate::footnote_references`]).
#[uniffi::export]
pub fn footnote_references(source: String) -> Vec<FootnoteReference> {
    crate::footnote_references(&source)
}

/// Every footnote definition in file order (see [`crate::footnote_definitions`]).
#[uniffi::export]
pub fn footnote_definitions(source: String) -> Vec<FootnoteDefinition> {
    crate::footnote_definitions(&source)
}

/// Build the whole footnote index in one pass.
#[uniffi::export]
pub fn footnote_index(source: String) -> FootnoteIndex {
    crate::footnote_index(&source)
}

/// The document's frontmatter as an ordered view (see [`crate::frontmatter`]).
#[uniffi::export]
pub fn frontmatter(source: String) -> Option<Frontmatter> {
    crate::frontmatter(&source)
}

/// The document’s name (see [`crate::display_name`]) — frontmatter title, then
/// filename, then `Untitled`. Every native shell binds its chrome to this rather
/// than deciding for itself (029 · 1 · Rule 4).
#[uniffi::export]
pub fn display_name(source: String, file_name: Option<String>) -> String {
    crate::display_name(&source, file_name.as_deref())
}

/// Build the seamless rich projection for one block (see
/// [`crate::rich_projection`]).
#[uniffi::export]
pub fn rich_projection(block_source: String, opts: RichOpts) -> RichProjection {
    crate::rich_projection(&block_source, &opts)
}

/// Lines a projection leaves with no real text (see [`crate::fully_replaced_lines`]).
#[uniffi::export]
pub fn fully_replaced_lines(block_source: String, projection: RichProjection) -> Vec<Range> {
    crate::fully_replaced_lines(&block_source, &projection)
}

/// Map a block-source offset to its rich offset (see [`crate::source_to_rich`]).
#[uniffi::export]
pub fn source_to_rich(projection: RichProjection, source_off: u32) -> u32 {
    crate::source_to_rich(&projection, source_off)
}

/// Map a rich offset back to its block-source offset (see
/// [`crate::rich_to_source`]).
#[uniffi::export]
pub fn rich_to_source(projection: RichProjection, rich_off: u32) -> u32 {
    crate::rich_to_source(&projection, rich_off)
}

/// Format a document into the canonical markdown style (see
/// [`crate::format_source`]). Keep the caret stable with
/// `map_to_visual(result.map, caret)`.
#[uniffi::export]
pub fn format_source(source: String, opts: FormatOpts) -> FormatResult {
    crate::format_source(&source, &opts)
}

/// Rewrite every heading to one spelling (see [`crate::canonicalise_headings`]).
#[uniffi::export]
pub fn canonicalise_headings(source: String, style: HeadingStyle) -> String {
    crate::canonicalise_headings(&source, style)
}

// --- GFM table model (#722) ---
//
// `Option<GfmTable>` crosses UniFFI as a Swift `GfmTable?` / Kotlin `GfmTable?`,
// matching the former Swift `GfmTable?` returns; the native surface drops the
// hand-written copy and calls these.

/// Parse a block's source as a GFM table (see [`crate::parse_gfm_table`]).
#[uniffi::export]
pub fn parse_gfm_table(source: String) -> Option<GfmTable> {
    crate::parse_gfm_table(&source)
}

/// Serialize a table to canonical GFM source (see [`crate::serialize_gfm_table`]).
#[uniffi::export]
pub fn serialize_gfm_table(table: GfmTable) -> String {
    crate::serialize_gfm_table(&table)
}

/// Terminal-style display width of `text` (see [`crate::table_display_width`]).
#[uniffi::export]
pub fn table_display_width(text: String) -> u32 {
    crate::table_display_width(&text)
}

/// Normalize an in-flight cell edit (see [`crate::table_normalize_cell_text`]).
#[uniffi::export]
pub fn table_normalize_cell_text(text: String) -> String {
    crate::table_normalize_cell_text(&text)
}

/// Replace one cell's text (see [`crate::table_set_cell`]).
#[uniffi::export]
pub fn table_set_cell(table: GfmTable, row: i32, col: i32, text: String) -> Option<GfmTable> {
    crate::table_set_cell(&table, row, col, &text)
}

/// Insert an empty body row at `index` (see [`crate::table_insert_row`]).
#[uniffi::export]
pub fn table_insert_row(table: GfmTable, index: i32) -> Option<GfmTable> {
    crate::table_insert_row(&table, index)
}

/// Delete the body row at `index` (see [`crate::table_delete_row`]).
#[uniffi::export]
pub fn table_delete_row(table: GfmTable, index: i32) -> Option<GfmTable> {
    crate::table_delete_row(&table, index)
}

/// Insert an empty column at `index` (see [`crate::table_insert_column`]).
#[uniffi::export]
pub fn table_insert_column(table: GfmTable, index: i32) -> Option<GfmTable> {
    crate::table_insert_column(&table, index)
}

/// Delete the column at `index` (see [`crate::table_delete_column`]).
#[uniffi::export]
pub fn table_delete_column(table: GfmTable, index: i32) -> Option<GfmTable> {
    crate::table_delete_column(&table, index)
}

/// Set one column's alignment (see [`crate::table_set_column_align`]).
#[uniffi::export]
pub fn table_set_column_align(table: GfmTable, index: i32, align: TableAlign) -> Option<GfmTable> {
    crate::table_set_column_align(&table, index, align)
}

/// Move a body row from `from` to `to` (see [`crate::table_move_row`]).
#[uniffi::export]
pub fn table_move_row(table: GfmTable, from: i32, to: i32) -> Option<GfmTable> {
    crate::table_move_row(&table, from, to)
}

/// Move a column from `from` to `to` (see [`crate::table_move_column`]).
#[uniffi::export]
pub fn table_move_column(table: GfmTable, from: i32, to: i32) -> Option<GfmTable> {
    crate::table_move_column(&table, from, to)
}

// --- Export-to-dialect (#1631/#1633, B5) ---

/// Serialize a document into a target dialect (see
/// [`crate::export_to_dialect`]).
#[uniffi::export]
pub fn export_to_dialect(source: String, dialect: ExportDialect, opts: ExportOpts) -> String {
    crate::export_to_dialect(&source, dialect, &opts)
}

// --- GFM task-list model (#689, unified in #1127) ---

/// Whether `line` is a GFM task-list line (see [`crate::is_task_line`]).
#[uniffi::export]
pub fn is_task_line(line: String) -> bool {
    crate::is_task_line(&line)
}

/// Parse a block source as a GFM task list, or `None` (see
/// [`crate::parse_task_list`]).
#[uniffi::export]
pub fn parse_task_list(source: String) -> Option<Vec<TaskListItem>> {
    crate::parse_task_list(&source)
}

/// Toggle the `index`-th task line's checkbox (see [`crate::toggle_task_line`]).
#[uniffi::export]
pub fn toggle_task_line(source: String, index: i32) -> String {
    crate::toggle_task_line(&source, index)
}

// --- pp-block typed fences (B3, #1625) ---
//
// `Option<PpBlock>` crosses UniFFI as a Swift `PpBlock?` / Kotlin `PpBlock?`
// (the `parse_gfm_table` convention). The native Wiki shell's `WikiBlock.swift`
// (#1628) drives its typed rendering from this one grammar authority; every
// other native surface simply never calls it (Edit inertness by omission).

/// `source` with its HTML comments removed (see
/// [`crate::strip_html_comments`]) — for a native read view that renders a
/// paragraph's raw inline markdown rather than its rich projection (#3212).
#[uniffi::export]
pub fn strip_html_comments(source: String) -> String {
    crate::strip_html_comments(&source)
}

/// Parse a block's source as a `pp-block` typed fence (see
/// [`crate::parse_pp_block`]). `nil`/`null` for a non-pp-block AND for a
/// malformed one — the surface renders a plain code fence, never an error.
#[uniffi::export]
pub fn parse_pp_block(block_source: String) -> Option<PpBlock> {
    crate::parse_pp_block(&block_source)
}

/// The markdown degrade for a `pp-block` source (see
/// [`crate::pp_block_fallback`]) — the B5 export contract (#1635).
#[uniffi::export]
pub fn pp_block_fallback(block_source: String) -> Option<String> {
    crate::pp_block_fallback(&block_source)
}

// ── Per-binding smoke tests (#314) ────────────────────────────────────────────
// NOT the correctness suite — that's the per-module unit tests + the editor golden
// vectors. These prove the UniFFI *binding surface*: that every shape in the #308
// vocabulary marshals across the `#[uniffi::export]` boundary — the
// `uniffi::Record`s (`Range`/`OffsetMap`/`EditResult`/`BlockRender`/
// `RichProjection`/`GfmTable`/`FormatResult`/`SelectionContext`/`Block`), the
// `uniffi::Enum`s (`InlineMark`/`BlockToggle`/`InsertTemplate`/`TableAlign`/
// `BlockKind`), and the `Vec`/`Option`/scalar params/returns (UniFFI marshals a
// bare `Vec`/`Option`, unlike wasm-bindgen, so there are no wrapper records here)
// — and each function is callable end-to-end. They run on the host under `cargo
// test -p amicus-editor --features ffi`. The generated Swift/Kotlin bindings are
// exercised by the native apps' own harnesses, which `cargo
// test` can't reach (no foreign runtime). `ffi.rs` is excluded from the coverage
// floor, so these need not be exhaustive.
#[cfg(test)]
#[allow(clippy::disallowed_methods)] // tests may unwrap
mod tests {
    use super::*;

    #[test]
    fn source_ink_exports_marshal_the_role_and_ink_enums() {
        // `highlight_classes` / `source_roles` box the whole lists; every class
        // reaches a role and every role has an ink at both intensities (#2816).
        let classes = highlight_classes();
        assert_eq!(classes, crate::highlight_classes());
        let roles = source_roles();
        assert_eq!(roles, crate::source_roles());
        for kind in classes {
            assert!(roles.contains(&source_role(kind)));
        }
        for role in roles {
            for intensity in [SourceIntensity::Full, SourceIntensity::Quiet] {
                assert_eq!(
                    source_ink(role, intensity),
                    crate::source_ink(role, intensity)
                );
            }
        }
        assert_eq!(source_role(HighlightClass::BoldContent), SourceRole::Bold);
    }

    #[test]
    fn segment_and_offset_map_marshal_their_records() {
        // `segment` returns a bare `Vec<Block>` (Block = the `Range` record + the
        // `BlockKind` enum).
        let blocks = segment("# Heading\n\npara".into(), SegmentOpts::default());
        assert_eq!(blocks.len(), 2);
        assert!(matches!(blocks[0].kind, crate::BlockKind::Heading));
        // `offset_map` → the `OffsetMap` record; the translators take `u32` scalars.
        let map = offset_map("**bold**".into(), MapOpts::default());
        assert!(!map.segments.is_empty());
        let _ = map_to_visual(map.clone(), 0);
        let _ = map_to_source(map.clone(), 0);
        // The opaque handle (#1438) translates by reference — the map crosses
        // once, then each call carries only the pointer + a scalar.
        let handle = OffsetMapHandle::new(map.clone());
        assert_eq!(handle.map_to_visual(0), map_to_visual(map.clone(), 0));
        assert_eq!(handle.map_to_source(0), map_to_source(map, 0));
    }

    #[test]
    fn inline_and_block_edit_exports_marshal_the_enums() {
        // `toggle_inline` takes the `Range` record + the `InlineMark` enum, returns
        // the `EditResult` record.
        let res = toggle_inline("word".into(), Range { start: 0, end: 4 }, InlineMark::Bold);
        assert!(res.new_source.contains("**"));
        // `selection_context` → the `SelectionContext` record.
        let _ = selection_context("**bold**".into(), Range { start: 2, end: 6 });
        // `toggle_block` takes the `BlockToggle` enum.
        let blk = toggle_block(
            "line".into(),
            Range { start: 0, end: 4 },
            BlockToggle::Heading1,
        );
        assert!(blk.new_source.starts_with("# "));
        // `insert_template` takes the `InsertTemplate` enum.
        let tmpl = insert_template(
            "".into(),
            Range { start: 0, end: 0 },
            InsertTemplate::HorizontalRule,
        );
        assert!(tmpl.new_source.contains("---"));
    }

    #[test]
    fn render_format_and_highlight_marshal_their_records() {
        // `render_model` → the `BlockRender` record (with `Option<u32>` level).
        let render = render_model("## Sub".into(), RenderOpts::default());
        assert!(matches!(render.kind, crate::BlockKind::Heading));
        assert_eq!(render.level, Some(2));
        // `format_source` → the `FormatResult` record (text + an `OffsetMap`).
        let fmt = format_source("para   \n".into(), FormatOpts::default());
        assert!(!fmt.new_source.contains("   \n")); // trailing whitespace trimmed
                                                    // `highlight_spans` → a bare `Vec<HighlightSpan>`.
        let spans = highlight_spans("# H\ntext".into(), HighlightOpts::default());
        assert!(!spans.is_empty());
    }

    #[test]
    fn rich_projection_exports_marshal_the_record() {
        let proj = rich_projection("**bold**".into(), RichOpts::default());
        let _ = source_to_rich(proj.clone(), 0);
        let _ = rich_to_source(proj, 0);
    }

    #[test]
    fn return_key_and_reveal_exports_marshal_their_records() {
        // `input_rule` → `Option<EditResult>`: Some for an absorbed break…
        let repaired = input_rule("para\n---".into(), Range { start: 8, end: 8 })
            .expect("an absorbed thematic break is repaired");
        assert_eq!(repaired.new_source, "para\n\n---\n");
        // …and None is a real answer the boundary has to carry.
        assert!(input_rule("just prose".into(), Range { start: 10, end: 10 }).is_none());
        // `fully_replaced_lines` → a bare `Vec<Range>` over the projection record.
        let proj = rich_projection("> ".into(), RichOpts::default());
        assert_eq!(fully_replaced_lines("> ".into(), proj).len(), 1);
        let proj = rich_projection("> q".into(), RichOpts::default());
        assert!(fully_replaced_lines("> q".into(), proj).is_empty());
    }

    #[test]
    fn gfm_table_exports_marshal_the_optional_record() {
        let src = "| a | b |\n| --- | --- |\n| 1 | 2 |";
        let table = parse_gfm_table(src.into()).expect("a recognized GFM table");
        assert_eq!(table.align.len(), 2);
        let round = serialize_gfm_table(table.clone());
        assert!(round.contains("a") && round.contains("b"));
        // The mutators return `Option<GfmTable>` (None on an out-of-range index).
        let with_row = table_insert_row(table.clone(), 1).expect("insert at a valid index");
        assert!(table_set_cell(with_row, 0, 0, "x".into()).is_some());
        assert!(table_insert_row(table.clone(), 0).is_none()); // header row → None
        let realigned =
            table_set_column_align(table.clone(), 0, TableAlign::Center).expect("realign col 0");
        assert_eq!(realigned.align[0], TableAlign::Center);
        // Scalar helpers.
        assert!(table_display_width("ab".into()) >= 2);
        assert_eq!(table_normalize_cell_text("a\nb".into()), "a b");
        // A non-table source is `None`, not an error.
        assert!(parse_gfm_table("just prose".into()).is_none());
    }

    #[test]
    fn pp_block_exports_marshal_the_optional_record() {
        let src = "```pp-block type=checklist\nLaunch\n- [ ] a\n- [x] b\n```";
        let block = parse_pp_block(src.into()).expect("a recognized pp-block");
        assert!(matches!(block.kind, crate::PpBlockKind::Checklist));
        assert_eq!(block.title.as_deref(), Some("Launch"));
        assert_eq!(block.items.len(), 2);
        assert!(block.items[1].done);
        assert_eq!(
            pp_block_fallback(src.into()).as_deref(),
            Some(block.fallback.as_str())
        );
        // Malformed / non-pp-block → None, never an error.
        assert!(parse_pp_block("```pp-block type=nope\nx\n```".into()).is_none());
        assert!(parse_pp_block("plain prose".into()).is_none());
    }

    #[test]
    fn export_to_dialect_marshals_the_opts_record() {
        // `export_to_dialect` takes the `ExportDialect` enum + the `ExportOpts`
        // record (with its nested `Vec<WikilinkTarget>` / `Vec<ImageMapping>`
        // records, the `ImageExportMode`/`SoftBreakPolicy` enums, and an
        // `Option<String>` title).
        let opts = ExportOpts {
            wikilinks: vec![crate::WikilinkTarget {
                id: "id1".into(),
                path: "p.md".into(),
                title: "P".into(),
            }],
            ..ExportOpts::default()
        };
        let gfm = export_to_dialect("See [[id1]].".into(), ExportDialect::Gfm, opts.clone());
        assert_eq!(gfm, "See [P](p.md).");
        let html = export_to_dialect(
            "hello".into(),
            ExportDialect::Html,
            ExportOpts {
                standalone: true,
                title: Some("T".into()),
                ..ExportOpts::default()
            },
        );
        assert!(html.contains("<title>T</title>"));
        let cm = export_to_dialect(
            "a ~~b~~".into(),
            ExportDialect::CommonMark,
            ExportOpts::default(),
        );
        assert_eq!(cm, "a <del>b</del>");
    }

    #[test]
    fn task_list_exports_marshal_the_optional_vec() {
        assert!(is_task_line("- [ ] todo".into()));
        assert!(!is_task_line("- plain bullet".into()));
        // `parse_task_list` → `Option<Vec<TaskListItem>>` (a bare optional vec).
        let items = parse_task_list("- [ ] a\n- [x] b".into()).expect("a recognized task list");
        assert_eq!(items.len(), 2);
        let toggled = toggle_task_line("- [ ] a".into(), 0);
        assert!(toggled.contains("[x]"));
        assert!(parse_task_list("plain paragraph".into()).is_none());
    }
}

/// Document-scoped undo history (#2078) — one handle per open document; the
/// shell records every SOURCE splice here and drives undo/redo against it, so
/// history survives block traversal / re-projection (see [`crate::DocumentHistory`]).
/// Interior-locked so the handle is `Send + Sync` across the FFI.
#[derive(uniffi::Object)]
pub struct DocumentHistoryHandle {
    inner: std::sync::Mutex<crate::DocumentHistory>,
}

#[uniffi::export]
impl DocumentHistoryHandle {
    /// Open a history over the document's current source.
    #[uniffi::constructor]
    pub fn new(text: String) -> std::sync::Arc<Self> {
        std::sync::Arc::new(Self {
            inner: std::sync::Mutex::new(crate::DocumentHistory::new(&text)),
        })
    }

    /// Reset to a fresh baseline (document load / mode switch).
    pub fn reset(&self, text: String) {
        if let Ok(mut h) = self.inner.lock() {
            h.reset(&text);
        }
    }

    /// Record a user splice (UTF-16 offsets). See
    /// [`crate::DocumentHistory::record_splice`].
    pub fn record_splice(&self, start_utf16: u32, len_utf16: u32, insert: String) -> RecordOutcome {
        match self.inner.lock() {
            Ok(mut h) => h.record_splice(start_utf16, len_utf16, &insert),
            Err(_) => RecordOutcome {
                merged: false,
                undo_groups: 0,
                text_len_utf16: 0,
            },
        }
    }

    /// Record a whole-document replacement, diffed to its minimal splice. See
    /// [`crate::DocumentHistory::record_replace_all`].
    pub fn record_replace_all(&self, new_text: String) -> RecordOutcome {
        match self.inner.lock() {
            Ok(mut h) => h.record_replace_all(&new_text),
            Err(_) => RecordOutcome {
                merged: false,
                undo_groups: 0,
                text_len_utf16: 0,
            },
        }
    }

    pub fn can_undo(&self) -> bool {
        self.inner.lock().map(|h| h.can_undo()).unwrap_or(false)
    }

    pub fn can_redo(&self) -> bool {
        self.inner.lock().map(|h| h.can_redo()).unwrap_or(false)
    }

    pub fn undo_groups(&self) -> u32 {
        self.inner.lock().map(|h| h.undo_groups()).unwrap_or(0)
    }

    /// Undo one group; the shell then reads [`Self::text`] and rebuilds.
    pub fn undo(&self) -> Option<HistoryStep> {
        self.inner.lock().ok().and_then(|mut h| h.undo())
    }

    /// Redo one group — the inverse of [`Self::undo`].
    pub fn redo(&self) -> Option<HistoryStep> {
        self.inner.lock().ok().and_then(|mut h| h.redo())
    }

    /// The current document text (the restore source after a step).
    pub fn text(&self) -> String {
        self.inner
            .lock()
            .map(|h| h.text().to_owned())
            .unwrap_or_default()
    }
}

/// Canonicalise headings and return the conversion's code-point position map.
#[uniffi::export]
pub fn canonicalise_headings_mapped(source: String, style: HeadingStyle) -> FormatResult {
    crate::canonicalise_headings_mapped(&source, style)
}

/// Break a paragraph into evenly ending lines (see [`crate::even_lines`]).
#[uniffi::export]
pub fn even_lines(words: Vec<MeasuredWord>, opts: EvenLinesOpts) -> Vec<EvenLine> {
    crate::even_lines(&words, &opts)
}

#[cfg(test)]
mod even_lines_binding_tests {
    use super::*;

    #[test]
    fn even_lines_marshals_the_word_and_line_lists() {
        let opts = EvenLinesOpts {
            measure: 300.0,
            em: 16.0,
            level: crate::LineEvenness::Natural,
        };
        let word = MeasuredWord {
            text: "one".to_string(),
            width: 24.0,
            space_after: 4.0,
        };
        assert_eq!(even_lines(vec![word], opts).len(), 1);
    }
}

#[cfg(test)]
mod fence_binding_tests {
    use super::*;

    #[test]
    fn fence_exports_keep_typed_record_and_optional_mutation_contract() {
        let source = "````rust,ignore\n💡\n`````".to_string();
        let Some(parsed) = parse_fence_block(source.clone()) else {
            panic!("fence record");
        };
        assert_eq!(parsed.delimiter_len, 4);
        assert_eq!(parsed.language, "rust");
        assert_eq!(fence_body(source.clone()).as_deref(), Some("💡"));
        assert_eq!(
            set_fence_language(source, "swift".to_string()).as_deref(),
            Some("````swift,ignore\n💡\n`````")
        );
        let analysis = analyze_document(
            "---\nmath: inline\n---\n\n# H[^a]\n\n[^a]: note".to_string(),
            DocumentAnalysisOpts::default(),
        );
        assert!(analysis.grammar.inline_math);
        assert_eq!(analysis.footnotes.labels, ["a"]);
        assert_eq!(analysis.outline.heading_count, 1);
    }
}
