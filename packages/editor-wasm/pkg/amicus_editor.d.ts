/* tslint:disable */
/* eslint-disable */
/**
 * A Daylight ink role, by NAME. Each home resolves it against its own theme:
 * `fg` is the web\'s `--ink`, `accent` the web\'s `--accent-ink` (the accent as
 * TEXT, 022 · 1f), `hashtagFg` the web\'s `--hashtag-ink`.
 */
export type InkToken = "fg" | "fgMuted" | "fgFaint" | "accent" | "link" | "hashtagFg" | "labelAmber" | "labelBlue" | "labelClay" | "labelMoss" | "labelPlum" | "labelSlate" | "labelTeal";

/**
 * A bidirectional raw-markdown ↔ visual offset map (the StyledBuffer port). A
 * span table: visible runs map one-to-one, collapsed delimiter runs occupy
 * source but zero visual width. Serializes cheaply across wasm / UniFFI as a
 * flat list of [`Segment`]s.
 */
export interface OffsetMap {
    /**
     * The ordered, contiguous runs covering the whole source.
     */
    segments: Segment[];
    /**
     * Total source length in characters.
     */
    sourceLen: number;
    /**
     * Total visual length in characters.
     */
    visualLen: number;
}

/**
 * A block-level affordance that overrides seamless concealment: the surface
 * renders an interactive widget / raw escape hatch instead of concealed text.
 * When non-[`RichAffordance::None`], the [`RichProjection`] is a single run
 * over the whole block — copied, and equal to the block source, for every
 * affordance except [`RichAffordance::Frontmatter`], whose run is SUBSTITUTED
 * by its micro-label (design 016 · 4: metadata is not prose, so the reading
 * column does not show it as prose).
 */
export type RichAffordance = "none" | "table" | "codeFence" | "image" | "ppBlock" | "frontmatter" | "mathBlock";

/**
 * A block-level command [`toggle_block`] can apply or remove.
 */
export type BlockToggle = "heading1" | "heading2" | "heading3" | "heading4" | "heading5" | "heading6" | "headingNext" | "bulletList" | "orderedList" | "taskList" | "quote" | "codeFence";

/**
 * A half-open character range `[start, end)` into a source string. All editor
 * offsets are character offsets, not byte offsets.
 */
export interface Range {
    /**
     * Inclusive start character offset.
     */
    start: number;
    /**
     * Exclusive end character offset.
     */
    end: number;
}

/**
 * A paragraph\'s words for [`even_lines`] (a bare `Vec` is not a wasm-bindgen
 * parameter type).
 */
export interface MeasuredParagraph {
    /**
     * The words, in order.
     */
    words: MeasuredWord[];
}

/**
 * A parsed GFM table: a rectangular grid whose row 0 is the header.
 *
 * `align.len()` is the column count; every row in `cells` has `align.len()`
 * cells. Cell text is trimmed, single-line, with `\\|` decoded to `|` (other
 * backslash escapes stay verbatim — they are inline-markdown content).
 */
export interface GfmTable {
    /**
     * Per-column alignment; `align.len()` is the column count.
     */
    align: TableAlign[];
    /**
     * Grid rows — `cells[0]` is the header; every row has `align.len()` cells.
     */
    cells: string[][];
}

/**
 * A parsed `pp-block`: the typed payload a `WikiBlock` renderer consumes,
 * plus the block\'s derived markdown [fallback](PpBlock::fallback). A flat
 * record with per-kind optional fields (the crate\'s cross-binding
 * convention — tagged payload unions don\'t cross tsify/UniFFI cleanly):
 * `variant` is set for `callout`, `title`/`items` for `checklist`, `rows`
 * for `card`/`schedule`, `asset` for `embed`, and `body` carries the callout
 * body text.
 */
export interface PpBlock {
    /**
     * The block\'s catalog kind.
     */
    kind: PpBlockKind;
    /**
     * Canonical callout variant (`info` / `warning` / `success`); `None` for
     * every other kind. An absent `variant=` on a callout defaults to `info`.
     */
    variant?: string;
    /**
     * The title of a checklist, tasks and log block (its optional leading
     * non-task line; a live block\'s one payload line); `None` when untitled
     * and for every other kind.
     */
    title?: string;
    /**
     * Checklist items (empty for every other kind).
     */
    items: PpChecklistItem[];
    /**
     * Card / schedule rows (empty for every other kind).
     */
    rows: PpBlockRow[];
    /**
     * The callout body (payload text, trimmed of blank edge lines); empty
     * for every other kind.
     */
    body: string;
    /**
     * The embed\'s asset ref (e.g. `.assets/9f31c2ae.png`); `None` for every
     * other kind.
     */
    asset?: string;
    /**
     * The tasks block\'s project filter (an id, or a title slug); `None`
     * for every other kind and for an unfiltered tasks block.
     */
    project?: string;
    /**
     * The tasks block\'s tag filter, without a leading `#`.
     */
    tag?: string;
    /**
     * The log block\'s day, `YYYY-MM-DD`; `None` for every other kind.
     */
    date?: string;
    /**
     * The block\'s derived markdown degrade — what a dialect export (B5
     * #1635) or a plain-markdown consumer substitutes for the fence.
     */
    fallback: string;
}

/**
 * A parsed fenced block. Ranges use the core\'s character-offset convention;
 * `closing_range` is absent for a valid but unterminated block.
 */
export interface FenceBlock {
    /**
     * Zero to three leading ASCII spaces from the opening line.
     */
    indent: string;
    /**
     * The opening fence\'s marker kind.
     */
    delimiter: FenceDelimiter;
    /**
     * Number of marker characters in the opening fence.
     */
    delimiterLen: number;
    /**
     * Trimmed info string after the opening delimiter.
     */
    info: string;
    /**
     * First language token in the info string, or empty when absent.
     */
    language: string;
    /**
     * Exact info-string suffix after `language`, including its separator.
     */
    infoSuffix: string;
    /**
     * Opening line in character offsets, excluding its newline.
     */
    openingRange: Range;
    /**
     * Fence body in character offsets, including the newline immediately
     * before a closing fence when one is present.
     */
    bodyRange: Range;
    /**
     * Closing line in character offsets, excluding its newline; absent for an
     * unterminated fence.
     */
    closingRange?: Range;
}

/**
 * A single document block with its source range and structural kind.
 */
export interface Block {
    /**
     * The block\'s character range in the source.
     */
    sourceRange: Range;
    /**
     * The same block range measured in UTF-16 code units, ready for native
     * text APIs without a second full-document scan per block.
     */
    sourceUtf16: Range;
    /**
     * The block\'s structural kind.
     */
    kind: BlockKind;
}

/**
 * A target flavor [`export_to_dialect`] serializes to (decision 12: the 1.0
 * set is GFM, strict CommonMark, and HTML — Obsidian/MDX/Pandoc are out).
 */
export type ExportDialect = "gfm" | "commonMark" | "html";

/**
 * A wash BEHIND a span, by name. One today: the reader\'s-pen highlight.
 */
export type WashToken = "accent2Soft";

/**
 * Ambient inputs for [`export_to_dialect`]. Hashtags, `@mentions`, and task
 * facets are **never** rewritten (decision 11) — they are literal text in the
 * stored document, so there is deliberately no option for them.
 */
export interface ExportOpts {
    /**
     * The wiki-link resolver map (id → path/title). Empty = nothing resolves,
     * every `[[…]]` stays verbatim (markdown) / plain text (HTML).
     */
    wikilinks: WikilinkTarget[];
    /**
     * Image handling mode (see [`ImageExportMode`]).
     */
    imageMode: ImageExportMode;
    /**
     * Image source replacements applied under `InlineDataUri` /
     * `BundleRelative` (ignored under `KeepRef`).
     */
    imageMap: ImageMapping[];
    /**
     * Soft-break hardening policy (see [`SoftBreakPolicy`]).
     */
    softBreaks: SoftBreakPolicy;
    /**
     * HTML only: wrap the fragment in a minimal standalone document
     * (`<!doctype html>` + `<meta charset>` + `<title>`; no scripts, no
     * external refs — CSP-irrelevant).
     */
    standalone: boolean;
    /**
     * The `<title>` for a standalone HTML document; `None` falls back to
     * \"Untitled\". Ignored for markdown targets.
     */
    title?: string;
}

/**
 * Ambient inputs for [`format_source`].
 */
export interface FormatOpts {
    /**
     * Columns per tab when measuring indentation (the ≥4-column
     * indented-code guard).
     */
    tabWidth: number;
    /**
     * The heading spelling the surface writes in (036 · R19 · 2), or `None`
     * for a surface that has not adopted the setting — which reads as
     * [`HeadingStyle::Atx`], today\'s behaviour, and is why the field is an
     * `Option`: UniFFI\'s proc-macro path has no enum-literal default, and
     * `None` is the one default every binding can spell.
     *
     * Format itself never converts a heading — [`format_source`] preserves
     * either spelling. The field rides on this record so one options object
     * reaches every surface; [`canonicalise_headings`] is what spends it.
     */
    headingStyle?: HeadingStyle;
}

/**
 * Ambient inputs for [`highlight_spans`] — the grammars whose recognition is
 * the author\'s decision rather than the parser\'s (design 014).
 *
 * Two of the 014 constructs cannot be recognised unconditionally without making
 * ordinary prose worse, and both failure modes are ordinary rather than exotic:
 * a lone `~` in \"takes ~5 min\" is \"about\", and a `$` in \"cost $40 in fuel\" is
 * money. Neither is an edge case; each is most prose that mentions a duration
 * or a price. So the grammar is off until the document or the reader asks for
 * it, and the switch reaches the ONE scanner rather than being re-decided per
 * surface.
 */
export interface HighlightOpts {
    /**
     * Treat `^raised^` and `~lowered~` as notation. Off by default.
     * `==highlight==` is NOT gated by this: `==` is not a sequence prose
     * produces by accident, so it needs no permission.
     *
     * All three carry UniFFI defaults, so a surface that has not adopted the
     * 014 grammars can write `HighlightOpts()` and get the suite\'s answer
     * rather than an empty one. Since 029 · session 2 that is no longer the
     * pre-014 behaviour: this one still defaults OFF, while `inline_math` and
     * `soft_wrap` default ON (Rules 3 and 2). The flip IS the ruling — a
     * surface that wants the old drawing now has to ask for it.
     */
    marksNotation: boolean;
    /**
     * Treat `$…$` inside a sentence as math. **On by default** since 029 ·
     * session 2 · Rule 3 (#2675) — 014\'s money guard is what makes that safe,
     * so `$40 and $60` is still prose. Display math (`$$…$$` on its own lines,
     * or a ```` ```math ```` fence) is unambiguous and is never gated.
     */
    inlineMath?: boolean;
    /**
     * Whether a newline INSIDE a paragraph is the soft break CommonMark says
     * it is — see [`RichOpts::soft_wrap`], which is where it does its work.
     *
     * Deliberately inert in the scanner (#2674). Source mode\'s whole promise
     * is that it shows the author\'s line discipline, so the span boundaries
     * this function reports do not move when the switch flips; the projection
     * alone decides what to DO with the newline span it already receives. The
     * field rides here anyway so the document\'s grammar stays ONE bundle a
     * surface states once — the same reason [`RichOpts::highlight_opts`]
     * exists at all.
     */
    softWrap?: boolean;
    /**
     * Whether `source` starts at the document\'s first character. Only then can
     * a leading `---` be a frontmatter fence rather than a thematic break —
     * the projection classifies one block at a time and would otherwise have
     * no way to tell the two apart.
     */
    docStart: boolean;
}

/**
 * Ambient inputs for [`offset_map`].
 */
export interface MapOpts {
    /**
     * Columns per tab (reserved; offset mapping is currently tab-agnostic).
     */
    tabWidth: number;
}

/**
 * Ambient inputs for [`render_model`].
 */
export interface RenderOpts {
    /**
     * Columns per tab (reserved for future indentation-sensitive rendering).
     */
    tabWidth: number;
}

/**
 * Ambient inputs for [`rich_projection`].
 */
export interface RichOpts {
    /**
     * Columns per tab when classifying list indentation (block-kind detection).
     */
    tabWidth: number;
    /**
     * Whether the block is being edited in the **task quick-add capture**
     * context (#1075). When set, recognized facet tokens
     * (`!due`/`>defer`/`~estimate`/`*energy`) in plain body text are styled as
     * inline [`RichClass::FacetPill`] runs. Off everywhere else (wiki, edit,
     * note mode), so a stray `!` / `*emphasis*` in ordinary prose is untouched.
     */
    taskCapture: boolean;
    /**
     * Treat `^raised^` / `~lowered~` as notation — [`HighlightOpts::marks_notation`].
     *
     * These four carry UniFFI defaults so a native surface that has not
     * adopted the 014 grammars keeps compiling. Two of the four default ON
     * since 029 · session 2 (Rules 2 and 3), so the default is no longer \"what
     * it did before\" — it is the suite\'s current answer. For THIS one off is
     * still right, and still not a placeholder: it is the correct answer for a
     * surface with nowhere to read the preference from.
     */
    marksNotation: boolean;
    /**
     * Treat `$…$` inside a sentence as math — [`HighlightOpts::inline_math`].
     */
    inlineMath?: boolean;
    /**
     * Render a newline inside a paragraph as the SOFT break CommonMark says it
     * is — one space — rather than as a line break. **On by default** since
     * 029 · session 2 · Rule 2 (#2674).
     *
     * Design 029 · F2 (#2674) found the same paragraph breaking mid-sentence on
     * all six surfaces, and the reason it was six-for-six is that it was never
     * six decisions: decision 13 set `breaks: true` for the whole suite, and
     * the export path (`SoftBreakPolicy`, the HTML `<br>` joins) is built on
     * \"a soft break is a visible break\" throughout. Visual mode agrees with
     * read mode and with both exports; making Visual alone disagree would swap
     * one inconsistency for a worse one.
     *
     * So this is a **preference** rather than a repair — but Rule 2 ruled which
     * way it points. The reader who hard-wraps their markdown at 80 columns is
     * most of the people who write markdown in a text editor, and under the old
     * default they were the ones paying; on gives them a filled measure, and a
     * document or a surface that wants the visible break says so. The switch
     * reaches the ONE projection rather than being re-decided per surface.
     *
     * Three things it deliberately does NOT do:
     *
     *   • **It never touches source mode.** The author\'s line discipline is
     *     the whole point there.
     *   • **It never swallows an author\'s HARD break.** Two trailing spaces or
     *     a trailing backslash still break the line, because the author asked
     *     for a break in the bytes.
     *   • **It only joins PARAGRAPH prose.** A list item never joins the next
     *     item, a heading never joins the prose under it, and a quote line
     *     never joins its neighbour — a soft break exists only inside a
     *     paragraph\'s inline content, and the seam has to prove the following
     *     line CONTINUES the same paragraph before it collapses.
     */
    softWrap?: boolean;
    /**
     * Whether this block is the document\'s FIRST block, which is the only
     * place a `---` can open frontmatter — [`HighlightOpts::doc_start`].
     */
    docStart: boolean;
    /**
     * Every footnote label in the document, in the order its first reference
     * appears — [`footnote_labels`]. A reference\'s ordinal is its label\'s
     * 1-based position here, which is why the projection needs the whole
     * document\'s list to render one block: a footnote is the only construct
     * where two distant parts of one document refer to each other.
     *
     * Empty (the default) means no footnote is resolvable, so every reference
     * projects as an unresolved one. A definition whose label is absent from
     * this list is a note nothing references — it keeps its place and takes a
     * dash instead of a number.
     */
    footnoteLabels: string[];
    /**
     * Whether a frontmatter block SUBSTITUTES itself with the
     * `Metadata · N keys` micro-label in the reading column (design 014 · 1),
     * or is simply not there.
     *
     * **On by default**, which is the pre-018 behaviour and the right answer
     * for a surface with no other place to say a document has metadata.
     *
     * Design 018 · S2 · 4 turns it off for Sprig Edit\'s macOS window, and the
     * reason is specific to that surface rather than general: 017 · 4 shipped
     * an inspector whose Metadata pane lists the same keys, so the label and
     * the fields were on screen together (the 018 audit, §10) — one of them a
     * count the reader cannot act on. 018 moves the count into the window\'s
     * header state line, where it is also the door to the pane, and the
     * reading column then shows nothing at all for frontmatter.
     *
     * A surface WITHOUT that pane must leave this on: with no label and no
     * pane, a block of YAML is read as the document\'s first sentence, which is
     * the exact mis-render design 014 existed to fix.
     *
     * The block is still claimed as [`RichAffordance::Frontmatter`] either
     * way — the classification is about what the bytes ARE, and only the
     * projected run changes.
     */
    frontmatterLabel?: boolean;
}

/**
 * Ambient inputs for [`segment`]. Pass [`SegmentOpts::default`] for the common
 * case (4-space tabs).
 */
export interface SegmentOpts {
    /**
     * Columns per tab when measuring list indentation.
     */
    tabWidth: number;
}

/**
 * Ambient inputs for [`toggle_block_with`].
 */
export interface BlockToggleOpts {
    /**
     * The spelling a heading toggle writes (036 · R19 · 2); `None` reads as
     * [`HeadingStyle::Atx`], which is what [`toggle_block`] always writes.
     */
    headingStyle?: HeadingStyle;
}

/**
 * An inline formatting mark that [`toggle_inline`] can apply or remove.
 */
export type InlineMark = "bold" | "italic" | "strike" | "code" | "highlight" | "superscript" | "subscript" | "inlineMath";

/**
 * Document outline and inexpensive reading-position facts.
 */
export interface DocumentOutline {
    /**
     * Headings and non-prose block landmarks in document order.
     */
    entries: OutlineEntry[];
    /**
     * Number of fence, table, and display-math rows.
     */
    blockCount: number;
    /**
     * Number of heading rows.
     */
    headingCount: number;
    /**
     * Whitespace-delimited reading-estimate word count.
     */
    words: number;
    /**
     * Document length in character offsets.
     */
    sourceLen: number;
    /**
     * Document length in UTF-16 code units.
     */
    sourceUtf16Len: number;
}

/**
 * Effective optional grammar after applying document frontmatter over the
 * caller\'s preferences.
 */
export interface DocumentGrammar {
    /**
     * Whether marks notation is active.
     */
    marksNotation: boolean;
    /**
     * Whether inline math is active.
     */
    inlineMath: boolean;
    /**
     * Whether paragraph soft breaks render as spaces.
     */
    softWrap: boolean;
}

/**
 * Everything a floating toolbar renders its state from — the Trellis
 * `ToolbarState` fields (`active_styles` / `heading_level` / `in_block_quote`
 * / `in_code_block`) as pure values, plus the list-kind and link context
 * Trellis lacked (ADR 0016 decision 2 names \"list/quote/fence context\").
 *
 * **Multi-line selections:** block context (heading level, quote, fence, list
 * kind) comes from the line containing the range **start** — the Trellis
 * convention. Inline-mark flags are evaluated over the whole selection, so a
 * selection spanning lines reports no active inline mark (no inline mark
 * spans a newline).
 */
export interface SelectionContext {
    /**
     * The selection is inside (or exactly bracketed by) `**…**` / `***…***`.
     */
    bold: boolean;
    /**
     * The selection is inside `*…*` — or inside `***…***`, which is
     * bold+italic (the Trellis `BoldItalic` rule).
     */
    italic: boolean;
    /**
     * The selection is inside `~~…~~`.
     */
    strike: boolean;
    /**
     * The selection is inside `==…==` (design 014 · 4), so the toolbar\'s
     * highlight button reads pressed and ⌘⇧H would remove the mark.
     *
     * Defaulted across the FFI so a surface that builds a neutral context by
     * hand — a test fake, a shell that has not adopted the pen — keeps
     * compiling, and reads \"not highlighted\", which is what it means.
     */
    highlight: boolean;
    /**
     * The selection is inside `` `…` `` (inline code only — fenced-block
     * content reports [`SelectionContext::in_code_fence`] instead).
     */
    inlineCode: boolean;
    /**
     * The selection is inside a `[text](url)` inline link.
     */
    inLink: boolean;
    /**
     * ATX heading level 1–6 of the selection\'s start line; `0` when the line
     * is not a heading.
     */
    headingLevel: number;
    /**
     * The selection\'s start line is a block-quote line (`> …` or a bare `>`).
     */
    inBlockQuote: boolean;
    /**
     * The selection\'s start line is inside a fenced code block (content or
     * closing-fence line; the opening-fence line itself is *outside* — the
     * Trellis `detect_code_block` convention). When `true`, heading / quote /
     * list context are suppressed (fence content is inert).
     */
    inCodeFence: boolean;
    /**
     * The list classification of the selection\'s start line.
     */
    listKind: ListKind;
}

/**
 * How close to a rectangle the lines are pulled.
 */
export type LineEvenness = "natural" | "meticulous";

/**
 * How exported image references are handled (B5 §2.3, riding the B1 asset
 * model). The serializer itself only *applies* the caller-supplied
 * [`ExportOpts::image_map`]; the mode says which sources the caller mapped.
 */
export type ImageExportMode = "keepRef" | "inlineDataUri" | "bundleRelative";

/**
 * How much colour Source carries — a reader\'s setting,
 * `edit.settings.sourceHighlighting` on every home (036 · R18).
 *
 * Named `SourceIntensity` rather than the homes\' own `SourceHighlighting`
 * because Apple\'s and Windows\' settings enums already hold that name (with a
 * persisted wire id the generated enum cannot carry); each home maps its
 * setting onto this at the call.
 */
export type SourceIntensity = "full" | "quiet";

/**
 * How much of a frontmatter value the inspector can safely offer a typed
 * editor for. **Tier 2** of design 014 · 08: typed where unambiguous, text
 * everywhere else.
 *
 * Tier 3 — a select for `status`, a stepper for a number — was rejected there
 * and is rejected here: a select needs a vocabulary the file does not declare,
 * so it either forbids a value the author is allowed to write or lies about
 * being closed. Numbers are [`FrontmatterValueKind::Text`] for the same reason:
 * a stepper buys nothing and a typo silently changes the type.
 */
export type FrontmatterValueKind = "sequence" | "boolean" | "date" | "null" | "text" | "opaque";

/**
 * How one [`RichRun`] relates its source slice to its rich presentation slice.
 * Payload-free (the crate\'s cross-binding enum convention); styling rides on
 * [`RichRun::class`] and any substitution text on [`RichRun::text`].
 */
export type RichRunKind = "copied" | "concealed" | "substituted";

/**
 * Kind of navigable fact represented in a document outline.
 */
export type OutlineKind = "heading" | "fence" | "table" | "math";

/**
 * Marker used by a fenced code block.
 */
export type FenceDelimiter = "backtick" | "tilde";

/**
 * One `[^label]: …` definition at the foot of the document.
 */
export interface FootnoteDefinition {
    /**
     * The author\'s label, without `[^` and `]:`.
     */
    label: string;
    /**
     * The `[^label]:` marker\'s span, including the space after the colon.
     */
    marker: Range;
    /**
     * The definition\'s whole span: the marker line plus any indented
     * continuation lines that belong to it.
     */
    range: Range;
    /**
     * The note\'s text, marker excluded — what the peek shows and edits.
     */
    text: string;
    /**
     * This note\'s ordinal, or `0` when nothing references it.
     */
    ordinal: number;
}

/**
 * One `[^label]` reference in the prose.
 */
export interface FootnoteReference {
    /**
     * The author\'s label, without `[^` and `]`.
     */
    label: string;
    /**
     * The whole `[^label]` token\'s span in the document.
     */
    range: Range;
    /**
     * 1-based ordinal in document order.
     */
    ordinal: number;
}

/**
 * One `key: value` row of a `card` (label/value) or `schedule` (date/item)
 * block, split at the row\'s first colon.
 */
export interface PpBlockRow {
    /**
     * The label (card) / date (schedule) — the text before the first colon.
     */
    label: string;
    /**
     * The value (card) / item (schedule) — the text after the first colon.
     */
    value: string;
}

/**
 * One checklist item: its text and done state.
 */
export interface PpChecklistItem {
    /**
     * The item text (after the `- [ ] ` marker).
     */
    text: string;
    /**
     * Whether the item is checked (`- [x]` / `- [X]`).
     */
    done: boolean;
}

/**
 * One classified source-mode span from [`highlight_spans`]. Spans are sorted
 * by start, non-overlapping, and together cover every character of the source.
 */
export interface HighlightSpan {
    /**
     * The span\'s character range in the source.
     */
    range: Range;
    /**
     * The same span measured in UTF-16 code units for NSRange/Java/C# text
     * APIs. Supplying both coordinate spaces prevents each surface from
     * rebuilding and rescanning an identical conversion table.
     */
    rangeUtf16: Range;
    /**
     * The span\'s token classification.
     */
    kind: HighlightClass;
    /**
     * Heading level 1–6 when `kind` is [`HighlightClass::HeadingText`];
     * `None` for every other class.
     */
    headingLevel?: number;
}

/**
 * One exported-image source replacement: an `![alt](src)` whose `src` matches
 * is rewritten to `replacement` (a data URI or a bundle-relative path,
 * per [`ImageExportMode`]). Unmapped sources keep their reference verbatim.
 */
export interface ImageMapping {
    /**
     * The source reference as authored (`assets/x.png`, `x.png`, a URL …).
     */
    src: string;
    /**
     * The exported replacement (data URI / bundle-relative path).
     */
    replacement: string;
}

/**
 * One key of the document\'s frontmatter, with the spans an editor needs.
 *
 * All ranges are **character** offsets into the whole document source (the
 * crate-wide convention), so a surface can splice a value without re-finding
 * the line.
 */
export interface FrontmatterEntry {
    /**
     * The key text, without its colon or surrounding whitespace.
     */
    key: string;
    /**
     * The key\'s own span, `title` of `title: Notes` — not including the colon.
     */
    keyRange: Range;
    /**
     * The value span: everything after the colon and its following spaces, to
     * the end of the line. **This is the only span an edit may rewrite.**
     * Empty (start == end) when the key has no inline value.
     */
    valueRange: Range;
    /**
     * The value exactly as written, untrimmed of nothing but the leading
     * space after the colon.
     */
    value: string;
    /**
     * Every line this key owns, first through last — the span a *removal*
     * deletes. Equals one line for an ordinary key; more for a nested mapping
     * or a block scalar, whose continuation lines belong to it.
     */
    lines: Range;
    /**
     * How much of a typed editor the value can carry.
     */
    kind: FrontmatterValueKind;
    /**
     * For [`FrontmatterValueKind::Sequence`], the items with their surrounding
     * whitespace trimmed; empty for every other kind.
     */
    items: string[];
}

/**
 * One line of the answer: words `start..end`, and the spacing they take.
 */
export interface EvenLine {
    /**
     * Index of the line\'s first word.
     */
    start: number;
    /**
     * Index one past its last word.
     */
    end: number;
    /**
     * Added to every word space on the line.
     */
    wordSpacing: number;
    /**
     * Added after every character on the line.
     */
    letterSpacing: number;
}

/**
 * One measured word: a run of text with no break opportunity inside it.
 */
export interface MeasuredWord {
    /**
     * The word, with its punctuation.
     */
    text: string;
    /**
     * Its width at natural spacing, in the surface\'s own unit.
     */
    width: number;
    /**
     * The width of the space after it.
     */
    spaceAfter: number;
}

/**
 * One navigable outline row.
 */
export interface OutlineEntry {
    /**
     * The row\'s structural kind.
     */
    kind: OutlineKind;
    /**
     * Heading level 1–6, or zero for non-heading rows.
     */
    level: number;
    /**
     * Heading text or a concise block label.
     */
    label: string;
    /**
     * Source range in character offsets.
     */
    sourceRange: Range;
    /**
     * Source range in UTF-16 code units.
     */
    sourceUtf16: Range;
}

/**
 * One parsed task-list line: its checked state and the text after `[ ] `.
 */
export interface TaskListItem {
    /**
     * True when the marker is `[x]`/`[X]`.
     */
    checked: boolean;
    /**
     * The label markdown after the marker (inline content, not rendered here).
     */
    label: string;
}

/**
 * One resolvable wiki-link target: `[[id|…]]` / `[[id]]` whose `id` matches
 * resolves to `path` (the link destination) with `title` as the fallback link
 * text when the wikilink carries no label. Unresolved ids stay `[[…]]`
 * verbatim in markdown targets and render as plain text in HTML.
 */
export interface WikilinkTarget {
    /**
     * The stored link target (the `id` half of `[[id|Title]]`).
     */
    id: string;
    /**
     * The exported link destination (href / markdown link path).
     */
    path: string;
    /**
     * Human-readable title, used as the link text when the wikilink has no
     * `|label` of its own.
     */
    title: string;
}

/**
 * One role\'s ink at both intensities — a row of [`SourceInkTable`].
 */
export interface SourceInkRow {
    /**
     * The role.
     */
    role: SourceRole;
    /**
     * Its ink at FULL.
     */
    full: SourceInkStyle;
    /**
     * Its ink at QUIET.
     */
    quiet: SourceInkStyle;
}

/**
 * One run in an [`OffsetMap`]. `visible` runs map source↔visual one-to-one;
 * non-visible runs are collapsed markdown delimiters that occupy source but
 * zero visual width.
 */
export interface Segment {
    /**
     * The run\'s character range in the source.
     */
    source: Range;
    /**
     * The run\'s character range in the visual projection (zero-width when
     * collapsed).
     */
    visual: Range;
    /**
     * Whether the run is visible (maps one-to-one) or a collapsed delimiter.
     */
    visible: boolean;
}

/**
 * One run of a [`RichProjection`]: a contiguous slice of the block source mapped
 * to its slice of the rich presentation, with its kind and styling class.
 */
export interface RichRun {
    /**
     * The run\'s character range in the block source.
     */
    source: Range;
    /**
     * The run\'s **UTF-16 code-unit** range in the block source — the same span
     * as [`source`](Self::source) measured in UTF-16 units instead of Unicode
     * scalars. Emitted by the core (#1815) so surfaces whose buffers are UTF-16
     * (CodeMirror on web, TextKit/NSString on Apple) consume it directly instead
     * of re-deriving the char→UTF-16 map from the source string. Coincides with
     * `source` for BMP-only text; diverges only across astral characters.
     */
    sourceUtf16: Range;
    /**
     * The run\'s character range in [`RichProjection::text`] (zero-width when
     * [`RichRunKind::Concealed`]).
     */
    rich: Range;
    /**
     * How the source slice relates to the rich slice.
     */
    kind: RichRunKind;
    /**
     * The presentation class the surface styles the run with.
     */
    class: RichClass;
    /**
     * The substitution text for a [`RichRunKind::Substituted`] run; `None`
     * otherwise.
     */
    text?: string;
    /**
     * Heading level 1–6 when `class` is [`RichClass::HeadingText`]; `None`
     * otherwise.
     */
    headingLevel?: number;
}

/**
 * One settled, internally consistent analysis of a whole document.
 */
export interface DocumentAnalysis {
    /**
     * Optional grammar after applying frontmatter overrides.
     */
    grammar: DocumentGrammar;
    /**
     * Ordered, span-carrying frontmatter, when present.
     */
    frontmatter?: Frontmatter;
    /**
     * Structural blocks with both character and UTF-16 ranges.
     */
    blocks: Block[];
    /**
     * Labels, references, and definitions from one footnote index pass.
     */
    footnotes: FootnoteIndex;
    /**
     * Navigable headings and non-prose block facts derived from `blocks`.
     */
    outline: DocumentOutline;
}

/**
 * Per-column alignment, from the delimiter row\'s colons.
 */
export type TableAlign = "none" | "left" | "center" | "right";

/**
 * Result wrapper for [`even_lines`].
 */
export interface EvenLinesResult {
    /**
     * The lines, in order; empty when nothing could be set.
     */
    lines: EvenLine[];
}

/**
 * Result wrapper for [`fully_replaced_lines`] — a typed object carrying the
 * range list (a bare `Vec<Range>` is not a wasm-bindgen return type).
 */
export interface FullyReplacedLines {
    /**
     * Block-relative source ranges, in source order.
     */
    lines: Range[];
}

/**
 * Result wrapper for [`highlight_spans`] — a typed object carrying the span
 * list (a bare `Vec<HighlightSpan>` is not a wasm-bindgen return type).
 */
export interface HighlightResult {
    /**
     * The classified spans, sorted and covering the whole source.
     */
    spans: HighlightSpan[];
}

/**
 * Result wrapper for [`parse_task_list`] — `items` is `null` when the block is
 * not a task list (a bare `Option<Vec<TaskListItem>>` is not a wasm-bindgen
 * return type). The thin `task-list.ts` bridge unwraps it to `TaskListItem[] | null`.
 */
export interface TaskListResult {
    /**
     * The parsed items, or `null` when the block is not a task list.
     */
    items: TaskListItem[] | undefined;
}

/**
 * Result wrapper for [`segment`] — a typed object carrying the block list (a
 * bare `Vec<Block>` is not a wasm-bindgen return type).
 */
export interface SegmentResult {
    /**
     * The document\'s blocks, in source order.
     */
    blocks: Block[];
}

/**
 * The curated block catalog (spec §2.1) — deliberately small (\"not a page
 * builder\"): the five 1.0 kinds plus 042\'s two live kinds, each with a
 * markdown fallback.
 */
export type PpBlockKind = "checklist" | "callout" | "card" | "schedule" | "embed" | "tasks" | "log";

/**
 * The document\'s complete footnote index, computed as one coherent snapshot.
 */
export interface FootnoteIndex {
    /**
     * Labels in first-reference order.
     */
    labels: string[];
    /**
     * Every reference with its resolved ordinal.
     */
    references: FootnoteReference[];
    /**
     * Every definition in source order.
     */
    definitions: FootnoteDefinition[];
}

/**
 * The document\'s frontmatter block: its fences, its keys in **file order**,
 * and the span the whole thing occupies.
 */
export interface Frontmatter {
    /**
     * The opening `---` line (without its newline).
     */
    openFence: Range;
    /**
     * The closing `---` (or `...`) line (without its newline).
     */
    closeFence: Range;
    /**
     * The whole block including both fences and the newline after the closing
     * fence — the span a \"remove frontmatter\" edit deletes, plus one following
     * blank line when there is one, so removal never leaves a stray gap.
     */
    block: Range;
    /**
     * The keys, in the order the file states them.
     */
    entries: FrontmatterEntry[];
}

/**
 * The exact text mutation a surface applies for a [`toggle_inline`] command:
 * the new full source plus where the selection should land.
 */
export interface EditResult {
    /**
     * The full source after the edit.
     */
    newSource: string;
    /**
     * Where the selection should sit after the edit (covers the affected text).
     */
    selection: Range;
}

/**
 * The list classification of a line, reported by
 * [`SelectionContext::list_kind`]. Payload-free (the crate\'s cross-binding
 * enum convention) and aligned with `blocks.rs` list detection so the
 * toolbar\'s notion of \"this is a list line\" agrees with [`segment`].
 */
export type ListKind = "none" | "bullet" | "ordered" | "task";

/**
 * The presentation class of a [`RichRun`] — the seamless-mode styling taxonomy
 * each surface maps to its own theme (the union of the web\'s `cm-rich-*` classes
 * and the native `RichRunStyle`). Classification only: no colors or fonts.
 * `HeadingText` does not carry its level here — it rides on
 * [`RichRun::heading_level`], the same convention as [`BlockRender::level`].
 */
export type RichClass = "plain" | "boldContent" | "italicContent" | "strikeContent" | "codeContent" | "linkText" | "wikilinkText" | "quoteText" | "headingText" | "orderedMarker" | "taskMarker" | "quoteBar" | "bulletMarker" | "rule" | "facetPill" | "hashtag" | "highlightMark" | "superscript" | "subscript" | "footnoteRef" | "footnoteMarker" | "mathInline" | "frontmatterLabel" | "softBreak";

/**
 * The result of [`format_source`]: the canonically formatted text plus an
 * original→formatted [`OffsetMap`] so the surface can keep the caret stable
 * (`map_to_visual(&result.map, caret)` — original offsets are the map\'s
 * *source* side, formatted offsets its *visual* side).
 */
export interface FormatResult {
    /**
     * The full formatted source.
     */
    newSource: string;
    /**
     * Original→formatted offset map. *Visible* runs are characters copied
     * verbatim (one-to-one); non-visible runs are rewritten/deleted original
     * spans (zero or more formatted characters) or pure insertions (an empty
     * source span). [`map_to_visual`] works on it unchanged; [`map_to_source`]
     * is defined on visible runs (offsets inside an insertion fall through).
     */
    map: OffsetMap;
}

/**
 * The seamless-WYSIWYG presentation of one block (#1032): the concealed/
 * substituted `text` a block displays while editing, plus the run table that
 * bridges block-source ↔ rich offsets. Derived per block on settle/segment and
 * memoized by block source — never recomputed per keystroke beyond the one
 * active block being edited. The single source of truth for the conceal policy
 * shared by web (CM6) and native (TextKit 2).
 */
export interface RichProjection {
    /**
     * The block\'s rich presentation text (what a seamless block displays).
     */
    text: string;
    /**
     * Ordered, contiguous runs covering the whole block source.
     */
    runs: RichRun[];
    /**
     * Total block-source length in characters.
     */
    sourceLen: number;
    /**
     * Total rich-presentation length in characters.
     */
    richLen: number;
    /**
     * A block-level affordance, or [`RichAffordance::None`].
     */
    affordance: RichAffordance;
}

/**
 * The structural kind of a block, used by the surface to choose a renderer and
 * by [`segment`] to report document structure.
 */
export type BlockKind = "heading" | "paragraph" | "list" | "code" | "table" | "quote" | "ppBlock";

/**
 * The structure an inactive block hands its platform renderer — enough to
 * render without the core owning rendering (ADR 0012\'s open \"share or go native
 * on rendering\" question stays open).
 */
export interface BlockRender {
    /**
     * The block\'s structural kind.
     */
    kind: BlockKind;
    /**
     * Heading level (1–6) for [`BlockKind::Heading`]; `None` otherwise.
     */
    level: number | undefined;
    /**
     * The visual projection of the block: source with markdown delimiters
     * collapsed (heading prefix, `**`/`*`/`~~`, link brackets). Code blocks are
     * returned inert (no collapsing).
     */
    visual: string;
}

/**
 * The token classification of one [`HighlightSpan`] — source-mode syntax
 * coloring for native surfaces (ADR 0016 decision 2, the TrellisEdit
 * `source_spans` taxonomy minus its language-aware `CodeSyntax`).
 *
 * Classification only: no colors, fonts, or sizes. What a class MEANS for
 * Source ink is the role layer beside it — [`source_role`] takes a class to a
 * [`SourceRole`] and [`source_ink`] a role to Daylight token NAMES at either
 * intensity (036 · R18) — so every home classifies identically and only
 * resolves names to its own theme. `HeadingText` does not carry its level here; payload-free
 * enums serialize identically (and cheaply) across wasm + UniFFI, so the level
 * rides on [`HighlightSpan::heading_level`] instead (the same convention as
 * [`BlockRender::level`]).
 */
export type HighlightClass = "headingMarker" | "headingText" | "boldDelimiter" | "boldContent" | "italicDelimiter" | "italicContent" | "strikeDelimiter" | "strikeContent" | "linkBracket" | "linkText" | "linkUrl" | "wikilinkBracket" | "wikilinkTarget" | "wikilinkText" | "inlineCodeDelimiter" | "codeFence" | "codeContent" | "quoteMarker" | "quoteText" | "listMarker" | "horizontalRule" | "tablePipe" | "tableSeparator" | "tableHeaderCell" | "tableCell" | "hashtag" | "markDelimiter" | "highlightContent" | "superscriptContent" | "subscriptContent" | "footnoteRef" | "footnoteDefMarker" | "frontmatterFence" | "frontmatterKey" | "frontmatterValue" | "mathDelimiter" | "mathContent" | "bodyText";

/**
 * The whole Source-ink table, every role in declaration order — what a home
 * whose highlighter is not keyed on [`HighlightClass`] (the web\'s Lezer tree)
 * pins its own table against.
 */
export interface SourceInkTable {
    /**
     * One row per role.
     */
    rows: SourceInkRow[];
}

/**
 * User preferences supplied when resolving a document\'s optional grammar.
 * Frontmatter may explicitly raise or lower each preference.
 */
export interface DocumentAnalysisOpts {
    /**
     * Preference for `^sup^` and `~sub~` notation.
     */
    marksNotation: boolean;
    /**
     * Preference for `$inline math$`.
     */
    inlineMath: boolean;
    /**
     * Preference for rendering paragraph soft breaks as spaces.
     */
    softWrap: boolean;
}

/**
 * What [`crate::even_lines`] needs to know about the column.
 */
export interface EvenLinesOpts {
    /**
     * The column\'s width, in the same unit as the words.
     */
    measure: number;
    /**
     * The font size, in the same unit.
     */
    em: number;
    /**
     * How hard to pull.
     */
    level: LineEvenness;
}

/**
 * What a markdown token IS, independent of what colour it gets (031 · 6b).
 *
 * The intensity a reader chose and the theme they are in decide the paint;
 * this decides the meaning. Kept apart from [`HighlightClass`] because they
 * change for different reasons — a new grammar class is not necessarily a new
 * role (twelve delimiter classes are one [`SourceRole::Marker`]), and a
 * palette re-tune is neither.
 */
export type SourceRole = "headingMarker" | "headingText" | "bold" | "italic" | "strike" | "linkLabel" | "linkUrl" | "fenceDelimiter" | "code" | "quoteMark" | "quoteText" | "listMarker" | "rule" | "tableDelimiter" | "tableCell" | "tag" | "mark" | "superscript" | "footnote" | "frontmatterKey" | "frontmatterValue" | "math" | "marker" | "body";

/**
 * What one role is painted with at one intensity.
 *
 * The weight rides separately from any face on purpose: Source mode sweeps
 * every run into the mono family at the end, and that sweep MUST preserve
 * this weight — the half of R18 Apple\'s grey palette got wrong.
 */
export interface SourceInkStyle {
    /**
     * The ink role.
     */
    ink: InkToken;
    /**
     * A CSS-scale weight to keep (500 medium, 600 semibold, 700 bold), or
     * none for the run\'s own regular weight.
     */
    weight: number | undefined;
    /**
     * Slanted (an oblique where a home ships no italic face).
     */
    italic: boolean;
    /**
     * Struck through.
     */
    strike: boolean;
    /**
     * A wash behind the run, or none.
     */
    wash: WashToken | undefined;
}

/**
 * When intended visible line breaks (the authoring dialect renders soft breaks
 * as breaks, `breaks:true`) are hardened to explicit hard breaks on export.
 */
export type SoftBreakPolicy = "dialectDefault" | "keep" | "harden";

/**
 * Which insertion template a surface is requesting (the commands with no core
 * toggle). Inline marks / block toggles go through [`crate::toggle_inline`]
 * / [`crate::toggle_block`] instead.
 */
export type InsertTemplate = "link" | "image" | "table" | "horizontalRule" | "footnote" | "mathBlock";

/**
 * Which spelling a heading takes when the suite WRITES one (036 · R19 · 2).
 * [`canonicalise_headings`] normalises a document to it on open and before
 * save, and [`toggle_block_with`] inserts in it. READING is unconditional:
 * both spellings are headings to [`segment`], [`highlight_spans`] and
 * [`rich_projection`] whatever a surface\'s setting says.
 */
export type HeadingStyle = "atx" | "setext";

/**
 * Which way a list item moves.
 */
export type ListShift = "indent" | "outdent";


/**
 * Build one coherent settled-document analysis snapshot.
 */
export function analyzeDocument(source: string, opts: DocumentAnalysisOpts): DocumentAnalysis;

/**
 * Rewrite every heading to one spelling (see [`crate::canonicalise_headings`]).
 */
export function canonicaliseHeadings(source: string, style: HeadingStyle): string;

/**
 * Canonicalise headings and return the conversion's code-point position map.
 */
export function canonicalise_headings_mapped(source: string, style: HeadingStyle): FormatResult;

/**
 * The document’s name (see [`crate::display_name`]) — frontmatter title, then
 * filename, then `Untitled` (029 · 1 · Rule 4).
 */
export function displayName(source: string, file_name?: string | null): string;

/**
 * Break a paragraph into evenly ending lines (see [`crate::even_lines`]).
 */
export function evenLines(paragraph: MeasuredParagraph, opts: EvenLinesOpts): EvenLinesResult;

/**
 * Serialize a document into a target dialect (see
 * [`crate::export_to_dialect`]).
 */
export function exportToDialect(source: string, dialect: ExportDialect, opts: ExportOpts): string;

/**
 * Return a fenced block's body with delimiter-adjacent line ending removed.
 */
export function fenceBody(block_source: string): string | undefined;

/**
 * The first keystroke into a blank document opens its title (see
 * [`crate::first_line_title`]).
 */
export function firstLineTitle(source: string, range: Range, inserted: string): EditResult | undefined;

/**
 * The document's whole footnote picture in one call — labels, references and
 * definitions (see [`crate::footnote_labels`]).
 *
 * One call rather than three because a surface always wants all of it: the
 * labels feed [`RichOpts::footnote_labels`], the references drive the peek,
 * and the definitions draw the Notes region. Three crossings to build one view
 * would be three chances for them to disagree.
 */
export function footnoteIndex(source: string): FootnoteIndex;

/**
 * Format a document into the canonical markdown style (see
 * [`crate::format_source`]). The result carries the formatted text plus the
 * original→formatted offset map; keep the caret stable with
 * `mapToVisual(result.map, caret)`.
 */
export function formatSource(source: string, opts: FormatOpts): FormatResult;

/**
 * The document's frontmatter as an ordered, span-carrying view, or `undefined`
 * when it has none (see [`crate::frontmatter`]).
 */
export function frontmatter(source: string): Frontmatter | undefined;

/**
 * Lines a projection leaves with no real text (see [`crate::fully_replaced_lines`]).
 */
export function fullyReplacedLines(block_source: string, projection: RichProjection): FullyReplacedLines;

/**
 * Classify source-mode highlight spans (see [`crate::highlight_spans`]).
 */
export function highlightSpans(source: string, opts: HighlightOpts): HighlightResult;

/**
 * The ⏎ repair for a horizontal rule (see [`crate::input_rule`]).
 */
export function inputRule(source: string, range: Range): EditResult | undefined;

/**
 * Splice an insertion template into a range (see [`crate::insert_template`]).
 */
export function insertTemplate(source: string, range: Range, template: InsertTemplate): EditResult;

/**
 * Whether `line` is a GFM task-list line (see [`crate::is_task_line`]).
 */
export function isTaskLine(line: string): boolean;

/**
 * What ⏎ should do inside a list or quote (see [`crate::list_continuation`]).
 */
export function listContinuation(source: string, range: Range): EditResult | undefined;

/**
 * Translate a visual offset to a source offset (see [`crate::map_to_source`]).
 */
export function mapToSource(map: OffsetMap, visual_off: number): number;

/**
 * Translate a source offset to a visual offset (see [`crate::map_to_visual`]).
 */
export function mapToVisual(map: OffsetMap, source_off: number): number;

/**
 * Build the raw↔visual offset map (see [`crate::offset_map`]).
 */
export function offsetMap(source: string, opts: MapOpts): OffsetMap;

/**
 * Parse a fenced block using the core's canonical delimiter grammar.
 */
export function parseFenceBlock(block_source: string): FenceBlock | undefined;

/**
 * Parse a block's source as a GFM table (see [`crate::parse_gfm_table`]).
 */
export function parseGfmTable(source: string): GfmTable | undefined;

/**
 * Parse a block's source as a `pp-block` typed fence (see
 * [`crate::parse_pp_block`]). `undefined` for a non-pp-block AND for a
 * malformed one — the surface renders a plain code fence, never an error.
 */
export function parsePpBlock(block_source: string): PpBlock | undefined;

/**
 * Parse a block source as a GFM task list (see [`crate::parse_task_list`]).
 */
export function parseTaskList(source: string): TaskListResult;

/**
 * The markdown degrade for a `pp-block` source (see
 * [`crate::pp_block_fallback`]) — the B5 export contract (#1635).
 */
export function ppBlockFallback(block_source: string): string | undefined;

/**
 * Build the render model for an inactive block (see [`crate::render_model`]).
 */
export function renderModel(block_source: string, opts: RenderOpts): BlockRender;

/**
 * Build the seamless rich projection for one block (see
 * [`crate::rich_projection`]).
 */
export function richProjection(block_source: string, opts: RichOpts): RichProjection;

/**
 * Map a rich offset back to its block-source offset (see
 * [`crate::rich_to_source`]).
 */
export function richToSource(projection: RichProjection, rich_off: number): number;

/**
 * The file-name stem a scratch document earns from its first line (see
 * [`crate::scratch_file_stem`]).
 */
export function scratchFileStem(source: string): string | undefined;

/**
 * Split a document into blocks (see [`crate::segment`]).
 */
export function segment(source: string, opts: SegmentOpts): SegmentResult;

/**
 * Report the toolbar state for a selection (see [`crate::selection_context`]).
 */
export function selectionContext(source: string, range: Range): SelectionContext;

/**
 * Serialize a table to canonical GFM source (see [`crate::serialize_gfm_table`]).
 */
export function serializeGfmTable(table: GfmTable): string;

/**
 * Replace a fenced block's language token while preserving its other bytes.
 */
export function setFenceLanguage(block_source: string, language: string): string | undefined;

/**
 * Indent or outdent the list items under a selection (see
 * [`crate::shift_list_items`]).
 */
export function shiftListItems(source: string, range: Range, shift: ListShift): EditResult | undefined;

/**
 * The ink a role wears at an intensity, as Daylight token names (see
 * [`crate::source_ink`]).
 */
export function sourceInk(role: SourceRole, intensity: SourceIntensity): SourceInkStyle;

/**
 * The Source-ink table at both intensities (see [`crate::source_ink`]).
 */
export function sourceInkTable(): SourceInkTable;

/**
 * The Source-ink role a highlight class plays (see [`crate::source_role`]).
 */
export function sourceRole(kind: HighlightClass): SourceRole;

/**
 * Map a block-source offset to its rich offset (see [`crate::source_to_rich`]).
 */
export function sourceToRich(projection: RichProjection, source_off: number): number;

/**
 * Delete the column at `index` (see [`crate::table_delete_column`]).
 */
export function tableDeleteColumn(table: GfmTable, index: number): GfmTable | undefined;

/**
 * Delete the body row at `index` (see [`crate::table_delete_row`]).
 */
export function tableDeleteRow(table: GfmTable, index: number): GfmTable | undefined;

/**
 * Terminal-style display width of `text` (see [`crate::table_display_width`]).
 */
export function tableDisplayWidth(text: string): number;

/**
 * Insert an empty column at `index` (see [`crate::table_insert_column`]).
 */
export function tableInsertColumn(table: GfmTable, index: number): GfmTable | undefined;

/**
 * Insert an empty body row at `index` (see [`crate::table_insert_row`]).
 */
export function tableInsertRow(table: GfmTable, index: number): GfmTable | undefined;

/**
 * Move a column from `from` to `to` (see [`crate::table_move_column`]).
 */
export function tableMoveColumn(table: GfmTable, from: number, to: number): GfmTable | undefined;

/**
 * Move a body row from `from` to `to` (see [`crate::table_move_row`]).
 */
export function tableMoveRow(table: GfmTable, from: number, to: number): GfmTable | undefined;

/**
 * Normalize an in-flight cell edit (see [`crate::table_normalize_cell_text`]).
 */
export function tableNormalizeCellText(text: string): string;

/**
 * Replace one cell's text (see [`crate::table_set_cell`]).
 */
export function tableSetCell(table: GfmTable, row: number, col: number, text: string): GfmTable | undefined;

/**
 * Set one column's alignment (see [`crate::table_set_column_align`]).
 */
export function tableSetColumnAlign(table: GfmTable, index: number, align: TableAlign): GfmTable | undefined;

/**
 * Keep a typed task label separated from its bare checkbox marker.
 */
export function taskMarkerSpace(source: string, range: Range, inserted: string): EditResult | undefined;

/**
 * Toggle a block-level command over a range (see [`crate::toggle_block`]).
 */
export function toggleBlock(source: string, range: Range, kind: BlockToggle): EditResult;

/**
 * [`toggle_block`] with ambient options — the heading spelling it writes
 * (see [`crate::toggle_block_with`]).
 */
export function toggleBlockWith(source: string, range: Range, kind: BlockToggle, opts: BlockToggleOpts): EditResult;

/**
 * Toggle an inline mark over a range (see [`crate::toggle_inline`]).
 */
export function toggleInline(source: string, range: Range, mark: InlineMark): EditResult;

/**
 * Toggle the `index`-th task line's checkbox (see [`crate::toggle_task_line`]).
 */
export function toggleTaskLine(source: string, index: number): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly analyzeDocument: (a: number, b: number, c: any) => any;
    readonly canonicaliseHeadings: (a: number, b: number, c: any) => [number, number];
    readonly canonicalise_headings_mapped: (a: number, b: number, c: any) => any;
    readonly displayName: (a: number, b: number, c: number, d: number) => [number, number];
    readonly evenLines: (a: any, b: any) => any;
    readonly exportToDialect: (a: number, b: number, c: any, d: any) => [number, number];
    readonly fenceBody: (a: number, b: number) => [number, number];
    readonly firstLineTitle: (a: number, b: number, c: any, d: number, e: number) => any;
    readonly footnoteIndex: (a: number, b: number) => any;
    readonly formatSource: (a: number, b: number, c: any) => any;
    readonly frontmatter: (a: number, b: number) => any;
    readonly fullyReplacedLines: (a: number, b: number, c: any) => any;
    readonly highlightSpans: (a: number, b: number, c: any) => any;
    readonly inputRule: (a: number, b: number, c: any) => any;
    readonly insertTemplate: (a: number, b: number, c: any, d: any) => any;
    readonly isTaskLine: (a: number, b: number) => number;
    readonly listContinuation: (a: number, b: number, c: any) => any;
    readonly mapToSource: (a: any, b: number) => number;
    readonly mapToVisual: (a: any, b: number) => number;
    readonly offsetMap: (a: number, b: number, c: any) => any;
    readonly parseFenceBlock: (a: number, b: number) => any;
    readonly parseGfmTable: (a: number, b: number) => any;
    readonly parsePpBlock: (a: number, b: number) => any;
    readonly parseTaskList: (a: number, b: number) => any;
    readonly ppBlockFallback: (a: number, b: number) => [number, number];
    readonly renderModel: (a: number, b: number, c: any) => any;
    readonly richProjection: (a: number, b: number, c: any) => any;
    readonly richToSource: (a: any, b: number) => number;
    readonly scratchFileStem: (a: number, b: number) => [number, number];
    readonly segment: (a: number, b: number, c: any) => any;
    readonly selectionContext: (a: number, b: number, c: any) => any;
    readonly serializeGfmTable: (a: any) => [number, number];
    readonly setFenceLanguage: (a: number, b: number, c: number, d: number) => [number, number];
    readonly shiftListItems: (a: number, b: number, c: any, d: any) => any;
    readonly sourceInk: (a: any, b: any) => any;
    readonly sourceInkTable: () => any;
    readonly sourceRole: (a: any) => any;
    readonly sourceToRich: (a: any, b: number) => number;
    readonly tableDeleteColumn: (a: any, b: number) => any;
    readonly tableDeleteRow: (a: any, b: number) => any;
    readonly tableDisplayWidth: (a: number, b: number) => number;
    readonly tableInsertColumn: (a: any, b: number) => any;
    readonly tableInsertRow: (a: any, b: number) => any;
    readonly tableMoveColumn: (a: any, b: number, c: number) => any;
    readonly tableMoveRow: (a: any, b: number, c: number) => any;
    readonly tableNormalizeCellText: (a: number, b: number) => [number, number];
    readonly tableSetCell: (a: any, b: number, c: number, d: number, e: number) => any;
    readonly tableSetColumnAlign: (a: any, b: number, c: any) => any;
    readonly taskMarkerSpace: (a: number, b: number, c: any, d: number, e: number) => any;
    readonly toggleBlock: (a: number, b: number, c: any, d: any) => any;
    readonly toggleBlockWith: (a: number, b: number, c: any, d: any, e: any) => any;
    readonly toggleInline: (a: number, b: number, c: any, d: any) => any;
    readonly toggleTaskLine: (a: number, b: number, c: number) => [number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
