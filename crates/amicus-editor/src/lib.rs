//! Stateless text-analysis core for the cross-platform editor — the ADR 0014
//! Phase-0 tracer bullet.
//!
//! Every analysis function here is **pure**: text (+ positions, + explicit
//! ambient params) in → plain values out. No handle, no I/O, no clock. Document
//! state is the one stateful exception, isolated behind the [`DocumentSession`]
//! seam (ADR 0014 decision 4) in `session.rs` — plain text today
//! ([`PlainTextSession`]), Loro-backed later, with no surface contract change.
//! The same crate is consumed by:
//!   - web / Tauri-frontend, via wasm-bindgen (`feature = "wasm"`, see `wasm.rs`)
//!   - Apple (Swift) + Android (Kotlin), via UniFFI (`feature = "ffi"`, see `ffi.rs`)
//!   - Tauri's native backend + `cargo test`, via the plain rlib
//!
//! ## The facade it proves
//! A coarse, value-typed interface — [`segment`], [`offset_map`] (+
//! [`map_to_visual`] / [`map_to_source`]), [`toggle_inline`], [`render_model`] —
//! that a dual-mode (source + WYSIWYG) editing surface can drive **without a core
//! call per keystroke** (`tests/session.rs`). The surface owns the live buffer;
//! the core is consulted on settle, cursor movement, and explicit commands.
//!
//! ## Offsets are characters, not bytes
//! Every offset in this crate is a **character** offset (the TrellisEdit
//! discipline), carried as `u32` so the same types cross wasm and UniFFI
//! unchanged. Internally the core works over `Vec<char>` and converts at the
//! edges.
//!
//! ## Ambient inputs are explicit
//! The `*Opts` structs carry every ambient input (e.g. `tab_width`) per ADR 0012
//! determinism, so output never depends on machine state.

use serde::{Deserialize, Serialize};

mod analysis;
mod block_toggle;
mod blocks;
mod emphasis;
mod export;
mod fence;
mod first_line_title;
mod footnote;
mod format;
mod frontmatter;
mod heading_style;
mod highlight;
mod history;
mod input_rule;
mod line_breaks;
mod list_continuation;
mod list_shift;
mod offset_map;
mod pp_block;
mod rich_projection;
mod scratch_name;
mod selection;
mod session;
mod source_ink;
mod table;
mod task_list;
mod task_marker_space;
mod templates;
mod wikilink;

pub use footnote::{FootnoteDefinition, FootnoteReference};
pub use frontmatter::{
    display_name, Frontmatter, FrontmatterEntry, FrontmatterValueKind, UNTITLED,
};
pub use history::{DocumentHistory, HistoryStep, RecordOutcome};
pub use line_breaks::{EvenLine, EvenLinesOpts, LineEvenness, MeasuredWord};
pub use list_shift::ListShift;
pub use pp_block::{PpBlock, PpBlockKind, PpBlockRow, PpChecklistItem};
pub use session::{
    DocumentSession, Edit, EditOutcome, PlainTextSession, SessionError, Snapshot, SnapshotFormat,
};
pub use source_ink::{
    highlight_classes, source_ink, source_role, source_roles, InkToken, SourceInkStyle,
    SourceIntensity, SourceRole, WashToken,
};
pub use table::{GfmTable, TableAlign};
pub use task_list::TaskListItem;
pub use templates::InsertTemplate;

/// Marker used by a fenced code block.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum FenceDelimiter {
    /// A backtick (`` ` ``) fence.
    Backtick,
    /// A tilde (`~`) fence.
    Tilde,
}

/// A parsed fenced block. Ranges use the core's character-offset convention;
/// `closing_range` is absent for a valid but unterminated block.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct FenceBlock {
    /// Zero to three leading ASCII spaces from the opening line.
    pub indent: String,
    /// The opening fence's marker kind.
    pub delimiter: FenceDelimiter,
    /// Number of marker characters in the opening fence.
    pub delimiter_len: u32,
    /// Trimmed info string after the opening delimiter.
    pub info: String,
    /// First language token in the info string, or empty when absent.
    pub language: String,
    /// Exact info-string suffix after `language`, including its separator.
    pub info_suffix: String,
    /// Opening line in character offsets, excluding its newline.
    pub opening_range: Range,
    /// Fence body in character offsets, including the newline immediately
    /// before a closing fence when one is present.
    pub body_range: Range,
    /// Closing line in character offsets, excluding its newline; absent for an
    /// unterminated fence.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub closing_range: Option<Range>,
}

/// The document's complete footnote index, computed as one coherent snapshot.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct FootnoteIndex {
    /// Labels in first-reference order.
    pub labels: Vec<String>,
    /// Every reference with its resolved ordinal.
    pub references: Vec<FootnoteReference>,
    /// Every definition in source order.
    pub definitions: Vec<FootnoteDefinition>,
}

/// User preferences supplied when resolving a document's optional grammar.
/// Frontmatter may explicitly raise or lower each preference.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct DocumentAnalysisOpts {
    /// Preference for `^sup^` and `~sub~` notation.
    #[cfg_attr(feature = "ffi", uniffi(default = false))]
    pub marks_notation: bool,
    /// Preference for `$inline math$`.
    #[cfg_attr(feature = "ffi", uniffi(default = false))]
    pub inline_math: bool,
    /// Preference for rendering paragraph soft breaks as spaces.
    #[cfg_attr(feature = "ffi", uniffi(default = false))]
    pub soft_wrap: bool,
}

/// Effective optional grammar after applying document frontmatter over the
/// caller's preferences.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct DocumentGrammar {
    /// Whether marks notation is active.
    pub marks_notation: bool,
    /// Whether inline math is active.
    pub inline_math: bool,
    /// Whether paragraph soft breaks render as spaces.
    pub soft_wrap: bool,
}

/// Kind of navigable fact represented in a document outline.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum OutlineKind {
    /// An ATX heading.
    Heading,
    /// A fenced code or typed block.
    Fence,
    /// A GFM table.
    Table,
    /// A display-math block in either supported spelling.
    Math,
}

/// One navigable outline row.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct OutlineEntry {
    /// The row's structural kind.
    pub kind: OutlineKind,
    /// Heading level 1–6, or zero for non-heading rows.
    pub level: u8,
    /// Heading text or a concise block label.
    pub label: String,
    /// Source range in character offsets.
    pub source_range: Range,
    /// Source range in UTF-16 code units.
    pub source_utf16: Range,
}

/// Document outline and inexpensive reading-position facts.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct DocumentOutline {
    /// Headings and non-prose block landmarks in document order.
    pub entries: Vec<OutlineEntry>,
    /// Number of fence, table, and display-math rows.
    pub block_count: u32,
    /// Number of heading rows.
    pub heading_count: u32,
    /// Whitespace-delimited reading-estimate word count.
    pub words: u32,
    /// Document length in character offsets.
    pub source_len: u32,
    /// Document length in UTF-16 code units.
    pub source_utf16_len: u32,
}

/// One settled, internally consistent analysis of a whole document.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct DocumentAnalysis {
    /// Optional grammar after applying frontmatter overrides.
    pub grammar: DocumentGrammar,
    /// Ordered, span-carrying frontmatter, when present.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub frontmatter: Option<Frontmatter>,
    /// Structural blocks with both character and UTF-16 ranges.
    pub blocks: Vec<Block>,
    /// Labels, references, and definitions from one footnote index pass.
    pub footnotes: FootnoteIndex,
    /// Navigable headings and non-prose block facts derived from `blocks`.
    pub outline: DocumentOutline,
}

#[cfg(feature = "wasm")]
mod wasm;

#[cfg(feature = "ffi")]
mod ffi;

#[cfg(feature = "ffi")]
uniffi::setup_scaffolding!();

/// A half-open character range `[start, end)` into a source string. All editor
/// offsets are character offsets, not byte offsets.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct Range {
    /// Inclusive start character offset.
    pub start: u32,
    /// Exclusive end character offset.
    pub end: u32,
}

impl Range {
    /// Construct a range from `usize` offsets (internal convenience).
    fn new(start: usize, end: usize) -> Self {
        Self {
            start: start as u32,
            end: end as u32,
        }
    }
}

/// The structural kind of a block, used by the surface to choose a renderer and
/// by [`segment`] to report document structure.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum BlockKind {
    /// An ATX heading line (`#`–`######`).
    Heading,
    /// A run of ordinary text lines.
    Paragraph,
    /// A bullet or ordered list (one or more items, possibly nested).
    List,
    /// A fenced code block; its content is inert (no inline markup).
    Code,
    /// A GFM pipe table (header + delimiter + body rows).
    Table,
    /// A blockquote: one or more `>`-prefixed lines plus their lazy paragraph
    /// continuations (CommonMark allows a quote paragraph to continue on a line
    /// with no `>` marker). Distinct from [`BlockKind::Paragraph`] so a surface
    /// renders the quote chrome (the `▎` bar) instead of a literal `>` (#1015).
    Quote,
    /// A `pp-block` typed fence (B3 #1625): a fenced code block whose info
    /// string's first token is `pp-block`. Segments exactly like
    /// [`BlockKind::Code`] (fence absorption, inert content) but is reported
    /// distinctly so Wiki surfaces render the typed [`PpBlock`] widget.
    /// Identity is by info string only — a malformed payload is still a
    /// `PpBlock` here and degrades to a plain code fence at render time
    /// ([`parse_pp_block`] returns `None`).
    PpBlock,
}

/// A single document block with its source range and structural kind.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct Block {
    /// The block's character range in the source.
    pub source_range: Range,
    /// The same block range measured in UTF-16 code units, ready for native
    /// text APIs without a second full-document scan per block.
    pub source_utf16: Range,
    /// The block's structural kind.
    pub kind: BlockKind,
}

/// Ambient inputs for [`segment`]. Pass [`SegmentOpts::default`] for the common
/// case (4-space tabs).
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct SegmentOpts {
    /// Columns per tab when measuring list indentation.
    pub tab_width: u32,
}

impl Default for SegmentOpts {
    fn default() -> Self {
        Self { tab_width: 4 }
    }
}

/// Ambient inputs for [`offset_map`].
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct MapOpts {
    /// Columns per tab (reserved; offset mapping is currently tab-agnostic).
    pub tab_width: u32,
}

impl Default for MapOpts {
    fn default() -> Self {
        Self { tab_width: 4 }
    }
}

/// Ambient inputs for [`render_model`].
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct RenderOpts {
    /// Columns per tab (reserved for future indentation-sensitive rendering).
    pub tab_width: u32,
}

impl Default for RenderOpts {
    fn default() -> Self {
        Self { tab_width: 4 }
    }
}

/// Which spelling a heading takes when the suite WRITES one (036 · R19 · 2).
/// [`canonicalise_headings`] normalises a document to it on open and before
/// save, and [`toggle_block_with`] inserts in it. READING is unconditional:
/// both spellings are headings to [`segment`], [`highlight_spans`] and
/// [`rich_projection`] whatever a surface's setting says.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum HeadingStyle {
    /// `# Title` … `###### Six` — the default, and today's behaviour.
    #[default]
    Atx,
    /// `Title\n=====` for H1 and `Sub\n---` for H2; H3–H6 stay ATX, because
    /// setext has two levels.
    Setext,
}

/// Ambient inputs for [`format_source`].
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct FormatOpts {
    /// Columns per tab when measuring indentation (the ≥4-column
    /// indented-code guard).
    pub tab_width: u32,
    /// The heading spelling the surface writes in (036 · R19 · 2), or `None`
    /// for a surface that has not adopted the setting — which reads as
    /// [`HeadingStyle::Atx`], today's behaviour, and is why the field is an
    /// `Option`: UniFFI's proc-macro path has no enum-literal default, and
    /// `None` is the one default every binding can spell.
    ///
    /// Format itself never converts a heading — [`format_source`] preserves
    /// either spelling. The field rides on this record so one options object
    /// reaches every surface; [`canonicalise_headings`] is what spends it.
    #[serde(default)]
    #[cfg_attr(feature = "ffi", uniffi(default = None))]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub heading_style: Option<HeadingStyle>,
}

impl Default for FormatOpts {
    fn default() -> Self {
        Self {
            tab_width: 4,
            heading_style: None,
        }
    }
}

/// Ambient inputs for [`toggle_block_with`].
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct BlockToggleOpts {
    /// The spelling a heading toggle writes (036 · R19 · 2); `None` reads as
    /// [`HeadingStyle::Atx`], which is what [`toggle_block`] always writes.
    #[serde(default)]
    #[cfg_attr(feature = "ffi", uniffi(default = None))]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub heading_style: Option<HeadingStyle>,
}

/// The result of [`format_source`]: the canonically formatted text plus an
/// original→formatted [`OffsetMap`] so the surface can keep the caret stable
/// (`map_to_visual(&result.map, caret)` — original offsets are the map's
/// *source* side, formatted offsets its *visual* side).
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct FormatResult {
    /// The full formatted source.
    pub new_source: String,
    /// Original→formatted offset map. *Visible* runs are characters copied
    /// verbatim (one-to-one); non-visible runs are rewritten/deleted original
    /// spans (zero or more formatted characters) or pure insertions (an empty
    /// source span). [`map_to_visual`] works on it unchanged; [`map_to_source`]
    /// is defined on visible runs (offsets inside an insertion fall through).
    pub map: OffsetMap,
}

/// An inline formatting mark that [`toggle_inline`] can apply or remove.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum InlineMark {
    /// `**bold**`.
    Bold,
    /// `*italic*`.
    Italic,
    /// `~~strike~~`.
    Strike,
    /// `` `inline code` ``.
    Code,
    /// `==highlight==` (design 014 · 4) — a reader's pen. Toggles like every
    /// other pair, because structurally it IS one: `==` is an ordinary inline
    /// delimiter, which is exactly why it costs one enum variant rather than a
    /// grammar.
    Highlight,
    /// `^superscript^` (design 014 · 4). Notation, not prose: the surface only
    /// offers it while the document's grammar has notation marks on, but the
    /// toggle itself is unconditional — the core splices what it is asked for.
    Superscript,
    /// `~subscript~` (design 014 · 4). Note the SINGLE tilde: `~~` is strike,
    /// which is why the run guard in [`toggle_inline`] exists.
    Subscript,
    /// `$x = 1$` (design 014 · 3) — inline math. Offered only while the
    /// document's grammar has inline math on, for the same reason as the two
    /// above: with it off, `$` is a dollar sign and wrapping a price in a pair
    /// of them would be vandalism.
    InlineMath,
}

impl InlineMark {
    /// The source delimiter that brackets this mark.
    fn delimiter(self) -> &'static str {
        match self {
            InlineMark::Bold => "**",
            InlineMark::Italic => "*",
            InlineMark::Strike => "~~",
            InlineMark::Code => "`",
            InlineMark::Highlight => "==",
            InlineMark::Superscript => "^",
            InlineMark::Subscript => "~",
            InlineMark::InlineMath => "$",
        }
    }
}

/// One run in an [`OffsetMap`]. `visible` runs map source↔visual one-to-one;
/// non-visible runs are collapsed markdown delimiters that occupy source but
/// zero visual width.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct Segment {
    /// The run's character range in the source.
    pub source: Range,
    /// The run's character range in the visual projection (zero-width when
    /// collapsed).
    pub visual: Range,
    /// Whether the run is visible (maps one-to-one) or a collapsed delimiter.
    pub visible: bool,
}

/// A bidirectional raw-markdown ↔ visual offset map (the StyledBuffer port). A
/// span table: visible runs map one-to-one, collapsed delimiter runs occupy
/// source but zero visual width. Serializes cheaply across wasm / UniFFI as a
/// flat list of [`Segment`]s.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct OffsetMap {
    /// The ordered, contiguous runs covering the whole source.
    pub segments: Vec<Segment>,
    /// Total source length in characters.
    pub source_len: u32,
    /// Total visual length in characters.
    pub visual_len: u32,
}

/// The exact text mutation a surface applies for a [`toggle_inline`] command:
/// the new full source plus where the selection should land.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct EditResult {
    /// The full source after the edit.
    pub new_source: String,
    /// Where the selection should sit after the edit (covers the affected text).
    pub selection: Range,
}

/// The token classification of one [`HighlightSpan`] — source-mode syntax
/// coloring for native surfaces (ADR 0016 decision 2, the TrellisEdit
/// `source_spans` taxonomy minus its language-aware `CodeSyntax`).
///
/// Classification only: no colors, fonts, or sizes. What a class MEANS for
/// Source ink is the role layer beside it — [`source_role`] takes a class to a
/// [`SourceRole`] and [`source_ink`] a role to Daylight token NAMES at either
/// intensity (036 · R18) — so every home classifies identically and only
/// resolves names to its own theme. `HeadingText` does not carry its level here; payload-free
/// enums serialize identically (and cheaply) across wasm + UniFFI, so the level
/// rides on [`HighlightSpan::heading_level`] instead (the same convention as
/// [`BlockRender::level`]).
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum HighlightClass {
    /// An ATX heading prefix (`#`–`######` plus its following space).
    HeadingMarker,
    /// Heading content text; the span carries `heading_level` 1–6.
    HeadingText,
    /// `**` (or `***`) emphasis delimiters.
    BoldDelimiter,
    /// Text between `**` delimiters.
    BoldContent,
    /// `*` emphasis delimiters.
    ItalicDelimiter,
    /// Text between `*` delimiters.
    ItalicContent,
    /// `~~` delimiters.
    StrikeDelimiter,
    /// Text between `~~` delimiters.
    StrikeContent,
    /// The `[`, `](` and `)` parts of an inline link.
    LinkBracket,
    /// The text inside `[…]` of an inline link.
    LinkText,
    /// The URL inside `(…)` of an inline link.
    LinkUrl,
    /// The `[[`, `|` and `]]` parts of a `[[id|Title]]` wiki internal link
    /// (#2065). Same role as [`HighlightClass::LinkBracket`], one grammar over.
    WikilinkBracket,
    /// The target id inside `[[…]]` — the part before the `|` (or the whole
    /// payload of a bare `[[id]]`, which is then also the display text).
    WikilinkTarget,
    /// The display title of a `[[id|Title]]` — the part after the `|`.
    WikilinkText,
    /// `` ` `` inline-code delimiters.
    InlineCodeDelimiter,
    /// A code-fence line (```` ``` ```` or `~~~`, including any language tag).
    CodeFence,
    /// Code text — fenced-block content or inline-code content (uniform class;
    /// language-aware sub-highlighting is out of scope).
    CodeContent,
    /// A block-quote `>` prefix (plus its following space).
    QuoteMarker,
    /// Block-quote content text.
    QuoteText,
    /// A list marker: `-`/`*`/`+` or `1.`/`1)` (plus its following space).
    ListMarker,
    /// A horizontal rule (`---` / `***` / `___`, spaces allowed).
    HorizontalRule,
    /// A `|` pipe in a table row.
    TablePipe,
    /// A table separator row (`| --- | :-: |`).
    TableSeparator,
    /// Cell text in a table header row (the row above the separator).
    TableHeaderCell,
    /// Cell text in a table body row.
    TableCell,
    /// An inline `#hashtag` — the sigil plus its word chars (`#` + a leading
    /// alphanumeric, then `[a-z0-9_-]`). The whole token stays visible; only its
    /// styling differs (#2001). Matches the shared `amicus-markdown` grammar so
    /// every surface tints the same runs.
    Hashtag,
    /// A mark delimiter: `==` (highlight), `^` (superscript) or `~`
    /// (subscript). One class for all three — source mode dims a delimiter the
    /// same way whatever it opens (design 014 · 4).
    MarkDelimiter,
    /// Text between `==` delimiters — the reader's-pen highlight.
    HighlightContent,
    /// Text between `^` delimiters. Notation, not a destination: the surface
    /// gives it body ink, never the accent a footnote reference wears.
    SuperscriptContent,
    /// Text between `~` delimiters. Only ever emitted for a CLOSED single-tilde
    /// pair with no inner whitespace — `~~strike~~` is matched first and never
    /// re-parsed, so enabling notation cannot change an existing document.
    SubscriptContent,
    /// A whole inline footnote reference, `[^label]` — brackets, caret and
    /// label together. One span, because the reference is one object: the
    /// projection substitutes its document-order ordinal for the lot.
    FootnoteRef,
    /// The `[^label]:` opening a footnote definition line, plus its following
    /// space. The rest of the line is ordinary prose and classifies as such —
    /// which is what ends the half-projected line the 014 audit named.
    FootnoteDefMarker,
    /// A `---` fence opening or closing the document's YAML frontmatter. A
    /// `---` is a fence ONLY at the start of the document and only when it
    /// closes a mapping; everywhere else it stays a [`HighlightClass::HorizontalRule`].
    FrontmatterFence,
    /// A frontmatter key, including its `:` (the `title:` of `title: Notes`).
    FrontmatterKey,
    /// A frontmatter value — everything after the key's colon. Deliberately its
    /// own class: the syntax highlighter used to tint a `tags: [a, b]` sequence
    /// in the CODE palette, which is neither true nor calm.
    FrontmatterValue,
    /// A math delimiter: `$`, `$$`, or the fence line of a ```` ```math ````
    /// block.
    MathDelimiter,
    /// TeX between math delimiters. Verbatim — never descended into, like code.
    MathContent,
    /// Unclassified text: plain paragraph runs, gaps between tokens, and every
    /// newline outside fenced-code content.
    BodyText,
}

/// Ambient inputs for [`highlight_spans`] — the grammars whose recognition is
/// the author's decision rather than the parser's (design 014).
///
/// Two of the 014 constructs cannot be recognised unconditionally without making
/// ordinary prose worse, and both failure modes are ordinary rather than exotic:
/// a lone `~` in "takes ~5 min" is "about", and a `$` in "cost $40 in fuel" is
/// money. Neither is an edge case; each is most prose that mentions a duration
/// or a price. So the grammar is off until the document or the reader asks for
/// it, and the switch reaches the ONE scanner rather than being re-decided per
/// surface.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct HighlightOpts {
    /// Treat `^raised^` and `~lowered~` as notation. Off by default.
    /// `==highlight==` is NOT gated by this: `==` is not a sequence prose
    /// produces by accident, so it needs no permission.
    ///
    /// All three carry UniFFI defaults, so a surface that has not adopted the
    /// 014 grammars can write `HighlightOpts()` and get the suite's answer
    /// rather than an empty one. Since 029 · session 2 that is no longer the
    /// pre-014 behaviour: this one still defaults OFF, while `inline_math` and
    /// `soft_wrap` default ON (Rules 3 and 2). The flip IS the ruling — a
    /// surface that wants the old drawing now has to ask for it.
    #[cfg_attr(feature = "ffi", uniffi(default = false))]
    pub marks_notation: bool,
    /// Treat `$…$` inside a sentence as math. **On by default** since 029 ·
    /// session 2 · Rule 3 (#2675) — 014's money guard is what makes that safe,
    /// so `$40 and $60` is still prose. Display math (`$$…$$` on its own lines,
    /// or a ```` ```math ```` fence) is unambiguous and is never gated.
    #[cfg_attr(feature = "ffi", uniffi(default = true))]
    #[serde(default = "grammar_on_default")]
    pub inline_math: bool,
    /// Whether a newline INSIDE a paragraph is the soft break CommonMark says
    /// it is — see [`RichOpts::soft_wrap`], which is where it does its work.
    ///
    /// Deliberately inert in the scanner (#2674). Source mode's whole promise
    /// is that it shows the author's line discipline, so the span boundaries
    /// this function reports do not move when the switch flips; the projection
    /// alone decides what to DO with the newline span it already receives. The
    /// field rides here anyway so the document's grammar stays ONE bundle a
    /// surface states once — the same reason [`RichOpts::highlight_opts`]
    /// exists at all.
    #[cfg_attr(feature = "ffi", uniffi(default = true))]
    #[serde(default = "grammar_on_default")]
    pub soft_wrap: bool,
    /// Whether `source` starts at the document's first character. Only then can
    /// a leading `---` be a frontmatter fence rather than a thematic break —
    /// the projection classifies one block at a time and would otherwise have
    /// no way to tell the two apart.
    #[cfg_attr(feature = "ffi", uniffi(default = false))]
    pub doc_start: bool,
}

/// One classified source-mode span from [`highlight_spans`]. Spans are sorted
/// by start, non-overlapping, and together cover every character of the source.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct HighlightSpan {
    /// The span's character range in the source.
    pub range: Range,
    /// The same span measured in UTF-16 code units for NSRange/Java/C# text
    /// APIs. Supplying both coordinate spaces prevents each surface from
    /// rebuilding and rescanning an identical conversion table.
    pub range_utf16: Range,
    /// The span's token classification.
    pub kind: HighlightClass,
    /// Heading level 1–6 when `kind` is [`HighlightClass::HeadingText`];
    /// `None` for every other class.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub heading_level: Option<u8>,
}

/// The list classification of a line, reported by
/// [`SelectionContext::list_kind`]. Payload-free (the crate's cross-binding
/// enum convention) and aligned with `blocks.rs` list detection so the
/// toolbar's notion of "this is a list line" agrees with [`segment`].
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum ListKind {
    /// Not a list line.
    #[default]
    None,
    /// A bullet item: `- ` / `* ` / `+ ` (any indent).
    Bullet,
    /// An ordered item: digits then `.` or `)` then a space (any indent).
    Ordered,
    /// A GFM task item: `- [ ] ` / `- [x] ` / `- [X] ` (any indent), or the
    /// bare `- [ ]` that ends its line (an empty item, D-97).
    Task,
}

/// Everything a floating toolbar renders its state from — the Trellis
/// `ToolbarState` fields (`active_styles` / `heading_level` / `in_block_quote`
/// / `in_code_block`) as pure values, plus the list-kind and link context
/// Trellis lacked (ADR 0016 decision 2 names "list/quote/fence context").
///
/// **Multi-line selections:** block context (heading level, quote, fence, list
/// kind) comes from the line containing the range **start** — the Trellis
/// convention. Inline-mark flags are evaluated over the whole selection, so a
/// selection spanning lines reports no active inline mark (no inline mark
/// spans a newline).
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct SelectionContext {
    /// The selection is inside (or exactly bracketed by) `**…**` / `***…***`.
    pub bold: bool,
    /// The selection is inside `*…*` — or inside `***…***`, which is
    /// bold+italic (the Trellis `BoldItalic` rule).
    pub italic: bool,
    /// The selection is inside `~~…~~`.
    pub strike: bool,
    /// The selection is inside `==…==` (design 014 · 4), so the toolbar's
    /// highlight button reads pressed and ⌘⇧H would remove the mark.
    ///
    /// Defaulted across the FFI so a surface that builds a neutral context by
    /// hand — a test fake, a shell that has not adopted the pen — keeps
    /// compiling, and reads "not highlighted", which is what it means.
    #[cfg_attr(feature = "ffi", uniffi(default = false))]
    pub highlight: bool,
    /// The selection is inside `` `…` `` (inline code only — fenced-block
    /// content reports [`SelectionContext::in_code_fence`] instead).
    pub inline_code: bool,
    /// The selection is inside a `[text](url)` inline link.
    pub in_link: bool,
    /// ATX heading level 1–6 of the selection's start line; `0` when the line
    /// is not a heading.
    pub heading_level: u8,
    /// The selection's start line is a block-quote line (`> …` or a bare `>`).
    pub in_block_quote: bool,
    /// The selection's start line is inside a fenced code block (content or
    /// closing-fence line; the opening-fence line itself is *outside* — the
    /// Trellis `detect_code_block` convention). When `true`, heading / quote /
    /// list context are suppressed (fence content is inert).
    pub in_code_fence: bool,
    /// The list classification of the selection's start line.
    pub list_kind: ListKind,
}

/// A block-level command [`toggle_block`] can apply or remove.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum BlockToggle {
    /// Set the start line to `# ` (toggling the same level clears it).
    Heading1,
    /// Set the start line to `## `.
    Heading2,
    /// Set the start line to `### `.
    Heading3,
    /// Set the start line to `#### `.
    Heading4,
    /// Set the start line to `##### `.
    Heading5,
    /// Set the start line to `###### `.
    Heading6,
    /// Make the start line a heading ONE LEVEL BELOW the nearest heading above
    /// it — the level a writer almost always wants, without making them count.
    ///
    /// A document is a tree, and the level a new heading should take is a fact
    /// about where the caret is, not a choice worth a submenu trip. So the
    /// plain "Heading" command resolves it: the nearest preceding heading is
    /// `##`, so this line becomes `###`; there is no heading above, so it
    /// becomes `#`. Level 6 is the floor — there is nothing below it to
    /// descend to.
    ///
    /// The caret's OWN line is never consulted, which is what makes the command
    /// stable: running it twice on the same line does not walk the heading down
    /// the tree. It resolves to a concrete level and then toggles exactly like
    /// [`BlockToggle::Heading1`] — including toggling back off when the line
    /// already sits at the resolved level.
    HeadingNext,
    /// Convert the selected lines to `- ` bullets (same-kind toggle removes).
    BulletList,
    /// Convert the selected lines to `1. ` items, renumbered `1..n`.
    OrderedList,
    /// Convert the selected lines to `- [ ] ` task items.
    TaskList,
    /// Toggle a `> ` prefix per selected line (all-quoted → remove, else add).
    Quote,
    /// Wrap the selected lines in ``` fences (or unwrap an exact fenced block).
    CodeFence,
}

/// The structure an inactive block hands its platform renderer — enough to
/// render without the core owning rendering (ADR 0012's open "share or go native
/// on rendering" question stays open).
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct BlockRender {
    /// The block's structural kind.
    pub kind: BlockKind,
    /// Heading level (1–6) for [`BlockKind::Heading`]; `None` otherwise.
    pub level: Option<u32>,
    /// The visual projection of the block: source with markdown delimiters
    /// collapsed (heading prefix, `**`/`*`/`~~`, link brackets). Code blocks are
    /// returned inert (no collapsing).
    pub visual: String,
}

/// How one [`RichRun`] relates its source slice to its rich presentation slice.
/// Payload-free (the crate's cross-binding enum convention); styling rides on
/// [`RichRun::class`] and any substitution text on [`RichRun::text`].
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum RichRunKind {
    /// Source copied verbatim into the presentation (maps one-to-one).
    Copied,
    /// A concealed marker: occupies source, zero rich width (e.g. `**`, `` ` ``,
    /// heading prefix, link brackets, link URL).
    Concealed,
    /// Source replaced by [`RichRun::text`] (e.g. `> `→`▎ `, bullet→`– `, rule).
    Substituted,
}

/// The presentation class of a [`RichRun`] — the seamless-mode styling taxonomy
/// each surface maps to its own theme (the union of the web's `cm-rich-*` classes
/// and the native `RichRunStyle`). Classification only: no colors or fonts.
/// `HeadingText` does not carry its level here — it rides on
/// [`RichRun::heading_level`], the same convention as [`BlockRender::level`].
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum RichClass {
    /// Unstyled body text / inter-token gap.
    Plain,
    /// Text inside `**…**`.
    BoldContent,
    /// Text inside `*…*`.
    ItalicContent,
    /// Text inside `~~…~~`.
    StrikeContent,
    /// Inline-code or fenced-code content text.
    CodeContent,
    /// The visible text of a `[text](url)` link.
    LinkText,
    /// The visible text of a `[[id|Title]]` wiki internal link (#2065): the
    /// Title when one is authored, else the bare id. The `[[`, the `|`, the
    /// `]]` — and the id itself, whenever a Title stands in for it — conceal,
    /// so a wikilink never reveals its raw payload in seamless mode. The
    /// surface follows the link from the run's SOURCE range (the core's
    /// `highlight_spans` carry the target id), never by re-parsing the block.
    WikilinkText,
    /// Block-quote content text.
    QuoteText,
    /// Heading content text; the run carries `heading_level` 1–6.
    HeadingText,
    /// A kept ordered-list marker (`1. ` — an authored value), accent-styled.
    OrderedMarker,
    /// A kept GFM task marker (`- ` of `- [ ]`); always visible (LP-6).
    TaskMarker,
    /// The quote-bar substitution for a concealed `> ` marker.
    QuoteBar,
    /// The en-dash substitution for a concealed `- `/`* `/`+ ` bullet.
    BulletMarker,
    /// The drawn-rule substitution for a concealed horizontal rule.
    Rule,
    /// A task-capture facet token (`!due`/`>defer`/`~estimate`/`*energy`),
    /// styled as an inline accent-tint pill within the text line. Only emitted
    /// when [`RichOpts::task_capture`] is set — the task quick-add capture
    /// context (#1075). The whole token (sigil + argument) is one copied run, so
    /// the caret still edits it character-for-character; the surface draws the
    /// pill background/border and dims the leading sigil.
    FacetPill,
    /// An inline `#hashtag` (#2001). The whole token (sigil + word chars) is one
    /// copied run — the caret edits it character-for-character — that the surface
    /// tints in `--hashtag-fg`. The ratified suite-wide tag style: bare `#tag`,
    /// no brackets, so Sosta rows/search, Wiki read and Edit visual mode all read
    /// the same.
    Hashtag,
    /// Text inside `==…==` — a reader's pen. The surface paints an ochre wash
    /// on the words themselves (`--accent-2-soft`), with no border and no ring:
    /// a border would make it an object, and a highlight is not an object. It
    /// must not be confused with the Find bar's current match, which is
    /// accent-soft inside an accent ring.
    HighlightMark,
    /// Text inside `^…^`, raised. **Body face at body ink** — never the accent.
    /// A raised character in this editor already means *go and read the note*,
    /// and the moment notation borrows the accent it starts advertising a
    /// destination it does not have.
    Superscript,
    /// Text inside `~…~`, lowered. Superscript's twin in every respect.
    Subscript,
    /// A footnote reference. The run is SUBSTITUTED by its ordinal in document
    /// order (see [`RichOpts::footnote_labels`]) — the file has no numbers in
    /// it, and the author's own label is never renumbered in the bytes. The
    /// surface draws it raised in accent mono and follows it to the note.
    FootnoteRef,
    /// The hanging ordinal a footnote definition's `[^label]:` becomes. Right-
    /// aligned in the same marker gutter a list bullet uses, so the note's text
    /// keeps the one left edge the whole sheet shares. A definition nothing
    /// references gets `–` rather than a number: Edit does not tidy the foot of
    /// a document.
    FootnoteMarker,
    /// Inline `$…$` math, rendered on the prose baseline at text size. Emitted
    /// when [`RichOpts::inline_math`] is set, which since design 029 · session 1
    /// · Rule 3 is the default — 014's money guard is what makes that safe, so
    /// `cost $40 in fuel` is still money.
    ///
    /// The run is **substituted by its own TeX**, which is the same thing as
    /// saying it is **atomic**: a non-copy run snaps the caret to its edge (see
    /// [`crate::source_to_rich`]), so a formula is one object in the text flow
    /// rather than thirty addressable characters the reader cannot see. The
    /// delimiters are concealed separately.
    ///
    /// Carrying the raw TeX rather than some rendering of it is deliberate and
    /// is what leaves 014 · 3 wave 3 standing: every surface stages its own
    /// typesetter (KaTeX, SwiftMath, CSharpMath) and draws OVER this run, and
    /// this text is the fallback it shows under the caret and when a parse
    /// fails. The core has no typesetter and needs none.
    MathInline,
    /// The one trace frontmatter leaves in the reading column (design 014 · 1,
    /// made identical on both platforms by 016 · 4): a mono micro-label in the
    /// suite's metadata voice, so a block of YAML can never be read as the
    /// document's first sentence.
    ///
    /// The label's WORDS come from here rather than from each surface, which is
    /// the point — two surfaces inventing the same sentence is exactly how
    /// "Metadata · 3 keys" and "3 keys" end up in one product. It is a label and
    /// a door: the fields themselves live in the Document inspector, never in
    /// the prose.
    FrontmatterLabel,
    /// The single space a paragraph-internal newline becomes when
    /// [`RichOpts::soft_wrap`] is on (design 029 · F2, #2674) — a CommonMark
    /// soft break, rendered the way CommonMark says to render one.
    ///
    /// The run is SUBSTITUTED rather than concealed, and that is not a detail:
    /// collapsing the newline to nothing would leave no character at all
    /// between the two lines' words, so the caret could not sit on the seam and
    /// arrowing across it would skip a source position. One source character
    /// in, one rich character out, so both offset maps stay clean and the seam
    /// stays navigable — the same argument the fence delimiters make in
    /// `rich_projection` ("only the delimiter TEXT conceals, never its trailing
    /// newline").
    ///
    /// Most surfaces style it exactly as [`RichClass::Plain`]: in the prose it
    /// IS a space. It carries a class of its own so a surface CAN mark the seam
    /// (a settings preview, a debug overlay) and so a projected break can be
    /// told apart from a space the author typed.
    SoftBreak,
}

/// A block-level affordance that overrides seamless concealment: the surface
/// renders an interactive widget / raw escape hatch instead of concealed text.
/// When non-[`RichAffordance::None`], the [`RichProjection`] is a single run
/// over the whole block — copied, and equal to the block source, for every
/// affordance except [`RichAffordance::Frontmatter`], whose run is SUBSTITUTED
/// by its micro-label (design 016 · 4: metadata is not prose, so the reading
/// column does not show it as prose).
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum RichAffordance {
    /// No affordance — the runs conceal/substitute normally.
    None,
    /// A GFM pipe table — the surface renders the interactive table widget.
    Table,
    /// A fenced code block — the surface keeps a block-level raw escape hatch.
    CodeFence,
    /// A standalone `![alt](src)` image paragraph — the surface renders the image.
    Image,
    /// A `pp-block` typed fence (B3 #1625/#1627) — a Wiki surface renders the
    /// typed `WikiBlock` widget (inactive) / the fenced source (active); every
    /// other surface (Edit, #1629) treats it exactly like
    /// [`RichAffordance::CodeFence`], so the fence stays an inert code block.
    ///
    /// "Exactly like a code fence" includes the projection it gets (#2590): its
    /// delimiter lines conceal and its payload stays live. It had been the one
    /// fence in the language drawing its own ``` syntax as body text.
    PpBlock,
    /// The document's YAML frontmatter (design 014 · 1) — the one part of a
    /// markdown file that is not prose. The surface renders its **tool**, not a
    /// treatment: a mono micro-label at the sheet head that is a label and a
    /// door, with the typed fields living in the Document inspector. The fences
    /// themselves draw nothing at all; the label carries the boundary, so it can
    /// never be mistaken for a rule the author drew.
    Frontmatter,
    /// A display-math block — a `$$…$$` pair or a ```` ```math ```` fence
    /// (design 014 · 3). Rendered on the design-012 signature-block chrome with
    /// two deltas: the render is centred (a formula has no reading direction to
    /// preserve), and the head names the notation, `TeX`, rather than a
    /// language. Both spellings are recognised and each is preserved as written.
    MathBlock,
}

/// One run of a [`RichProjection`]: a contiguous slice of the block source mapped
/// to its slice of the rich presentation, with its kind and styling class.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct RichRun {
    /// The run's character range in the block source.
    pub source: Range,
    /// The run's **UTF-16 code-unit** range in the block source — the same span
    /// as [`source`](Self::source) measured in UTF-16 units instead of Unicode
    /// scalars. Emitted by the core (#1815) so surfaces whose buffers are UTF-16
    /// (CodeMirror on web, TextKit/NSString on Apple) consume it directly instead
    /// of re-deriving the char→UTF-16 map from the source string. Coincides with
    /// `source` for BMP-only text; diverges only across astral characters.
    pub source_utf16: Range,
    /// The run's character range in [`RichProjection::text`] (zero-width when
    /// [`RichRunKind::Concealed`]).
    pub rich: Range,
    /// How the source slice relates to the rich slice.
    pub kind: RichRunKind,
    /// The presentation class the surface styles the run with.
    pub class: RichClass,
    /// The substitution text for a [`RichRunKind::Substituted`] run; `None`
    /// otherwise.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub text: Option<String>,
    /// Heading level 1–6 when `class` is [`RichClass::HeadingText`]; `None`
    /// otherwise.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub heading_level: Option<u8>,
}

/// The seamless-WYSIWYG presentation of one block (#1032): the concealed/
/// substituted `text` a block displays while editing, plus the run table that
/// bridges block-source ↔ rich offsets. Derived per block on settle/segment and
/// memoized by block source — never recomputed per keystroke beyond the one
/// active block being edited. The single source of truth for the conceal policy
/// shared by web (CM6) and native (TextKit 2).
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct RichProjection {
    /// The block's rich presentation text (what a seamless block displays).
    pub text: String,
    /// Ordered, contiguous runs covering the whole block source.
    pub runs: Vec<RichRun>,
    /// Total block-source length in characters.
    pub source_len: u32,
    /// Total rich-presentation length in characters.
    pub rich_len: u32,
    /// A block-level affordance, or [`RichAffordance::None`].
    pub affordance: RichAffordance,
}

/// Ambient inputs for [`rich_projection`].
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct RichOpts {
    /// Columns per tab when classifying list indentation (block-kind detection).
    pub tab_width: u32,
    /// Whether the block is being edited in the **task quick-add capture**
    /// context (#1075). When set, recognized facet tokens
    /// (`!due`/`>defer`/`~estimate`/`*energy`) in plain body text are styled as
    /// inline [`RichClass::FacetPill`] runs. Off everywhere else (wiki, edit,
    /// note mode), so a stray `!` / `*emphasis*` in ordinary prose is untouched.
    pub task_capture: bool,
    /// Treat `^raised^` / `~lowered~` as notation — [`HighlightOpts::marks_notation`].
    ///
    /// These four carry UniFFI defaults so a native surface that has not
    /// adopted the 014 grammars keeps compiling. Two of the four default ON
    /// since 029 · session 2 (Rules 2 and 3), so the default is no longer "what
    /// it did before" — it is the suite's current answer. For THIS one off is
    /// still right, and still not a placeholder: it is the correct answer for a
    /// surface with nowhere to read the preference from.
    #[cfg_attr(feature = "ffi", uniffi(default = false))]
    pub marks_notation: bool,
    /// Treat `$…$` inside a sentence as math — [`HighlightOpts::inline_math`].
    #[cfg_attr(feature = "ffi", uniffi(default = true))]
    #[serde(default = "grammar_on_default")]
    pub inline_math: bool,
    /// Render a newline inside a paragraph as the SOFT break CommonMark says it
    /// is — one space — rather than as a line break. **On by default** since
    /// 029 · session 2 · Rule 2 (#2674).
    ///
    /// Design 029 · F2 (#2674) found the same paragraph breaking mid-sentence on
    /// all six surfaces, and the reason it was six-for-six is that it was never
    /// six decisions: decision 13 set `breaks: true` for the whole suite, and
    /// the export path (`SoftBreakPolicy`, the HTML `<br>` joins) is built on
    /// "a soft break is a visible break" throughout. Visual mode agrees with
    /// read mode and with both exports; making Visual alone disagree would swap
    /// one inconsistency for a worse one.
    ///
    /// So this is a **preference** rather than a repair — but Rule 2 ruled which
    /// way it points. The reader who hard-wraps their markdown at 80 columns is
    /// most of the people who write markdown in a text editor, and under the old
    /// default they were the ones paying; on gives them a filled measure, and a
    /// document or a surface that wants the visible break says so. The switch
    /// reaches the ONE projection rather than being re-decided per surface.
    ///
    /// Three things it deliberately does NOT do:
    ///
    ///   • **It never touches source mode.** The author's line discipline is
    ///     the whole point there.
    ///   • **It never swallows an author's HARD break.** Two trailing spaces or
    ///     a trailing backslash still break the line, because the author asked
    ///     for a break in the bytes.
    ///   • **It only joins PARAGRAPH prose.** A list item never joins the next
    ///     item, a heading never joins the prose under it, and a quote line
    ///     never joins its neighbour — a soft break exists only inside a
    ///     paragraph's inline content, and the seam has to prove the following
    ///     line CONTINUES the same paragraph before it collapses.
    #[cfg_attr(feature = "ffi", uniffi(default = true))]
    #[serde(default = "grammar_on_default")]
    pub soft_wrap: bool,
    /// Whether this block is the document's FIRST block, which is the only
    /// place a `---` can open frontmatter — [`HighlightOpts::doc_start`].
    #[cfg_attr(feature = "ffi", uniffi(default = false))]
    pub doc_start: bool,
    /// Every footnote label in the document, in the order its first reference
    /// appears — [`footnote_labels`]. A reference's ordinal is its label's
    /// 1-based position here, which is why the projection needs the whole
    /// document's list to render one block: a footnote is the only construct
    /// where two distant parts of one document refer to each other.
    ///
    /// Empty (the default) means no footnote is resolvable, so every reference
    /// projects as an unresolved one. A definition whose label is absent from
    /// this list is a note nothing references — it keeps its place and takes a
    /// dash instead of a number.
    #[cfg_attr(feature = "ffi", uniffi(default = []))]
    pub footnote_labels: Vec<String>,
    /// Whether a frontmatter block SUBSTITUTES itself with the
    /// `Metadata · N keys` micro-label in the reading column (design 014 · 1),
    /// or is simply not there.
    ///
    /// **On by default**, which is the pre-018 behaviour and the right answer
    /// for a surface with no other place to say a document has metadata.
    ///
    /// Design 018 · S2 · 4 turns it off for Sprig Edit's macOS window, and the
    /// reason is specific to that surface rather than general: 017 · 4 shipped
    /// an inspector whose Metadata pane lists the same keys, so the label and
    /// the fields were on screen together (the 018 audit, §10) — one of them a
    /// count the reader cannot act on. 018 moves the count into the window's
    /// header state line, where it is also the door to the pane, and the
    /// reading column then shows nothing at all for frontmatter.
    ///
    /// A surface WITHOUT that pane must leave this on: with no label and no
    /// pane, a block of YAML is read as the document's first sentence, which is
    /// the exact mis-render design 014 existed to fix.
    ///
    /// The block is still claimed as [`RichAffordance::Frontmatter`] either
    /// way — the classification is about what the bytes ARE, and only the
    /// projected run changes.
    #[cfg_attr(feature = "ffi", uniffi(default = true))]
    #[serde(default = "frontmatter_label_default")]
    pub frontmatter_label: bool,
}

/// Serde's default for [`RichOpts::frontmatter_label`] — `true`, so a caller
/// that predates the field keeps the behaviour it had.
fn frontmatter_label_default() -> bool {
    true
}

/// The serde default for the two grammars 029 · session 1 turned on (Rules 2
/// and 3). They were `false` while each was a reader preference a surface had
/// nowhere to read from; they are the document's own grammar now, so a payload
/// that omits them gets the ruled behaviour rather than the pre-014 one.
fn grammar_on_default() -> bool {
    true
}

impl Default for HighlightOpts {
    /// Mirrors [`RichOpts::default`] — the two are kept in step by
    /// [`RichOpts::highlight_opts`], and a drift between them is the exact bug
    /// that made one surface conceal what another showed.
    fn default() -> Self {
        Self {
            marks_notation: false,
            inline_math: true,
            soft_wrap: true,
            doc_start: false,
        }
    }
}

impl Default for RichOpts {
    fn default() -> Self {
        Self {
            tab_width: 4,
            task_capture: false,
            marks_notation: false,
            inline_math: true,
            soft_wrap: true,
            doc_start: false,
            footnote_labels: Vec::new(),
            frontmatter_label: true,
        }
    }
}

impl RichOpts {
    /// The [`HighlightOpts`] these projection options imply — the one place the
    /// two option sets are kept in step, so a surface never has to state a
    /// grammar switch twice and never has to wonder which one wins.
    fn highlight_opts(&self) -> HighlightOpts {
        HighlightOpts {
            marks_notation: self.marks_notation,
            inline_math: self.inline_math,
            soft_wrap: self.soft_wrap,
            doc_start: self.doc_start,
        }
    }
}

// --- Export-to-dialect (#1631/#1633, B5) ---

/// A target flavor [`export_to_dialect`] serializes to (decision 12: the 1.0
/// set is GFM, strict CommonMark, and HTML — Obsidian/MDX/Pandoc are out).
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum ExportDialect {
    /// GitHub-Flavored Markdown — the closest to the authoring dialect; export
    /// is byte-stable for pure-GFM input modulo the wikilink/image rewrites.
    Gfm,
    /// Strict CommonMark: tables and strikethrough degrade to inline-HTML
    /// islands, task markers stay literal `- [ ]` text, and intended visible
    /// soft breaks harden to trailing-backslash hard breaks (decision 11).
    CommonMark,
    /// A clean semantic HTML fragment (or a minimal standalone document when
    /// [`ExportOpts::standalone`] is set). Fully escaped (`html:false`
    /// semantics) — no scripts, no external refs.
    Html,
}

/// How exported image references are handled (B5 §2.3, riding the B1 asset
/// model). The serializer itself only *applies* the caller-supplied
/// [`ExportOpts::image_map`]; the mode says which sources the caller mapped.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum ImageExportMode {
    /// Keep every `src` reference verbatim (the markdown default).
    #[default]
    KeepRef,
    /// Replace mapped sources with data URIs (self-contained file; the HTML
    /// default when the caller can read the asset bytes).
    InlineDataUri,
    /// Replace mapped sources with bundle-relative paths (doc + sibling
    /// `assets/` folder).
    BundleRelative,
}

/// When intended visible line breaks (the authoring dialect renders soft breaks
/// as breaks, `breaks:true`) are hardened to explicit hard breaks on export.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum SoftBreakPolicy {
    /// The target's default: GFM keeps soft breaks verbatim, strict CommonMark
    /// hardens them (trailing backslash), HTML emits `<br>` (decision 11).
    #[default]
    DialectDefault,
    /// Never harden — soft breaks stay verbatim newlines in markdown targets.
    Keep,
    /// Always harden paragraph-internal line ends to hard breaks.
    Harden,
}

/// One resolvable wiki-link target: `[[id|…]]` / `[[id]]` whose `id` matches
/// resolves to `path` (the link destination) with `title` as the fallback link
/// text when the wikilink carries no label. Unresolved ids stay `[[…]]`
/// verbatim in markdown targets and render as plain text in HTML.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct WikilinkTarget {
    /// The stored link target (the `id` half of `[[id|Title]]`).
    pub id: String,
    /// The exported link destination (href / markdown link path).
    pub path: String,
    /// Human-readable title, used as the link text when the wikilink has no
    /// `|label` of its own.
    pub title: String,
}

/// One exported-image source replacement: an `![alt](src)` whose `src` matches
/// is rewritten to `replacement` (a data URI or a bundle-relative path,
/// per [`ImageExportMode`]). Unmapped sources keep their reference verbatim.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct ImageMapping {
    /// The source reference as authored (`assets/x.png`, `x.png`, a URL …).
    pub src: String,
    /// The exported replacement (data URI / bundle-relative path).
    pub replacement: String,
}

/// Ambient inputs for [`export_to_dialect`]. Hashtags, `@mentions`, and task
/// facets are **never** rewritten (decision 11) — they are literal text in the
/// stored document, so there is deliberately no option for them.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct ExportOpts {
    /// The wiki-link resolver map (id → path/title). Empty = nothing resolves,
    /// every `[[…]]` stays verbatim (markdown) / plain text (HTML).
    pub wikilinks: Vec<WikilinkTarget>,
    /// Image handling mode (see [`ImageExportMode`]).
    pub image_mode: ImageExportMode,
    /// Image source replacements applied under `InlineDataUri` /
    /// `BundleRelative` (ignored under `KeepRef`).
    pub image_map: Vec<ImageMapping>,
    /// Soft-break hardening policy (see [`SoftBreakPolicy`]).
    pub soft_breaks: SoftBreakPolicy,
    /// HTML only: wrap the fragment in a minimal standalone document
    /// (`<!doctype html>` + `<meta charset>` + `<title>`; no scripts, no
    /// external refs — CSP-irrelevant).
    pub standalone: bool,
    /// The `<title>` for a standalone HTML document; `None` falls back to
    /// "Untitled". Ignored for markdown targets.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub title: Option<String>,
}

/// Serialize a document into a target dialect (#1633), degrading what the
/// target can't express per the B5 degrade table (decision 11): wikilinks
/// resolve through [`ExportOpts::wikilinks`], tables/strikethrough become
/// inline-HTML islands in strict CommonMark, task markers stay literal text
/// there, soft breaks harden per [`SoftBreakPolicy`], and images rewrite per
/// [`ImageExportMode`]. Unrecognized fenced blocks (including future
/// `pp-block`s) pass through verbatim in markdown targets and render as
/// `<pre>` in HTML. Hashtags / `@mentions` / task facets are never rewritten.
pub fn export_to_dialect(source: &str, dialect: ExportDialect, opts: &ExportOpts) -> String {
    export::export_to_dialect(source, dialect, opts)
}

/// Split a document into blocks with their source ranges and structural kind.
///
/// Blocks are separated by blank lines; fenced code blocks absorb blank lines
/// and keep their content inert. Called by a surface on *settle* (idle debounce)
/// or when a block boundary changes — never per keystroke.
pub fn segment(source: &str, opts: &SegmentOpts) -> Vec<Block> {
    blocks::segment(source, opts)
}

/// Parse `block_source` as a fenced code block using the same CommonMark
/// delimiter rules as segmentation, highlighting, and rich projection.
pub fn parse_fence_block(block_source: &str) -> Option<FenceBlock> {
    fence::parse(block_source)
}

/// Replace only a fenced block's language token, preserving its indentation,
/// delimiter length, attributes/info suffix, body, and closing fence. Returns
/// `None` when `block_source` is not a fence or `language` is not one token.
pub fn set_fence_language(block_source: &str, language: &str) -> Option<String> {
    fence::set_language(block_source, language)
}

/// Return a fenced block's clipboard body. Delimiters and the line ending
/// immediately before a closing delimiter are excluded; all authored body
/// bytes, including interior line endings, are preserved.
pub fn fence_body(block_source: &str) -> Option<String> {
    fence::body(block_source)
}

/// Analyze one settled document into a coherent grammar, frontmatter,
/// footnote, structural-block, and outline snapshot.
pub fn analyze_document(source: &str, opts: &DocumentAnalysisOpts) -> DocumentAnalysis {
    analysis::analyze(source, opts)
}

/// Build the bidirectional raw↔visual [`OffsetMap`] for `source`.
///
/// Cheap to recompute; a surface calls it on cursor/selection movement to
/// translate between the source buffer and what the user sees.
pub fn offset_map(source: &str, opts: &MapOpts) -> OffsetMap {
    offset_map::build(source, opts)
}

/// Translate a source character offset to its visual offset. Offsets inside a
/// collapsed delimiter map to the delimiter's visual position.
pub fn map_to_visual(map: &OffsetMap, source_off: u32) -> u32 {
    offset_map::to_visual(map, source_off)
}

/// Translate a visual character offset back to its canonical source offset
/// (the start of the visible content at that visual position).
pub fn map_to_source(map: &OffsetMap, visual_off: u32) -> u32 {
    offset_map::to_source(map, visual_off)
}

/// Toggle an inline `mark` over `range`, returning the exact text mutation the
/// surface should apply. If the selection is already bracketed by the mark's
/// delimiters they are removed; otherwise they are added. Only an explicit
/// format command triggers this — never a keystroke.
///
/// ## The run guard
///
/// Every delimiter here is a run of one repeated character, and several are
/// prefixes of each other: `*` of `**`, `~` of `~~`, `` ` `` of ``` `` ```. So a
/// bare "do the delimiters bracket the selection?" test would read `~~struck~~`
/// as a subscript and *remove one tilde from each side*, silently turning a
/// strikethrough into something else. A delimiter therefore only counts as
/// bracketing when it is not part of a LONGER run of the same character —
/// which makes the marks that share a character composable instead of
/// destructive, and costs nothing for the ones that don't.
pub fn toggle_inline(source: &str, range: Range, mark: InlineMark) -> EditResult {
    let chars: Vec<char> = source.chars().collect();
    let n = chars.len();
    let start = (range.start as usize).min(n);
    let end = (range.end as usize).clamp(start, n);
    let delim: Vec<char> = mark.delimiter().chars().collect();
    let d = delim.len();
    let repeated = delim[0];

    let wrapped_before = start >= d
        && chars[start - d..start] == delim[..]
        && (start == d || chars[start - d - 1] != repeated);
    let wrapped_after = end + d <= n
        && chars[end..end + d] == delim[..]
        && (end + d == n || chars[end + d] != repeated);

    if wrapped_before && wrapped_after {
        // Remove the bracketing delimiters.
        let mut out: Vec<char> = Vec::with_capacity(n - 2 * d);
        out.extend_from_slice(&chars[..start - d]);
        out.extend_from_slice(&chars[start..end]);
        out.extend_from_slice(&chars[end + d..]);
        EditResult {
            new_source: out.into_iter().collect(),
            selection: Range::new(start - d, end - d),
        }
    } else {
        // Wrap the selection in the delimiters.
        let mut out: Vec<char> = Vec::with_capacity(n + 2 * d);
        out.extend_from_slice(&chars[..start]);
        out.extend_from_slice(&delim);
        out.extend_from_slice(&chars[start..end]);
        out.extend_from_slice(&delim);
        out.extend_from_slice(&chars[end..]);
        EditResult {
            new_source: out.into_iter().collect(),
            selection: Range::new(start + d, end + d),
        }
    }
}

/// Report everything a floating toolbar needs to render its state for the
/// selection `range`: active inline marks (bold / italic / strike / inline
/// code / link) and the block context (heading level, quote, fence, list kind)
/// of the range's **start line** — the Trellis `ToolbarState` detection
/// semantics (#467, ADR 0016 decision 2). A mark is *active* when the
/// selection is inside, or exactly bracketed by, the mark's delimiters.
/// Classification agrees with [`segment`] / [`highlight_spans`] (the same
/// `blocks.rs` line rules). Out-of-range offsets clamp; never errors.
pub fn selection_context(source: &str, range: Range) -> SelectionContext {
    selection::selection_context(source, range)
}

/// Toggle a block-level `kind` over `range`, returning the exact text mutation
/// the surface should apply (#467) — the Trellis `formatting.rs` block
/// semantics. Headings act on the range's start line; list / quote / fence
/// commands act on every line the range touches. Inside an existing code
/// fence, heading / list / quote commands are no-ops (source unchanged, same
/// selection) — fence content is inert. The returned selection covers the same
/// logical content, shifted through each line's marker delta. Out-of-range
/// offsets clamp; never errors.
pub fn toggle_block(source: &str, range: Range, kind: BlockToggle) -> EditResult {
    block_toggle::toggle_block(source, range, kind, HeadingStyle::Atx)
}

/// [`toggle_block`] with ambient options (036 · R19 · 2): a heading toggle
/// writes `opts.heading_style` — setext for H1 and H2, ATX for H3–H6 — and
/// reads an existing heading in EITHER spelling, so toggling a `Title\n===`
/// at its own level clears it and at another level re-spells it. A caret on
/// the underline acts on the heading it underlines. Everything else is
/// [`toggle_block`], which is this with the ATX default.
pub fn toggle_block_with(
    source: &str,
    range: Range,
    kind: BlockToggle,
    opts: &BlockToggleOpts,
) -> EditResult {
    block_toggle::toggle_block(source, range, kind, opts.heading_style.unwrap_or_default())
}

/// What ⏎ should do with a caret inside a list item or blockquote, or `None`
/// when the surface should just insert its ordinary newline.
///
/// The rule CodeMirror's `insertNewlineContinueMarkup` gives the web for free,
/// lifted into the core so the native shells stop disagreeing with it: a bullet
/// or task item continues (a task **unchecked**, whatever the item above was),
/// an ordered item increments and renumbers the already-sequential items below
/// it, an empty item outdents in place, and a marker-only quote line clears
/// (the web's `exitQuoteOnEmptyLine`, #1975). Trailing whitespace before the
/// caret is trimmed.
///
/// `None` — the surface's own newline — for a non-empty selection, a caret in
/// fenced code, a caret inside the marker itself, and any line with no markup.
/// The divergences from the library are named on the module. Out-of-range
/// offsets clamp; never errors.
pub fn list_continuation(source: &str, range: Range) -> Option<EditResult> {
    list_continuation::list_continuation(source, range)
}

/// Indent or outdent the list items under a selection by one level (design
/// 037 · 9 — the touch bar's List row, where a phone has no Tab). An item
/// nests under the item above it by that item's marker width; outdenting
/// removes the enclosing parent's. Continuation lines move with their item;
/// blank lines, prose and fenced code are inert; markers are left as written.
/// `None` when nothing under the selection can move. Out-of-range offsets
/// clamp; never errors. The rule is on `list_shift.rs`.
pub fn shift_list_items(source: &str, range: Range, shift: ListShift) -> Option<EditResult> {
    list_shift::shift_list_items(source, range, shift)
}

/// The block-marker repair ⏎ owes a line the author meant as a horizontal rule,
/// or `None` when the surface should just insert its ordinary newline.
///
/// The ONE mutation in "typing markdown in Visual mode"
/// (spec "typing markdown in Visual mode", 2026-09-01). Everything else
/// about that feature needs no rule: markdown is the document model, markers
/// stay in the source, and [`rich_projection`] already reads them. The
/// exception is the setext trap — `---` typed directly under prose is a level-2
/// heading to CommonMark and to [`segment`], so this opens it out into its own
/// block with the blank line that makes it the break the author drew.
///
/// Call it on ⏎, ahead of [`list_continuation`]; the two are disjoint (a
/// thematic-break line opens no markup, so the continuation declines it).
/// Out-of-range offsets clamp; never errors.
pub fn input_rule(source: &str, range: Range) -> Option<EditResult> {
    input_rule::input_rule(source, range)
}

/// The first character typed into an EMPTY document opens its title — `x`
/// becomes `# x` with the caret after the `x` — or `None` when the surface
/// should insert `inserted` as it is (2026-09-11; spec
/// "first-line title and scratch naming").
///
/// A surface asks only while its "start new documents with a title" setting
/// is on, only when the buffer was blank before the keystroke, and only for a
/// keystroke or an IME commit — never a paste. It applies the result as ONE
/// undo step, so the typed character and the `# ` go together. Declines a
/// selection, a non-blank document, whitespace, a newline, and a character
/// that already opens markdown at the start of a line (`#`, `-`, a digit, …);
/// see [`first_line_title`](first_line_title/index.html) for the list.
pub fn first_line_title(source: &str, range: Range, inserted: &str) -> Option<EditResult> {
    first_line_title::first_line_title(source, range, inserted)
}

/// Insert a missing label space when typing directly after a bare task box
/// (`- [ ]` + `a` becomes `- [ ] a`; #2953). Offsets are Unicode scalars.
/// The host asks for typing or a committed IME insertion, never paste/drop,
/// and applies the returned source and selection as one undoable edit.
/// Declines selections, whitespace, multiline input, non-bare markers, fences,
/// and invalid caret offsets. Existing suffixes and line endings are retained.
pub fn task_marker_space(source: &str, range: Range, inserted: &str) -> Option<EditResult> {
    task_marker_space::task_marker_space(source, range, inserted)
}

/// The file-name stem a scratch document earns from its first line, or `None`
/// while it should keep its default name (2026-09-11; spec
/// "first-line title and scratch naming").
///
/// `Some` only once there is text BEYOND the first row: the frontmatter
/// `title`, else the first content line with its markup off, as words of
/// letters, digits and marks joined by `_`, cut at a word boundary to at most
/// [`MAX_STEM_CHARS`], a Windows device name disarmed with a trailing `_`.
/// No extension. A surface asks while the document still carries the default
/// name it was minted with, applies the answer once, and never after — the
/// reader's own rename is the only thing that changes the name from there.
pub fn scratch_file_stem(source: &str) -> Option<String> {
    scratch_name::scratch_file_stem(source)
}

pub use scratch_name::MAX_STEM_CHARS;

/// Splice an insertion [`InsertTemplate`] (link / image / GFM table skeleton /
/// thematic break) into `source` at `range` (#1018) — the four toolbar /
/// Insert-menu commands with no core toggle. Pure string splices, the single
/// source of truth web (CM6) and native (TextKit 2) both call instead of
/// hand-porting them. A `Link`/`Image` that can't apply (empty link selection or
/// a multi-line selection) returns `source` unchanged (the no-op sentinel both
/// surfaces test). Routing a `Link` issued INSIDE an existing link (popover vs.
/// no-op) is the caller's call via [`selection_context`], not template
/// arithmetic. Out-of-range offsets clamp; never errors.
pub fn insert_template(source: &str, range: Range, template: InsertTemplate) -> EditResult {
    templates::insert_template(source, range, template)
}

/// Classify every character of `source` into source-mode highlight spans
/// (heading markers/text, emphasis delimiters/content, links, inline code,
/// fences + code content, lists, quotes, tables, rules, body text).
///
/// The TrellisEdit `source_spans` algorithm ported to character offsets
/// (ADR 0016 decision 2). Native surfaces style source mode from this output
/// exclusively; the web surface may keep CM6's highlighter while observable
/// classification matches. The result is sorted by start, non-overlapping, and
/// covers `[0, source.chars().count())` exactly.
pub fn highlight_spans(source: &str, opts: &HighlightOpts) -> Vec<HighlightSpan> {
    highlight::highlight_spans(source, opts)
}

/// Every footnote label in `source`, in the order its **first reference**
/// appears — the ordinal table the whole document shares (design 014 · 2).
///
/// The ordinal a reader sees is this list's 1-based index, computed once here so
/// web, Swift, Kotlin, C# and the HTML export all number identically without any
/// of them owning the rule. Nothing is written back: the file keeps the author's
/// own labels (`[^method]` stays `[^method]`), and Edit never renumbers,
/// reorders or deduplicates them. A label that only ever appears as a
/// definition — a note nothing references — is deliberately absent, so the
/// projection can give it a dash rather than a number it has not earned.
pub fn footnote_labels(source: &str) -> Vec<String> {
    footnote::labels_in_document_order(source)
}

/// Build labels, references, and definitions as one indexed snapshot.
pub fn footnote_index(source: &str) -> FootnoteIndex {
    footnote::index(source)
}

/// Every `[^label]` reference in `source`, with the ordinal a reader sees.
///
/// A reference whose label has no definition still gets an ordinal: it is
/// present, not broken, and the surface tints it warn and offers to write the
/// note. Dropping it from the numbering would renumber every note that DOES
/// exist each time an author typed the reference before the note.
pub fn footnote_references(source: &str) -> Vec<FootnoteReference> {
    footnote::references(source)
}

/// Every `[^label]: …` definition in `source`, **in the order the file states
/// them** — the order the Notes region renders, never sorted and never tidied.
///
/// A definition nothing references carries `ordinal: 0`.
pub fn footnote_definitions(source: &str) -> Vec<FootnoteDefinition> {
    footnote::definitions(source)
}

/// The document's frontmatter as an **ordered, span-carrying** view (design
/// 014 · 1) — what an editing surface needs and what a plain YAML map cannot
/// give it.
///
/// Returns `None` when the document has no frontmatter. See [`Frontmatter`].
pub fn frontmatter(source: &str) -> Option<Frontmatter> {
    frontmatter::parse(source)
}

/// Build the [`BlockRender`] an inactive block hands its renderer: its kind,
/// heading level if any, and its visual projection (delimiters collapsed; code
/// left inert).
pub fn render_model(block_source: &str, opts: &RenderOpts) -> BlockRender {
    offset_map::render_model(block_source, opts)
}

/// Build the seamless-WYSIWYG [`RichProjection`] for one block's source (#1032):
/// the concealed/substituted presentation text plus the source↔rich run table.
/// The single source of truth for the conceal policy — web (CM6) and native
/// (TextKit 2) both consume it instead of re-deriving the marker set. Derived per
/// block on settle/segment and memoized by block source; map offsets locally with
/// [`source_to_rich`] / [`rich_to_source`] rather than calling per keystroke.
pub fn rich_projection(block_source: &str, opts: &RichOpts) -> RichProjection {
    rich_projection::rich_projection(block_source, opts)
}

/// `source` with its HTML comments removed (#3212), by the rule
/// [`rich_projection`] conceals them by: a closed `<!-- … -->` outside inline
/// code, and the newline of a line that held only a comment. For a surface
/// that renders raw inline markdown instead of the projection.
pub fn strip_html_comments(source: &str) -> String {
    rich_projection::strip_html_comments(source)
}

/// The block-relative source ranges of the lines a [`rich_projection`] leaves
/// with **no real text** — every run on them concealed or substituted.
///
/// A surface keeps such a line's markers VISIBLE while the caret is on it
/// (2026-09-01). It is the A1 ruling generalized from `#` to every marker, and it
/// also removes a document-corruption state: a line with no real text gives a
/// browser's native input nothing to anchor to, so the next character is
/// misattributed. The module function carries the full reasoning.
pub fn fully_replaced_lines(block_source: &str, projection: &RichProjection) -> Vec<Range> {
    rich_projection::fully_replaced_lines(block_source, projection)
}

/// Translate a block-source character offset to its rich-presentation offset.
/// Offsets inside a concealed/substituted run snap to the run boundary, so a
/// caret can never land inside a marker (the atomic-traversal contract).
pub fn source_to_rich(projection: &RichProjection, source_off: u32) -> u32 {
    rich_projection::source_to_rich(projection, source_off)
}

/// Translate a rich-presentation character offset back to its canonical
/// block-source offset. `rich_to_source(source_to_rich(x)) == x` for every source
/// offset inside a copied run (the caret-occupiable positions).
pub fn rich_to_source(projection: &RichProjection, rich_off: u32) -> u32 {
    rich_projection::rich_to_source(projection, rich_off)
}

/// Format `source` into the canonical markdown style (#629): `-` bullets, ATX
/// headings, one blank line between blocks, padded GFM table pipes, `*`/`**`
/// emphasis markers, stripped trailing whitespace, a single trailing newline —
/// fenced-code and inline-code content untouched. **Semantics-preserving by
/// construction**: every normalization is applied only where the line-based
/// reading is unambiguous, anything doubtful is preserved byte-for-byte, and
/// `render(format(x)) == render(x)` plus idempotence are property-tested over
/// the golden corpus (`tests/format_property.rs`). Only an explicit format
/// command (or the format-on-mode-switch setting) triggers this — never a
/// keystroke, so ADR 0014 exact-preservation is unaffected otherwise.
pub fn format_source(source: &str, opts: &FormatOpts) -> FormatResult {
    format::format_source(source, opts)
}

/// Rewrite every heading in `source` to one spelling (036 · R19 · 2) — the
/// one function behind the setting's three moments: a document is normalised
/// on OPEN, the toggle INSERTS in the style, and the same normalisation runs
/// before the bytes go out on SAVE.
///
/// [`HeadingStyle::Atx`] rewrites a setext heading to `# ` / `## `, joining a
/// multi-line paragraph by its soft breaks. [`HeadingStyle::Setext`] rewrites
/// H1 and H2 to an underline as long as the text (never shorter than three)
/// and leaves H3–H6 as ATX; a heading directly under prose gains the blank
/// line that keeps its text from becoming that paragraph's lazy tail.
/// Fenced code and frontmatter are copied through untouched, line
/// terminators are preserved, and the result is a fixed point: running it
/// again changes nothing. Never errors.
pub fn canonicalise_headings(source: &str, style: HeadingStyle) -> String {
    heading_style::canonicalise_headings(source, style)
}

// --- GFM table model (#722, ADR 0017 decision 3) ---
//
// The shared parse / serialize / structural-edit ops for the interactive
// Visual / Rich-mode table widget — the single source of truth that replaces
// the former TypeScript and Swift copies in the host apps. See
// [`table`] for the dialect + canonical-form contract.

/// Parse one block's source as a GFM pipe table; `None` when it isn't one (see
/// [`table::parse`]).
pub fn parse_gfm_table(source: &str) -> Option<GfmTable> {
    table::parse(source)
}

/// Serialize a table to its canonical GFM source (see [`table::serialize`]).
pub fn serialize_gfm_table(table: &GfmTable) -> String {
    table::serialize(table)
}

/// Terminal-style display width of `text` — the cosmetic pipe-alignment metric
/// (see [`table::display_width`]).
pub fn table_display_width(text: &str) -> u32 {
    table::display_width(text)
}

/// Normalize an in-flight cell edit to trimmed single-line text, the same way
/// [`table_set_cell`] will (see [`table::normalize_cell_text`]). A surface uses
/// this to detect a no-op edit before committing.
pub fn table_normalize_cell_text(text: &str) -> String {
    table::normalize_cell_text(text)
}

/// Replace one cell's text (normalized); `None` out of range (see
/// [`table::set_cell`]).
pub fn table_set_cell(table: &GfmTable, row: i32, col: i32, text: &str) -> Option<GfmTable> {
    table::set_cell(table, row, col, text)
}

/// Insert an empty body row at grid `index` (see [`table::insert_row`]).
pub fn table_insert_row(table: &GfmTable, index: i32) -> Option<GfmTable> {
    table::insert_row(table, index)
}

/// Delete the body row at grid `index` (see [`table::delete_row`]).
pub fn table_delete_row(table: &GfmTable, index: i32) -> Option<GfmTable> {
    table::delete_row(table, index)
}

/// Insert an empty, unaligned column at `index` (see [`table::insert_column`]).
pub fn table_insert_column(table: &GfmTable, index: i32) -> Option<GfmTable> {
    table::insert_column(table, index)
}

/// Delete the column at `index`; `None` if it's the last (see
/// [`table::delete_column`]).
pub fn table_delete_column(table: &GfmTable, index: i32) -> Option<GfmTable> {
    table::delete_column(table, index)
}

/// Set one column's alignment (see [`table::set_column_align`]).
pub fn table_set_column_align(table: &GfmTable, index: i32, align: TableAlign) -> Option<GfmTable> {
    table::set_column_align(table, index, align)
}

/// Move a body row from `from` to `to` (see [`table::move_row`]).
pub fn table_move_row(table: &GfmTable, from: i32, to: i32) -> Option<GfmTable> {
    table::move_row(table, from, to)
}

/// Move a column from `from` to `to` (see [`table::move_column`]).
pub fn table_move_column(table: &GfmTable, from: i32, to: i32) -> Option<GfmTable> {
    table::move_column(table, from, to)
}

// --- GFM task-list model (#689, unified in #1127) ---
//
// The shared line probe / block detection / checkbox toggle that replaces the
// former TypeScript (`task-list.ts`), Swift
// (`RichPresentation.swift` probe), and `block_toggle.rs` copies. See
// [`task_list`] for the dialect contract.

/// Whether `line` is a GFM task-list line (`- [ ] foo` / `- [x] foo`, or the
/// bare `- [ ]` ending its line); see [`task_list::is_task_line`].
pub fn is_task_line(line: &str) -> bool {
    task_list::is_task_line(line)
}

// --- pp-block typed fences (B3, #1625) ---
//
// The Wiki non-markdown block grammar: a fenced code block whose info string is
// `pp-block type=… [variant=…]`, carrying a per-kind hand-editable payload. See
// [`pp_block`] for the grammar, the curated catalog, and the fallback contract.

/// Parse one block's source as a `pp-block` typed fence, or `None` when it
/// isn't one — including every *malformed* pp-block (unknown type/variant, a
/// payload violating the kind's mini-syntax, an unterminated fence), which the
/// surface renders as an ordinary code fence, never an error (see
/// [`pp_block::parse_pp_block`]).
pub fn parse_pp_block(block_source: &str) -> Option<PpBlock> {
    pp_block::parse_pp_block(block_source)
}

/// The markdown degrade for a `pp-block` source — the parsed block's declared
/// fallback (checklist → task list, callout → quote, card → table, schedule →
/// dated list, embed → link), or `None` when the source is not a well-formed
/// pp-block (the exporter keeps the fence verbatim). The B5 dialect export
/// (#1635) consumes this (see [`pp_block::pp_block_fallback`]).
pub fn pp_block_fallback(block_source: &str) -> Option<String> {
    pp_block::pp_block_fallback(block_source)
}

/// Parse a block source as a GFM task list, or `None` when it isn't one (every
/// non-blank line must be a task line); see [`task_list::parse_task_list`].
pub fn parse_task_list(source: &str) -> Option<Vec<TaskListItem>> {
    task_list::parse_task_list(source)
}

/// Toggle the `index`-th task line's checkbox in `source` (see
/// [`task_list::toggle_task_line`]).
pub fn toggle_task_line(source: &str, index: i32) -> String {
    task_list::toggle_task_line(source, index)
}

/// Canonicalise headings while retaining original-to-converted code-point positions.
/// Copied content maps exactly; removed syntax collapses to the surrounding content.
pub fn canonicalise_headings_mapped(source: &str, style: HeadingStyle) -> FormatResult {
    heading_style::canonicalise_headings_mapped(source, style)
}

/// Choose where a paragraph's lines break so that they end evenly, and the
/// small spacing change each line takes. The text is never justified.
///
/// The caller measures the words at natural spacing and lays the lines out.
/// The lines cover every word in order. The result is empty for no words, or
/// for a width that is negative or not finite. A word wider than the measure
/// gets a line of its own and overflows it.
pub fn even_lines(words: &[MeasuredWord], opts: &EvenLinesOpts) -> Vec<EvenLine> {
    line_breaks::even_lines(words, opts)
}

#[cfg(test)]
mod tests {
    use super::*;

    // The crate's public facade is what every surface actually calls, and a
    // delegator that forwards to the wrong module is a bug no module-level test
    // can see. These two pin the facade for the entries that had none.

    #[test]
    fn the_footnote_and_frontmatter_facade_forwards_to_its_modules() {
        const DOC: &str =
            "---\ntitle: Terns\n---\n\nCounts[^north] and method[^m].\n\n[^m]: Fixed route.\n[^north]: North only.\n";

        // Ordinals come from FIRST REFERENCE order, so `north` is 1 even though
        // it is defined second — the whole reason these three exist.
        assert_eq!(footnote_labels(DOC), ["north", "m"]);
        let refs = footnote_references(DOC);
        assert_eq!(refs.len(), 2);
        assert_eq!(refs[0].label, "north");
        assert_eq!(refs[0].ordinal, 1);
        // Definitions keep the FILE's order, never the ordinal order.
        let defs = footnote_definitions(DOC);
        assert_eq!(
            defs.iter().map(|d| d.label.as_str()).collect::<Vec<_>>(),
            ["m", "north"]
        );

        let fm = frontmatter(DOC).expect("the document opens with a fence");
        assert_eq!(fm.entries.len(), 1);
        assert_eq!(fm.entries[0].key, "title");
        assert_eq!(fm.entries[0].value, "Terns");
        assert!(frontmatter("no fence here\n").is_none());
    }

    #[test]
    fn the_table_facade_forwards_every_grid_edit() {
        let t = parse_gfm_table("| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |")
            .expect("a well-formed GFM table");
        // Each of these is a one-line delegator; asserting the SHAPE it returns
        // is what proves it forwarded to the operation its name promises.
        // `cells[0]` is the HEADER, so every row index here is 1-based and the
        // header is not deletable — index 0 returns `None`, which is itself the
        // contract worth pinning.
        assert_eq!(
            table_insert_row(&t, 1).unwrap().cells.len(),
            t.cells.len() + 1
        );
        assert!(table_delete_row(&t, 0).is_none(), "the header is not a row");
        assert_eq!(
            table_delete_row(&t, 1).unwrap().cells.len(),
            t.cells.len() - 1
        );
        assert_eq!(
            table_insert_column(&t, 1).unwrap().align.len(),
            t.align.len() + 1
        );
        assert_eq!(
            table_delete_column(&t, 0).unwrap().align.len(),
            t.align.len() - 1
        );
        assert_eq!(
            table_set_column_align(&t, 0, TableAlign::Right)
                .unwrap()
                .align[0],
            TableAlign::Right
        );
        // A move REORDERS without changing the count — the property that tells
        // it apart from an insert/delete pair.
        let moved = table_move_row(&t, 1, 2).unwrap();
        assert_eq!(moved.cells.len(), t.cells.len());
        assert_eq!(moved.cells[2], t.cells[1]);
        let swapped = table_move_column(&t, 0, 1).unwrap();
        assert_eq!(swapped.align.len(), t.align.len());
        assert_eq!(swapped.cells[0][1], t.cells[0][0]);
    }

    #[test]
    fn the_reader_s_pen_toggles_like_every_other_pair() {
        // `==` is an ordinary inline delimiter, which is exactly why the pen
        // costs one enum variant rather than a grammar of its own.
        let on = toggle_inline(
            "marked text",
            Range { start: 0, end: 11 },
            InlineMark::Highlight,
        );
        assert_eq!(on.new_source, "==marked text==");
        let off = toggle_inline(
            "==marked text==",
            Range { start: 2, end: 13 },
            InlineMark::Highlight,
        );
        assert_eq!(off.new_source, "marked text");
    }

    #[test]
    fn notation_marks_toggle_on_their_own_single_delimiters() {
        assert_eq!(
            toggle_inline("H2O", Range { start: 1, end: 2 }, InlineMark::Subscript).new_source,
            "H~2~O"
        );
        assert_eq!(
            toggle_inline("x2", Range { start: 1, end: 2 }, InlineMark::Superscript).new_source,
            "x^2^"
        );
        assert_eq!(
            toggle_inline("x = 1", Range { start: 0, end: 5 }, InlineMark::InlineMath).new_source,
            "$x = 1$"
        );
        // And back off again — one delimiter each side, removed the same way.
        assert_eq!(
            toggle_inline("H~2~O", Range { start: 2, end: 3 }, InlineMark::Subscript).new_source,
            "H2O"
        );
    }

    #[test]
    fn subscript_does_not_eat_a_strikethrough() {
        // THE run guard's reason for existing. `~` is a prefix of `~~`, so
        // without it "apply subscript to struck text" would strip one tilde
        // from each side and silently turn the strike into a subscript.
        let r = toggle_inline(
            "~~struck~~",
            Range { start: 2, end: 8 },
            InlineMark::Subscript,
        );
        assert_eq!(r.new_source, "~~~struck~~~", "additive, never destructive");
    }

    #[test]
    fn italic_does_not_eat_a_bold_pair_either() {
        // The same guard, on the collision that predates the notation marks:
        // `*` is a prefix of `**`. Italicising bold text used to unwrap it.
        let r = toggle_inline("**bold**", Range { start: 2, end: 6 }, InlineMark::Italic);
        assert_eq!(r.new_source, "***bold***");
    }

    #[test]
    fn toggle_wraps_a_partial_selection() {
        // "hello" → select "ell" → bold
        let r = toggle_inline("hello", Range { start: 1, end: 4 }, InlineMark::Bold);
        assert_eq!(r.new_source, "h**ell**o");
        assert_eq!(r.selection, Range { start: 3, end: 6 });
    }

    #[test]
    fn toggle_removes_existing_mark() {
        // "h**ell**o" → select inner "ell" → bold again removes it
        let r = toggle_inline("h**ell**o", Range { start: 3, end: 6 }, InlineMark::Bold);
        assert_eq!(r.new_source, "hello");
        assert_eq!(r.selection, Range { start: 1, end: 4 });
    }

    #[test]
    fn toggle_italic_and_strike_use_their_delimiters() {
        assert_eq!(
            toggle_inline("ab", Range { start: 0, end: 2 }, InlineMark::Italic).new_source,
            "*ab*"
        );
        assert_eq!(
            toggle_inline("ab", Range { start: 0, end: 2 }, InlineMark::Strike).new_source,
            "~~ab~~"
        );
    }

    #[test]
    fn toggle_at_block_edges_and_empty_selection() {
        // whole-line selection
        let r = toggle_inline("done", Range { start: 0, end: 4 }, InlineMark::Bold);
        assert_eq!(r.new_source, "**done**");
        assert_eq!(r.selection, Range { start: 2, end: 6 });
        // empty selection inserts an empty mark with the caret between delimiters
        let e = toggle_inline("", Range { start: 0, end: 0 }, InlineMark::Italic);
        assert_eq!(e.new_source, "**");
        assert_eq!(e.selection, Range { start: 1, end: 1 });
    }

    #[test]
    fn toggle_clamps_out_of_bounds_ranges() {
        let r = toggle_inline("hi", Range { start: 5, end: 9 }, InlineMark::Bold);
        assert_eq!(r.new_source, "hi****");
    }

    #[test]
    fn opts_default_to_four_space_tabs() {
        assert_eq!(SegmentOpts::default().tab_width, 4);
        assert_eq!(MapOpts::default().tab_width, 4);
        assert_eq!(RenderOpts::default().tab_width, 4);
    }
}
