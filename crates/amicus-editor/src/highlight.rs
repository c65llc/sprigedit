//! Source-mode syntax classification: the TrellisEdit `source_spans` algorithm
//! (lattice-makepad `styled_buffer/source_spans.rs`) ported to **character**
//! offsets (ADR 0016 decision 2, #471).
//!
//! Deliberate divergences from the Trellis original (each documented in the
//! crate README):
//! - **Char offsets, not bytes** — the crate-wide offset convention.
//! - **No language-aware code highlighting** — fenced content is one
//!   [`HighlightClass::CodeContent`] span (Trellis's `lattice_syntax` /
//!   `CodeSyntax` path is out of scope here).
//! - **`StrikeContent` exists** — Trellis leaves `~~…~~` content as body text,
//!   which would make it impossible for a native surface to know which text to
//!   strike through.
//! - **Heading detection matches `blocks.rs::heading_level`** (1–6 `#` followed
//!   by a space *or end of line*), so source-mode classification agrees with
//!   block segmentation. Trellis requires the space.

use crate::blocks::line_ranges;
use crate::emphasis;
use crate::footnote;
use crate::wikilink;
use crate::{FenceDelimiter, HighlightClass, HighlightOpts, HighlightSpan, Range};

/// Shorthand: a span with no heading level.
fn span(start: usize, end: usize, kind: HighlightClass) -> HighlightSpan {
    HighlightSpan {
        range: Range::new(start, end),
        // Filled from one source-wide prefix table before returning. Keeping a
        // provisional value here avoids threading that table through every
        // scanner helper and recursive inline call.
        range_utf16: Range::new(start, end),
        kind,
        heading_level: None,
    }
}

/// Produce classified spans covering every character of `source`. Sorted by
/// start, non-overlapping, total coverage == `source.chars().count()`.
pub(crate) fn highlight_spans(source: &str, opts: &HighlightOpts) -> Vec<HighlightSpan> {
    let chars: Vec<char> = source.chars().collect();
    let total = chars.len();
    if total == 0 {
        return Vec::new();
    }

    // The document's frontmatter, when this source starts at the document's
    // first character. Everything up to and including the closing fence is
    // metadata, not prose — which is the ONE thing that stops the opening `---`
    // being read as a thematic break, and stops the keys under it reading as
    // the document's opening paragraph.
    let fm_close_line = opts
        .doc_start
        .then(|| crate::frontmatter::parse(source))
        .flatten()
        .map(|fm| fm.close_fence.start as usize);

    let mut spans: Vec<HighlightSpan> = Vec::new();
    // Inside a `$$…$$` display-math block (the delimiter pair, not a fence).
    let mut in_math = false;
    let mut math_content_start = 0usize;
    let mut open_fence: Option<(FenceDelimiter, usize)> = None;
    // Start of the fenced content (the newline right after the opening fence —
    // it belongs to the code content, as in Trellis).
    let mut fence_content_start = 0usize;
    let mut in_table = false;
    let mut found_separator = false;
    let mut table_span_start_idx = 0usize;
    // The line above claimed the NEXT line as its setext underline (036 · R19).
    let mut setext_underline_pending = false;

    let lines = line_ranges(source);
    let line_count = lines.len();

    for (idx, &(ls, le)) in lines.iter().enumerate() {
        let has_newline = idx + 1 < line_count;
        let le_nl = if has_newline { le + 1 } else { le };
        let line = &chars[ls..le];
        let trimmed = trim(line);

        // Frontmatter, before every other line rule: its fences must not reach
        // the horizontal-rule probe and its keys must not reach the inline
        // grammars (a `tags: [research, fieldwork]` value is a YAML sequence,
        // not a reference link).
        if fm_close_line.is_some_and(|close| ls <= close) {
            emit_frontmatter_line(line, ls, is_fm_fence(trimmed), &mut spans);
            if has_newline {
                spans.push(span(le, le_nl, HighlightClass::BodyText));
            }
            continue;
        }

        // The underline of a setext heading (036 · R19 · 1): the text line
        // above claimed it, so it is the heading's marker — as `# ` is — and
        // not the thematic break the rule probe below would otherwise call
        // it. Ahead of every other probe because `---` matches two of them.
        if std::mem::take(&mut setext_underline_pending) {
            spans.push(span(ls, le, HighlightClass::HeadingMarker));
            if has_newline {
                spans.push(span(le, le_nl, HighlightClass::BodyText));
            }
            continue;
        }

        if let Some((fence_delimiter, fence_len)) = open_fence {
            if crate::fence::closes_chars(line, fence_delimiter, fence_len) {
                // Content accumulated since the opening fence, incl. newlines.
                if ls > fence_content_start {
                    spans.push(span(fence_content_start, ls, HighlightClass::CodeContent));
                }
                spans.push(span(ls, le, HighlightClass::CodeFence));
                open_fence = None;
                // The newline after a closing fence is body text; newlines
                // inside the fence are part of the content span above.
                if has_newline {
                    spans.push(span(le, le_nl, HighlightClass::BodyText));
                }
            }
            continue;
        }

        // Code-fence opening (the whole line, incl. any language tag).
        if let Some(open) = crate::fence::opening_chars(line) {
            spans.push(span(ls, le, HighlightClass::CodeFence));
            open_fence = Some((open.delimiter, open.delimiter_len));
            // The newline right after the opening fence opens the content span.
            fence_content_start = le;
            continue;
        }

        // Display math: a `$$` on its own line opens, the next one closes.
        // Handled with the fence machinery because that is what it is — an
        // unwrappable block whose content is verbatim and never descended into.
        // Probed AFTER the code fence, so a `$$` inside ```` ``` ```` stays
        // code; the ```` ```math ```` spelling needs nothing here, since it is
        // already a fence and only its affordance differs.
        if in_math {
            if is_math_fence(trimmed) {
                if ls > math_content_start {
                    spans.push(span(math_content_start, ls, HighlightClass::MathContent));
                }
                spans.push(span(ls, le, HighlightClass::MathDelimiter));
                in_math = false;
                if has_newline {
                    spans.push(span(le, le_nl, HighlightClass::BodyText));
                }
            }
            continue;
        }
        if is_math_fence(trimmed) {
            spans.push(span(ls, le, HighlightClass::MathDelimiter));
            in_math = true;
            math_content_start = le;
            continue;
        }

        // A footnote definition, `[^label]: …`. The marker conceals whole and
        // the rest of the line is ordinary prose — which is the entire point:
        // the line used to project HALF, its `**bold**` concealing while the
        // `[^1]:` beside it did not.
        if let Some((_, marker_end)) = footnote::definition_marker(line) {
            spans.push(span(ls, ls + marker_end, HighlightClass::FootnoteDefMarker));
            if marker_end < line.len() {
                emit_inline_spans(
                    &line[marker_end..],
                    ls + marker_end,
                    HighlightClass::BodyText,
                    None,
                    opts,
                    &mut spans,
                );
            }
            if has_newline {
                spans.push(span(le, le_nl, HighlightClass::BodyText));
            }
            continue;
        }

        // Table lines BEFORE horizontal rule, so separator rows like
        // `| --- | --- |` are not misidentified as rules.
        if is_table_line(trimmed) {
            if !in_table {
                table_span_start_idx = spans.len();
            }
            in_table = true;
            if is_table_separator(trimmed) {
                if !found_separator {
                    // Retroactively upgrade this table's pre-separator rows
                    // from body cells to header cells.
                    for s in spans[table_span_start_idx..].iter_mut() {
                        if s.kind == HighlightClass::TableCell {
                            s.kind = HighlightClass::TableHeaderCell;
                        }
                    }
                }
                found_separator = true;
                spans.push(span(ls, le, HighlightClass::TableSeparator));
            } else {
                emit_table_row_spans(line, ls, opts, &mut spans);
            }
            if has_newline {
                spans.push(span(le, le_nl, HighlightClass::BodyText));
            }
            continue;
        }
        if in_table {
            in_table = false;
            found_separator = false;
        }

        // Horizontal rule: 3+ of the same char (-, *, _), spaces allowed.
        if is_horizontal_rule(trimmed) {
            spans.push(span(ls, le, HighlightClass::HorizontalRule));
            if has_newline {
                spans.push(span(le, le_nl, HighlightClass::BodyText));
            }
            continue;
        }

        // ATX heading: 1–6 `#` + space or end of line (blocks.rs rule).
        let hashes = line.iter().take_while(|&&c| c == '#').count();
        if (1..=6).contains(&hashes) && (hashes == line.len() || line[hashes] == ' ') {
            let marker_len = if hashes < line.len() {
                hashes + 1 // include the following space
            } else {
                hashes
            };
            spans.push(span(ls, ls + marker_len, HighlightClass::HeadingMarker));
            emit_inline_spans(
                &line[marker_len..],
                ls + marker_len,
                HighlightClass::HeadingText,
                Some(hashes as u8),
                opts,
                &mut spans,
            );
            if has_newline {
                spans.push(span(le, le_nl, HighlightClass::BodyText));
            }
            continue;
        }

        // Block quote: `> ` or a bare `>` — at any indent (#2839), the same
        // rule the list branch below takes. The indent itself is left to
        // `fill_gaps` as body text.
        if let Some((indent, marker_len)) = detect_quote_marker(line) {
            let ms = ls + indent;
            spans.push(span(ms, ms + marker_len, HighlightClass::QuoteMarker));
            if indent + marker_len < line.len() {
                // Descend into the quote body so inline grammars (wikilinks,
                // bold, links, …) classify there too (#2224); the unstyled
                // remainder stays QuoteText.
                emit_inline_spans(
                    &line[indent + marker_len..],
                    ms + marker_len,
                    HighlightClass::QuoteText,
                    None,
                    opts,
                    &mut spans,
                );
            }
            if has_newline {
                spans.push(span(le, le_nl, HighlightClass::BodyText));
            }
            continue;
        }

        // List marker: `- `, `* `, `+ `, `1. `, `1) ` — at any indent (036 ·
        // finding 19). The indent itself is left to `fill_gaps` as body text.
        if let Some((indent, marker_len)) = detect_list_marker(line) {
            let ms = ls + indent;
            spans.push(span(ms, ms + marker_len, HighlightClass::ListMarker));
            if indent + marker_len < line.len() {
                emit_inline_spans(
                    &line[indent + marker_len..],
                    ms + marker_len,
                    HighlightClass::BodyText,
                    None,
                    opts,
                    &mut spans,
                );
            }
            if has_newline {
                spans.push(span(le, le_nl, HighlightClass::BodyText));
            }
            continue;
        }

        // A setext heading's text line (036 · R19 · 1): the NEXT line is a
        // pure `=`/`-` run and this one is prose that can carry it, so this
        // is heading text at the underline's level — the same `HeadingText`
        // an ATX line emits, so every surface styles both spellings alike.
        if let Some(level) = setext_level_below(&chars, &lines, idx) {
            emit_inline_spans(
                line,
                ls,
                HighlightClass::HeadingText,
                Some(level as u8),
                opts,
                &mut spans,
            );
            setext_underline_pending = true;
            if has_newline {
                spans.push(span(le, le_nl, HighlightClass::BodyText));
            }
            continue;
        }

        // Plain paragraph line (possibly empty): inline detection + newline.
        if !line.is_empty() {
            emit_inline_spans(line, ls, HighlightClass::BodyText, None, opts, &mut spans);
        }
        if has_newline {
            spans.push(span(le, le_nl, HighlightClass::BodyText));
        }
    }

    // Unterminated fence at end of document: flush the accumulated content.
    if open_fence.is_some() && total > fence_content_start {
        spans.push(span(
            fence_content_start,
            total,
            HighlightClass::CodeContent,
        ));
    }

    spans.sort_by_key(|s| s.range.start);
    fill_gaps(&mut spans, total);

    let mut utf16 = Vec::with_capacity(chars.len() + 1);
    utf16.push(0u32);
    for value in &chars {
        let next = utf16.last().copied().unwrap_or(0) + value.len_utf16() as u32;
        utf16.push(next);
    }
    for value in &mut spans {
        value.range_utf16 = Range {
            start: utf16[value.range.start as usize],
            end: utf16[value.range.end as usize],
        };
    }

    debug_assert!(check_invariants(&spans, total));
    spans
}

/// Invariants the facade guarantees: non-empty spans, sorted, contiguous
/// (non-overlapping, gap-free), covering `[0, total)` exactly.
fn check_invariants(spans: &[HighlightSpan], total: usize) -> bool {
    let mut pos = 0u32;
    for s in spans {
        if s.range.start != pos || s.range.end <= s.range.start {
            return false;
        }
        pos = s.range.end;
    }
    pos as usize == total
}

/// `line` with surrounding whitespace removed (char-slice analogue of `str::trim`).
/// Nothing but whitespace (the `parse_wiki_links` title-trim contract, #1151).
fn is_blank(text: &[char]) -> bool {
    text.iter().all(|c| c.is_whitespace())
}

fn trim(line: &[char]) -> &[char] {
    let start = line.iter().take_while(|c| c.is_whitespace()).count();
    let end = line.len()
        - line[start..]
            .iter()
            .rev()
            .take_while(|c| c.is_whitespace())
            .count();
    &line[start..end]
}

/// At least two `|` characters — the GFM table-row heuristic (a single `|` in
/// prose is not a table).
fn is_table_line(trimmed: &[char]) -> bool {
    pipes_outside_wikilinks(trimmed) >= 2
}

/// Whether `line` reads as a GFM table row to THIS scanner (the ≥2-pipe probe
/// above, wikilink pipes masked out).
///
/// Shared with `rich_projection`'s soft-wrap seam (#2674). `interrupts_lazy_
/// paragraph` deliberately answers "no" for a table-looking line — renderers
/// diverge, and its callers treat "no" as doubt and PRESERVE the bytes. A seam
/// that joins on doubt would do the opposite, so it asks this as well and runs
/// a paragraph line into a table row never.
pub(crate) fn is_table_row(line: &str) -> bool {
    let chars: Vec<char> = line.chars().collect();
    is_table_line(trim(&chars))
}

/// Pipes that are NOT the `|` of a `[[id|Title]]` wikilink (#2065). A wikilink's
/// pipe is grammar, not a cell boundary: prose like `see [[a|A]] and [[b|B]]`
/// carries two pipes and would otherwise trip the ≥2-pipe table probe, painting
/// a paragraph of wikilinks as table cells (and, because the table classes never
/// conceal, revealing every raw `[[id|Title]]`). Segmentation already agrees with
/// this reading — `blocks.rs` calls a pipe line without a delimiter row a
/// PARAGRAPH — so masking only narrows the highlighter's looser probe toward it.
/// A real table row still has unmasked pipes at its cell boundaries.
fn pipes_outside_wikilinks(trimmed: &[char]) -> usize {
    let mut count = 0;
    let mut i = 0;
    while i < trimmed.len() {
        if let Some(w) = wikilink::parse_at(trimmed, i) {
            i = w.end;
            continue;
        }
        if trimmed[i] == '|' {
            count += 1;
        }
        i += 1;
    }
    count
}

/// A GFM separator row: only `|`, `-`, `:`, whitespace, with ≥2 pipes and ≥1 dash.
fn is_table_separator(trimmed: &[char]) -> bool {
    is_table_line(trimmed)
        && trimmed.contains(&'-')
        && trimmed
            .iter()
            .all(|&c| c == '|' || c == '-' || c == ':' || c.is_whitespace())
}

/// The setext level line `idx` carries: the line below it is an underline
/// and this line is prose that can hold one (`heading_style::setext_text_line`
/// — so `---\n---` stays two rules). Only asked of a line that reached the
/// paragraph branch, which is what keeps a list item's or a quote's `---`
/// the rule it is.
fn setext_level_below(chars: &[char], lines: &[(usize, usize)], idx: usize) -> Option<u32> {
    crate::heading_style::setext_pair(chars, lines, idx)
}

/// 3+ of the same char (`-`, `*`, `_`) with optional spaces between them.
fn is_horizontal_rule(trimmed: &[char]) -> bool {
    let marks: Vec<char> = trimmed.iter().copied().filter(|&c| c != ' ').collect();
    if marks.len() < 3 {
        return false;
    }
    let first = marks[0];
    (first == '-' || first == '*' || first == '_') && marks.iter().all(|&c| c == first)
}

/// A list marker at the start of `line`, after any leading indent:
/// `Some((indent, marker_len))`, `marker_len` incl. the trailing space.
/// Recognizes `- `, `* `, `+ ` and ordered `1. ` / `1) ` (any digits).
///
/// Indent-aware since 036 · finding 19: inside a list, leading spaces are the
/// parent item's content offset, not indented code — this highlighter has no
/// list context (and no indented-code rule at all: nothing before the list
/// branch in the line loop classifies a ≥4-space line), so it reads the
/// marker wherever it sits, as `format::list_marker` — the indent-aware twin
/// — already does. Column 0 only meant a nested task never became a
/// `TaskMarker` and never drew its box, and a nested bullet kept its dash.
fn detect_list_marker(line: &[char]) -> Option<(usize, usize)> {
    let indent = line.iter().take_while(|c| matches!(c, ' ' | '\t')).count();
    let rest = &line[indent..];
    if rest.len() < 2 {
        return None;
    }
    // `* ` is distinguished from italic `*text*` by the required space.
    if matches!(rest[0], '-' | '+' | '*') && rest[1] == ' ' {
        return Some((indent, 2));
    }
    let digits = rest.iter().take_while(|c| c.is_ascii_digit()).count();
    if digits > 0
        && digits + 1 < rest.len()
        && matches!(rest[digits], '.' | ')')
        && rest[digits + 1] == ' '
    {
        return Some((indent, digits + 2));
    }
    None
}

/// The `>` of a block quote and the indent it sits at, or `None`.
///
/// Indent-aware for the same reason `detect_list_marker` is (#2839): column 0
/// only meant a quote nested under a list item drew no marker and highlighted
/// as prose, on every surface that reads this table. The space after `>` is
/// still required — `>x` is not a quote — except for a line that is nothing
/// but the marker.
fn detect_quote_marker(line: &[char]) -> Option<(usize, usize)> {
    let indent = line.iter().take_while(|c| matches!(c, ' ' | '\t')).count();
    let rest = &line[indent..];
    match rest {
        ['>', ' ', ..] => Some((indent, 2)),
        ['>'] => Some((indent, 1)),
        _ => None,
    }
}

/// Emit inline spans for one segment (paragraph, heading content, list-item
/// content, block-quote content, or a table cell). Unstyled gaps get
/// `base_kind` — `HeadingText` (with `heading_level`) for a heading, `QuoteText`
/// for a quote, `TableCell` for a cell, else `BodyText`. The inline probes
/// themselves (bold, wikilink, …) are identical everywhere, so a `[[wikilink]]`
/// is classified the same inside a quote or a cell as in a paragraph (#2224).
fn emit_inline_spans(
    text: &[char],
    base: usize,
    base_kind: HighlightClass,
    heading_level: Option<u8>,
    opts: &HighlightOpts,
    spans: &mut Vec<HighlightSpan>,
) {
    let len = text.len();
    if len == 0 {
        return;
    }

    // (start, end, class) triples relative to `text`, collected in scan order.
    // `scan_inline` covers the WHOLE range: gaps between tokens come back
    // classed as `base_kind`, so nested content keeps its enclosing class
    // instead of falling back to body text.
    let mut inline: Vec<(usize, usize, HighlightClass)> = Vec::new();
    scan_inline(text, 0, len, base_kind, &mut inline, 0, true, opts);

    // Fill gaps between inline tokens with the segment's base class. A span
    // carrying the base class is emitted through `default` so it keeps the
    // segment's `heading_level`; everything else is a token.
    let default = |start: usize, end: usize| HighlightSpan {
        range: Range::new(base + start, base + end),
        range_utf16: Range::new(base + start, base + end),
        kind: base_kind,
        heading_level,
    };

    let mut pos = 0;
    for &(s, e, kind) in &inline {
        if s > pos {
            spans.push(default(pos, s));
        }
        if kind == base_kind {
            spans.push(default(s, e));
        } else {
            spans.push(span(base + s, base + e, kind));
        }
        pos = e;
    }
    if pos < len {
        spans.push(default(pos, len));
    }
}

/// How deep emphasis may nest before the scanner stops descending. Real prose
/// does not stack four levels of emphasis; the cap only bounds the cost of a
/// pathological document (`***********x***********`).
const MAX_INLINE_DEPTH: u8 = 4;

/// Scan `text[from..to)` for inline tokens, pushing `(start, end, class)`
/// triples in order and classing every gap as `content_kind`.
///
/// Recursive, and that is the point. The scanner used to emit a content run as
/// ONE span and jump past it, so markers nested inside emphasis were never
/// looked at: `~~**bold strike**~~` concealed its `~~` and left a literal
/// `**bold strike**` on screen, and the deeper the nesting the more markup
/// surfaced — the exact opposite of what Visual mode promises, and worst in the
/// text an author has emphasised most.
///
/// Nested content takes its INNERMOST class (the inner phrase of
/// `**bold *and italic* here**` classes italic, not bold). The run table is a
/// flat, non-overlapping partition and `RichClass` names one treatment, so a
/// combined bold-italic class would mean a new FFI enum variant across every
/// shell. Concealing the markers is the fix that matters; combined styling is a
/// separate decision, filed rather than guessed at here.
/// `links: false` inside the text of a link — see [`scan_inline`].
// Eight parameters, and each one is load-bearing: the text and its bounds, the
// class gaps fall back to, the output, the depth cap, whether links may nest,
// and which optional grammars the author has switched on. Bundling them into a
// struct would only move the list.
#[allow(clippy::too_many_lines, clippy::too_many_arguments)]
fn scan_inline(
    text: &[char],
    from: usize,
    to: usize,
    content_kind: HighlightClass,
    inline: &mut Vec<(usize, usize, HighlightClass)>,
    depth: u8,
    links: bool,
    opts: &HighlightOpts,
) {
    let len = to;
    let mut i = from;
    // Start of the current run of unclassified characters.
    let mut gap = from;
    // Emit the pending gap, then a token; keeps `inline` ordered and covering.
    macro_rules! flush_gap {
        ($at:expr) => {
            if $at > gap {
                inline.push((gap, $at, content_kind));
            }
        };
    }

    /// Descend into a delimited content range, or — at the depth cap — emit it
    /// whole so the range stays covered.
    #[allow(clippy::too_many_arguments)] // mirrors `scan_inline`, which it calls
    fn descend(
        text: &[char],
        s: usize,
        e: usize,
        kind: HighlightClass,
        inline: &mut Vec<(usize, usize, HighlightClass)>,
        depth: u8,
        links: bool,
        opts: &HighlightOpts,
    ) {
        if e <= s {
            return;
        }
        if depth + 1 >= MAX_INLINE_DEPTH {
            inline.push((s, e, kind));
        } else {
            scan_inline(text, s, e, kind, inline, depth + 1, links, opts);
        }
    }

    while i < len {
        // Inline code: `…`. Code content is VERBATIM — never descended into,
        // because a `*` inside backticks is a character, not a delimiter.
        if text[i] == '`' {
            if let Some(close) = find_single_closing(text, i + 1, '`') {
                if close < len {
                    flush_gap!(i);
                    inline.push((i, i + 1, HighlightClass::InlineCodeDelimiter));
                    if close > i + 1 {
                        inline.push((i + 1, close, HighlightClass::CodeContent));
                    }
                    inline.push((close, close + 1, HighlightClass::InlineCodeDelimiter));
                    i = close + 1;
                    gap = i;
                    continue;
                }
            }
        }

        // Highlight: `==marked text==`. On for everyone, and it needs no
        // permission: `==` is not a sequence prose produces by accident, and it
        // is the one of the three marks that means something in an EDITOR
        // rather than in a formula — a reader's pen, a note you leave in your
        // own document about your own document.
        //
        // Descended into, unlike the notation marks below: a highlight is a
        // wash over prose, and the prose inside it keeps its bold, its
        // emphasis, its code and its strike.
        if text[i] == '=' && i + 1 < len && text[i + 1] == '=' {
            if let Some(close) = find_closing_pattern(text, i + 2, "==") {
                if close + 2 <= len && close > i + 2 {
                    flush_gap!(i);
                    inline.push((i, i + 2, HighlightClass::MarkDelimiter));
                    descend(
                        text,
                        i + 2,
                        close,
                        HighlightClass::HighlightContent,
                        inline,
                        depth,
                        links,
                        opts,
                    );
                    inline.push((close, close + 2, HighlightClass::MarkDelimiter));
                    i = close + 2;
                    gap = i;
                    continue;
                }
            }
        }

        // Bold: **…** (*** treated as a bold delimiter for coloring).
        //
        // Gated on the CommonMark flanking rules (spec 2026-09-01, B1). Without
        // them `a ** b ** c` bolded ` b `, and prose that multiplies —
        // `5 * 4 = 20 and 3 * 2 = 6` — silently went italic, in Visual mode, in
        // read mode and in export. `_` has been gated since it landed; `*` was
        // paired on proximity alone, and typing markdown in Visual mode is what
        // made that unignorable.
        if text[i] == '*'
            && i + 1 < len
            && text[i + 1] == '*'
            && emphasis::run_flanking(text, i, run_end(text, i, '*')).0
        {
            let open_len = if i + 2 < len && text[i + 2] == '*' {
                3
            } else {
                2
            };
            if let Some(close) = find_closing_run(text, i + open_len, open_len, '*') {
                if close + open_len <= len {
                    flush_gap!(i);
                    inline.push((i, i + open_len, HighlightClass::BoldDelimiter));
                    descend(
                        text,
                        i + open_len,
                        close,
                        HighlightClass::BoldContent,
                        inline,
                        depth,
                        links,
                        opts,
                    );
                    inline.push((close, close + open_len, HighlightClass::BoldDelimiter));
                    i = close + open_len;
                    gap = i;
                    continue;
                }
            }
        }

        // Italic: *…* (single star, not part of **). Flanking-gated, as above.
        if text[i] == '*'
            && !(i + 1 < len && text[i + 1] == '*')
            && emphasis::run_flanking(text, i, i + 1).0
        {
            if let Some(close) = find_closing_run(text, i + 1, 1, '*') {
                if close < len {
                    flush_gap!(i);
                    inline.push((i, i + 1, HighlightClass::ItalicDelimiter));
                    descend(
                        text,
                        i + 1,
                        close,
                        HighlightClass::ItalicContent,
                        inline,
                        depth,
                        links,
                        opts,
                    );
                    inline.push((close, close + 1, HighlightClass::ItalicDelimiter));
                    i = close + 1;
                    gap = i;
                    continue;
                }
            }
        }

        // Underscore emphasis: `_em_`, `__strong__`, `___both___`.
        //
        // The same three constructs as the asterisk forms, and CommonMark
        // treats them identically — but the core only ever recognised `*`, so
        // in Visual mode the SAME emphasis read clean written one way and
        // showed its marks written the other. No reader can account for that.
        //
        // `_` flanking is stricter than `*` (see `emphasis::underscore_flanking`)
        // and that strictness is load-bearing: without it `snake_case_name` and
        // `un__frigging__believable` would italicise, which is why the rule is
        // borrowed from the crate's one CommonMark resolver rather than guessed
        // at a second time here.
        if text[i] == '_' {
            let run_end = (i..len).find(|&k| text[k] != '_').unwrap_or(len);
            let open_len = (run_end - i).min(3);
            if emphasis::underscore_flanking(text, i, run_end).0 {
                if let Some(close) = find_closing_underscore(text, i + open_len, len, open_len) {
                    flush_gap!(i);
                    // A run of 2+ reads as strong, matching the `**` branch's
                    // treatment of `***` as a bold delimiter.
                    let (delim, content) = if open_len >= 2 {
                        (HighlightClass::BoldDelimiter, HighlightClass::BoldContent)
                    } else {
                        (
                            HighlightClass::ItalicDelimiter,
                            HighlightClass::ItalicContent,
                        )
                    };
                    inline.push((i, i + open_len, delim));
                    descend(
                        text,
                        i + open_len,
                        close,
                        content,
                        inline,
                        depth,
                        links,
                        opts,
                    );
                    inline.push((close, close + open_len, delim));
                    i = close + open_len;
                    gap = i;
                    continue;
                }
            }
        }

        // Strikethrough: ~~…~~ — flanking-gated for the same reason as `*`
        // (spec 2026-09-01, B1). GFM runs strikethrough through the same
        // delimiter-run machinery as emphasis, so `a ~~ s ~~ b` is prose, not a
        // deletion. Rarer in the wild than the multiplication sign that made
        // the star case urgent, but the identical defect.
        if text[i] == '~'
            && i + 1 < len
            && text[i + 1] == '~'
            && emphasis::run_flanking(text, i, run_end(text, i, '~')).0
        {
            if let Some(close) = find_closing_run(text, i + 2, 2, '~') {
                if close + 2 <= len {
                    flush_gap!(i);
                    inline.push((i, i + 2, HighlightClass::StrikeDelimiter));
                    descend(
                        text,
                        i + 2,
                        close,
                        HighlightClass::StrikeContent,
                        inline,
                        depth,
                        links,
                        opts,
                    );
                    inline.push((close, close + 2, HighlightClass::StrikeDelimiter));
                    i = close + 2;
                    gap = i;
                    continue;
                }
            }
        }

        // Notation marks: `^raised^` and `~lowered~` (design 014 · 4).
        //
        // Off unless the author asked, because a lone tilde in ordinary prose
        // is "about" — "the walk takes ~5 min" must not acquire a subscript
        // because a document elsewhere mentioned H~2~O.
        //
        // The subscript rule is **resolved against strike, not placed beside
        // it**: the `~~` branch above has already run and consumed every double
        // tilde, and the guards here refuse a `~` that touches another one. So
        // enabling notation cannot change the meaning of a document already
        // written with `~~strike~~`.
        //
        // Content is NOT descended into. Notation is a run of characters, not
        // prose: an `*` inside a subscript is a star.
        if opts.marks_notation && (text[i] == '^' || text[i] == '~') {
            let sigil = text[i];
            let adjacent =
                (i + 1 < len && text[i + 1] == sigil) || (i > from && text[i - 1] == sigil);
            if !adjacent {
                if let Some(close) = find_notation_close(text, i + 1, len, sigil) {
                    let content = if sigil == '^' {
                        HighlightClass::SuperscriptContent
                    } else {
                        HighlightClass::SubscriptContent
                    };
                    flush_gap!(i);
                    inline.push((i, i + 1, HighlightClass::MarkDelimiter));
                    inline.push((i + 1, close, content));
                    inline.push((close, close + 1, HighlightClass::MarkDelimiter));
                    i = close + 1;
                    gap = i;
                    continue;
                }
            }
        }

        // Inline math: `$…$` (design 014 · 3). Off unless the author asked,
        // because a dollar sign is not a delimiter, it is money — and a
        // sentence about what two mornings of fieldwork cost is not an edge
        // case, it is most prose that mentions a price.
        //
        // Verbatim like inline code: TeX is not prose either.
        if opts.inline_math && text[i] == '$' {
            if let Some(close) = find_inline_math_close(text, i + 1, len) {
                flush_gap!(i);
                inline.push((i, i + 1, HighlightClass::MathDelimiter));
                inline.push((i + 1, close, HighlightClass::MathContent));
                inline.push((close, close + 1, HighlightClass::MathDelimiter));
                i = close + 1;
                gap = i;
                continue;
            }
        }

        // Footnote reference: `[^label]`. Probed ahead of every bracket
        // grammar below — none of them would match it (there is no `](` and no
        // `][`), but a reference is a distinct construct and reading it first
        // says so.
        if let Some((_, end)) = footnote::reference_at(text, i).filter(|&(_, e)| e <= len) {
            flush_gap!(i);
            inline.push((i, end, HighlightClass::FootnoteRef));
            i = end;
            gap = i;
            continue;
        }

        // Inline image: `![alt](src)`.
        //
        // Probed before the link rules, because `![alt](src)` opens with a `!`
        // that the link rule cannot see: it matched the `[alt](src)` part and
        // left the `!` behind as body text, so an image mid-sentence rendered
        // as a stray `!` followed by its alt text.
        //
        // Alt text is what the image HAS to say when it cannot be drawn, so it
        // takes `LinkText` (copied) while the `![`, `](`, src and `)` conceal
        // as apparatus. A block that is ONLY an image never reaches here — that
        // is `RichAffordance::Image`, and the surface draws the picture.
        //
        // Allowed even where links are not (see `links` below): CommonMark
        // forbids a link inside a link, but an image inside one is legal and
        // ordinary — a clickable thumbnail.
        if text[i] == '!' && i + 1 < len && text[i + 1] == '[' {
            if let Some((bracket_close, paren_close)) =
                find_link_parts(text, i + 2).filter(|&(_, p)| p < len)
            {
                flush_gap!(i);
                inline.push((i, i + 2, HighlightClass::LinkBracket));
                if bracket_close > i + 2 {
                    inline.push((i + 2, bracket_close, HighlightClass::LinkText));
                }
                inline.push((
                    bracket_close,
                    bracket_close + 2,
                    HighlightClass::LinkBracket,
                ));
                if paren_close > bracket_close + 2 {
                    inline.push((bracket_close + 2, paren_close, HighlightClass::LinkUrl));
                }
                inline.push((paren_close, paren_close + 1, HighlightClass::LinkBracket));
                i = paren_close + 1;
                gap = i;
                continue;
            }
        }

        // Autolink: `<https://…>` / `<name@example.com>`. The URL IS the
        // display text here, so only the angle brackets are apparatus. Guarded
        // so an HTML tag (`<strong>`) is never mistaken for one.
        if links && text[i] == '<' {
            if let Some(close) = find_autolink_close(text, i, len) {
                flush_gap!(i);
                inline.push((i, i + 1, HighlightClass::LinkBracket));
                inline.push((i + 1, close, HighlightClass::LinkText));
                inline.push((close, close + 1, HighlightClass::LinkBracket));
                i = close + 1;
                gap = i;
                continue;
            }
        }

        // Wikilink: [[id]] / [[id|Title]] (#2065). MUST be probed before the
        // inline-link rule: `[[id|Title]]` opens with a `[`, and the inline rule
        // would either mis-fire or (having no `](`) fail and drop the whole run
        // to body text — which is exactly why the editor core used to be blind
        // to wikilinks. The grammar is the crate's ONE scanner (`wikilink.rs`),
        // shared with the export resolver and the table probe.
        if links && text[i] == '[' {
            // `w.end <= len`: the shared scanner reads to the end of the
            // SEGMENT, but a recursive scan is bounded by its content range. A
            // construct that starts inside the range and ends outside it is not
            // this range's to classify — emitting it would push spans past the
            // bound and break the covering-partition invariant.
            if let Some(w) = wikilink::parse_at(text, i).filter(|w| w.end <= len) {
                flush_gap!(i);
                inline.push((i, i + 2, HighlightClass::WikilinkBracket));
                inline.push((w.target.0, w.target.1, HighlightClass::WikilinkTarget));
                if let Some(p) = w.pipe {
                    // A Title that TRIMS EMPTY (`[[id|]]`, `[[id|   ]]`) is not a
                    // display text: `parse_wiki_links` falls back to the id, and so
                    // must the presentation — otherwise the link would render as
                    // nothing at all. The whole `|…` is then apparatus (concealed),
                    // and the id stays the visible text.
                    match w.label.filter(|l| !is_blank(&text[l.0..l.1])) {
                        Some(label) => {
                            inline.push((p, p + 1, HighlightClass::WikilinkBracket));
                            inline.push((label.0, label.1, HighlightClass::WikilinkText));
                        }
                        None => inline.push((p, w.close, HighlightClass::WikilinkBracket)),
                    }
                }
                inline.push((w.close, w.end, HighlightClass::WikilinkBracket));
                i = w.end;
                gap = i;
                continue;
            }
        }

        // Link: [text](url)
        if links && text[i] == '[' {
            // Bounded for the same reason as the wikilink probe above.
            if let Some((bracket_close, paren_close)) =
                find_link_parts(text, i + 1).filter(|&(_, p)| p < len)
            {
                flush_gap!(i);
                inline.push((i, i + 1, HighlightClass::LinkBracket));
                // Descend into the link text with LINKS DISABLED — which is
                // CommonMark's own rule, not a compromise: "links may not
                // contain other links, at any level of nesting", while an image
                // inside a link is legal and ordinary (a clickable thumbnail).
                //
                // So `[![thumb](t.png)](target)` classifies its inner image,
                // and `[**bold link**](url)` conceals its `**` — while a
                // wikilink inside link text stays unclassified, exactly as
                // the wikilink grammar's own agreement test pins.
                // The outer link still wins for tap and conceal treatment,
                // because nothing inside it can be a link.
                descend(
                    text,
                    i + 1,
                    bracket_close,
                    HighlightClass::LinkText,
                    inline,
                    depth,
                    false,
                    opts,
                );
                inline.push((
                    bracket_close,
                    bracket_close + 2,
                    HighlightClass::LinkBracket,
                ));
                if paren_close > bracket_close + 2 {
                    inline.push((bracket_close + 2, paren_close, HighlightClass::LinkUrl));
                }
                inline.push((paren_close, paren_close + 1, HighlightClass::LinkBracket));
                i = paren_close + 1;
                gap = i;
                continue;
            }
        }

        // Reference link: `[text][label]`, and the collapsed `[text][]`.
        //
        // How people write documents with a lot of links — not an exotic
        // corner. The core projected the inline form only, so a reference link
        // sat on screen as its raw source while the inline link beside it read
        // clean.
        //
        // The LABEL is apparatus and conceals as `LinkUrl` — which is also what
        // it points at, and the surface's link popover already knows how to
        // treat that class. The SHORTCUT form (`[Daring Fireball]`, no second
        // bracket pair) is deliberately NOT matched: it needs a definition to
        // exist, definitions usually live in another block, and this projection
        // sees one block at a time. Concealing brackets around text that turned
        // out not to be a link would hide real prose.
        if links && text[i] == '[' {
            if let Some((bracket_close, label_close)) = find_reference_link_parts(text, i + 1, len)
            {
                flush_gap!(i);
                inline.push((i, i + 1, HighlightClass::LinkBracket));
                // Descended into with links disabled, same rule as above.
                descend(
                    text,
                    i + 1,
                    bracket_close,
                    HighlightClass::LinkText,
                    inline,
                    depth,
                    false,
                    opts,
                );
                inline.push((
                    bracket_close,
                    bracket_close + 2,
                    HighlightClass::LinkBracket,
                ));
                if label_close > bracket_close + 2 {
                    inline.push((bracket_close + 2, label_close, HighlightClass::LinkUrl));
                }
                inline.push((label_close, label_close + 1, HighlightClass::LinkBracket));
                i = label_close + 1;
                gap = i;
                continue;
            }
        }

        // Hashtag: `#tag` — the shared `amicus-markdown` grammar
        // `(?i)(?:^|[^0-9A-Za-z_`])#([a-z0-9][a-z0-9_-]*)` (#2001). The `#` must
        // sit at a word boundary (start, or after a non-word char other than backtick or backslash),
        // its first char alphanumeric, then `[a-z0-9_-]`. Probed last: it is the
        // lowest-precedence inline token, and inline code has already consumed any
        // `#` inside backticks, so a tag never fires within code. The whole `#tag`
        // (sigil included) is one styled run.
        if text[i] == '#' {
            let at_boundary = i == 0 || {
                let p = text[i - 1];
                !(p.is_ascii_alphanumeric() || p == '_' || p == '`' || p == b'\\' as char)
            };
            if at_boundary && i + 1 < len && text[i + 1].is_ascii_alphanumeric() {
                let mut k = i + 2;
                while k < len
                    && (text[k].is_ascii_alphanumeric() || text[k] == '_' || text[k] == '-')
                {
                    k += 1;
                }
                flush_gap!(i);
                inline.push((i, k, HighlightClass::Hashtag));
                i = k;
                gap = i;
                continue;
            }
        }

        i += 1;
    }
    flush_gap!(len);
}

/// The closing `sigil` of a notation mark opened just before `from`, or `None`.
///
/// The body must be **non-empty and free of whitespace** — which is the one
/// rule that keeps notation from swallowing prose, and the reason it is stated
/// once here rather than twice. No whitespace also means no newline, so a mark
/// can never span a line: a stray `^` at the end of a paragraph closes nothing.
fn find_notation_close(text: &[char], from: usize, to: usize, sigil: char) -> Option<usize> {
    let close = (from..to).find(|&k| text[k] == sigil)?;
    if close == from {
        return None;
    }
    (!text[from..close].iter().any(|c| c.is_whitespace())).then_some(close)
}

/// The closing `$` of an inline formula opened just before `from`, or `None`.
///
/// The delimiters must **hug** their content — no space after the opening `$`,
/// none before the closing one — and the body must hold no second `$` and no
/// newline. None of this makes `$` safe (which is why inline math ships off);
/// it is what keeps the grammar honest once an author has switched it on, and
/// it is exactly what stops "cost $40 in fuel and $18 in coffee" from becoming
/// a formula, since the closing candidate is preceded by a space.
fn find_inline_math_close(text: &[char], from: usize, to: usize) -> Option<usize> {
    if text.get(from).is_none_or(|c| c.is_whitespace()) {
        return None;
    }
    let close = (from + 1..to).find(|&k| text[k] == '$')?;
    let body = &text[from..close];
    if body.contains(&'\n') || body.last().is_some_and(|c| c.is_whitespace()) {
        return None;
    }
    Some(close)
}

/// A `$$` alone on its line — the opening or closing delimiter of a display
/// formula. Alone matters: `$$x$$` written inline is not a display block, and a
/// line of prose that happens to contain `$$` is not one either.
fn is_math_fence(trimmed: &[char]) -> bool {
    trimmed.len() == 2 && trimmed[0] == '$' && trimmed[1] == '$'
}

/// A frontmatter fence line: exactly `---`, or YAML's `...` document end.
fn is_fm_fence(trimmed: &[char]) -> bool {
    trimmed.len() == 3 && (trimmed.iter().all(|&c| c == '-') || trimmed.iter().all(|&c| c == '.'))
}

/// Classify one line inside the frontmatter block.
///
/// A fence draws nothing in Visual mode and reads as a boundary in Source; a
/// `key: value` line splits into its two halves. Everything else — a comment, a
/// sequence item, a continuation line, a blank — is a value line, which is
/// still better than the two things it used to be: unclassified body text that
/// read as the document's opening paragraph, or, for a `tags: [a, b]`, a run
/// tinted in the CODE palette by a highlighter that had no better idea.
fn emit_frontmatter_line(line: &[char], ls: usize, is_fence: bool, spans: &mut Vec<HighlightSpan>) {
    if line.is_empty() {
        return;
    }
    if is_fence {
        spans.push(span(ls, ls + line.len(), HighlightClass::FrontmatterFence));
        return;
    }
    // `key:` at column zero, the same rule the frontmatter reader uses.
    let indented = line.first().is_some_and(|c| c.is_whitespace());
    let colon = (!indented)
        .then(|| line.iter().position(|&c| c == ':'))
        .flatten()
        .filter(|&c| c > 0 && (c + 1 == line.len() || line[c + 1] == ' '));
    match colon {
        Some(c) => {
            spans.push(span(ls, ls + c + 1, HighlightClass::FrontmatterKey));
            if c + 1 < line.len() {
                spans.push(span(
                    ls + c + 1,
                    ls + line.len(),
                    HighlightClass::FrontmatterValue,
                ));
            }
        }
        None => spans.push(span(ls, ls + line.len(), HighlightClass::FrontmatterValue)),
    }
}

/// First `_` run of exactly `run_len` at or after `from` (and before `to`) that
/// can CLOSE emphasis under the underscore flanking rule.
fn find_closing_underscore(text: &[char], from: usize, to: usize, run_len: usize) -> Option<usize> {
    let mut i = from;
    while i < to {
        if text[i] == '_' {
            let end = (i..to).find(|&k| text[k] != '_').unwrap_or(to);
            if end - i >= run_len && i > from && emphasis::underscore_flanking(text, i, end).1 {
                return Some(i);
            }
            i = end;
        } else {
            i += 1;
        }
    }
    None
}

/// For a `<` at `open`: the position of the `>` closing an AUTOLINK, or `None`
/// when this is ordinary text or an HTML tag.
///
/// CommonMark's autolink is `<` + an absolute URI or an email + `>`. The guard
/// matters more than the match: `<strong>`, `<div align="center">` and a bare
/// `a < b` must all fall through, so the content has to be non-empty, free of
/// whitespace and `<`, and look like a URI (`scheme:`) or an email (`@` with a
/// following dot).
fn find_autolink_close(text: &[char], open: usize, to: usize) -> Option<usize> {
    let close = (open + 1..to).find(|&k| text[k] == '>')?;
    let body = &text[open + 1..close];
    if body.is_empty() || body.iter().any(|c| c.is_whitespace() || *c == '<') {
        return None;
    }
    let scheme = body
        .iter()
        .position(|&c| c == ':')
        .is_some_and(|p| p > 0 && body[..p].iter().all(|c| c.is_ascii_alphanumeric()));
    let email = body
        .iter()
        .position(|&c| c == '@')
        .is_some_and(|p| p > 0 && body[p + 1..].contains(&'.'));
    (scheme || email).then_some(close)
}

/// For a `[` at `start - 1`: the positions of the matching `]` (which must be
/// directly followed by `[`) and of the label's closing `]`. Covers both the
/// full reference form `[text][label]` and the collapsed `[text][]`.
fn find_reference_link_parts(text: &[char], start: usize, to: usize) -> Option<(usize, usize)> {
    let bracket_close = (start..to).find(|&i| text[i] == ']')?;
    if bracket_close + 1 >= to || text[bracket_close + 1] != '[' {
        return None;
    }
    let label_close = (bracket_close + 2..to).find(|&i| text[i] == ']')?;
    // A label may not itself contain a bracket — that would be two constructs.
    if text[bracket_close + 2..label_close]
        .iter()
        .any(|&c| c == '[' || c == ']')
    {
        return None;
    }
    Some((bracket_close, label_close))
}

/// First `ch` strictly after `start` (an immediately-adjacent close would mean
/// empty content, which is not a token).
fn find_single_closing(text: &[char], start: usize, ch: char) -> Option<usize> {
    (start + 1..text.len()).find(|&i| text[i] == ch)
}

/// First occurrence of `pattern` strictly after `start`.
fn find_closing_pattern(text: &[char], start: usize, pattern: &str) -> Option<usize> {
    let p: Vec<char> = pattern.chars().collect();
    if start + p.len() > text.len() {
        return None;
    }
    (start + 1..=text.len() - p.len()).find(|&i| text[i..i + p.len()] == p[..])
}

/// The end of the run of `ch` beginning at `i` — the boundary the flanking
/// rules are asked about, which is not the 2-or-3 the bold branch consumes
/// (`****` opens with three and runs to four).
fn run_end(text: &[char], i: usize, ch: char) -> usize {
    (i..text.len())
        .find(|&k| text[k] != ch)
        .unwrap_or(text.len())
}

/// First run of `ch` strictly after `start` that is at least `min_len` long and
/// may CLOSE emphasis (right-flanking). Returns the run's start.
///
/// Replaces a literal [`find_closing_pattern`] search for the delimiter forms
/// CommonMark resolves by delimiter run: a closing delimiter is not merely the
/// same characters in the same order, it has to be right-flanking. `a *b * c* d`
/// is the case that shows the difference — the middle `*` is surrounded by
/// spaces and closes nothing, so the emphasis runs on to the third star and
/// reads `<em>b * c</em>`.
fn find_closing_run(text: &[char], start: usize, min_len: usize, ch: char) -> Option<usize> {
    let n = text.len();
    let mut i = start + 1;
    while i < n {
        if text[i] == ch {
            let end = run_end(text, i, ch);
            // A single `*` must be closed by a single `*`; `**` and `~~` take
            // any run long enough. `min_len == 1` is therefore exact, not a
            // floor — otherwise `a *b** c` would close italic on the `**`.
            let fits = if min_len == 1 {
                end - i == 1
            } else {
                end - i >= min_len
            };
            if fits && emphasis::run_flanking(text, i, end).1 {
                return Some(i);
            }
            i = end;
        } else {
            i += 1;
        }
    }
    None
}

/// For a `[` at `start - 1`: the positions of the matching `]` (which must be
/// directly followed by `(`) and of the closing `)`.
///
/// Both halves are BALANCED, and both had to be:
///
/// - Brackets, because an image inside a link is ordinary markdown. Taking the
///   first `](` made `[![thumb](t.png)](target)` parse as a link whose text was
///   `![thumb` and whose URL was `t.png`, leaving `](target)` behind as prose.
/// - Parentheses, because URLs contain them. Taking the first `)` made
///   `[Wikipedia](…/Markdown_(disambiguation))` render as `Wikipedia)` — the
///   link stopped early and its own last character leaked into the sentence.
///
/// A backslash escapes the next character in both scans, so `\]` and `\)` in a
/// URL do not close anything.
fn find_link_parts(text: &[char], start: usize) -> Option<(usize, usize)> {
    let n = text.len();
    // Balanced `]`: `start` is already inside the opening `[`, so depth 0 means
    // the next unmatched `]` closes the link text.
    let mut i = start;
    let mut depth = 0u32;
    let bracket_close = loop {
        if i >= n {
            return None;
        }
        match text[i] {
            '\\' => i += 1,
            '[' => depth += 1,
            ']' if depth == 0 => break i,
            ']' => depth -= 1,
            _ => {}
        }
        i += 1;
    };
    if bracket_close + 1 >= n || text[bracket_close + 1] != '(' {
        return None;
    }
    // Balanced `)`.
    let mut j = bracket_close + 2;
    let mut paren = 0u32;
    let paren_close = loop {
        if j >= n {
            return None;
        }
        match text[j] {
            '\\' => j += 1,
            '(' => paren += 1,
            ')' if paren == 0 => break j,
            ')' => paren -= 1,
            _ => {}
        }
        j += 1;
    };
    Some((bracket_close, paren_close))
}

/// Spans for a table data/header row: `|` chars become `TablePipe`, runs
/// between pipes become `TableCell` (upgraded to `TableHeaderCell` when the
/// separator row is found).
fn emit_table_row_spans(
    line: &[char],
    base: usize,
    opts: &HighlightOpts,
    spans: &mut Vec<HighlightSpan>,
) {
    let len = line.len();
    let mut i = 0;
    while i < len {
        if line[i] == '|' {
            spans.push(span(base + i, base + i + 1, HighlightClass::TablePipe));
            i += 1;
        } else {
            // Cell content runs to the next UNMASKED pipe. A wikilink's own `|`
            // (`[[id|Title]]`) is grammar, not a cell boundary (#2224) — the same
            // masking `pipes_outside_wikilinks` uses to detect the row — so skip
            // the whole wikilink when hunting the boundary, then let
            // `emit_inline_spans` re-parse it as a proper wikilink inside the cell.
            let start = i;
            while i < len && line[i] != '|' {
                if line[i] == '[' {
                    if let Some(w) = wikilink::parse_at(line, i) {
                        i = w.end;
                        continue;
                    }
                }
                i += 1;
            }
            emit_inline_spans(
                &line[start..i],
                base + start,
                HighlightClass::TableCell,
                None,
                opts,
                spans,
            );
        }
    }
}

/// Fill gaps in a sorted, non-overlapping span list with `BodyText` so the
/// result covers `[0, total)` completely.
fn fill_gaps(spans: &mut Vec<HighlightSpan>, total: usize) {
    let mut filled: Vec<HighlightSpan> = Vec::with_capacity(spans.len() + 4);
    let mut pos = 0usize;
    for s in spans.iter() {
        if (s.range.start as usize) > pos {
            filled.push(span(pos, s.range.start as usize, HighlightClass::BodyText));
        }
        filled.push(*s);
        pos = s.range.end as usize;
    }
    if pos < total {
        filled.push(span(pos, total, HighlightClass::BodyText));
    }
    *spans = filled;
}

#[cfg(test)]
mod tests {
    use super::highlight_spans;
    use crate::{HighlightClass as C, HighlightOpts, HighlightSpan};

    /// Coverage + ordering invariant every result must satisfy.
    fn assert_covering(spans: &[HighlightSpan], source: &str) {
        let total = source.chars().count();
        let mut pos = 0u32;
        for s in spans {
            assert_eq!(s.range.start, pos, "gap/overlap at {pos} in {source:?}");
            assert!(s.range.end > s.range.start, "empty span in {source:?}");
            assert_eq!(
                s.heading_level.is_some(),
                s.kind == C::HeadingText,
                "heading_level rides exactly on HeadingText ({source:?})"
            );
            pos = s.range.end;
        }
        assert_eq!(pos as usize, total, "total coverage of {source:?}");
    }

    #[test]
    fn a_setext_heading_highlights_as_heading_text_and_marker() {
        // 036 · R19 · 1: the text line is `HeadingText` at its level and the
        // underline is the `HeadingMarker` — the same two classes an ATX
        // heading emits, so every surface styles both spellings alike.
        for (source, level, underline_at) in [("Title\n===", 1, 6), ("Sub\n---", 2, 4)] {
            let spans = highlight_spans(source, &HighlightOpts::default());
            assert_covering(&spans, source);
            assert!(
                spans
                    .iter()
                    .any(|s| s.kind == C::HeadingText && s.heading_level == Some(level)),
                "{source:?}: {spans:?}"
            );
            assert!(
                spans
                    .iter()
                    .any(|s| s.kind == C::HeadingMarker && s.range.start == underline_at),
                "{source:?}: {spans:?}"
            );
        }
        // A rule with nothing but a blank above it is still a rule, and a rule
        // under a rule is two rules.
        assert_eq!(
            kinds("\n---"),
            vec![C::BodyText, C::HorizontalRule],
            "blank then rule"
        );
        assert_eq!(
            kinds("---\n---"),
            vec![C::HorizontalRule, C::BodyText, C::HorizontalRule]
        );
    }

    #[test]
    fn a_nested_list_marker_is_a_list_marker() {
        // 036 · finding 19: `detect_list_marker` matched column 0 only, so a
        // nested task never became a `TaskMarker` and never drew a box, and a
        // nested bullet lost its dash for the same reason.
        let source = "- [ ] top\n  - [ ] nested\n    1. deeper";
        let spans = highlight_spans(source, &HighlightOpts::default());
        assert_covering(&spans, source);
        let markers: Vec<_> = spans.iter().filter(|s| s.kind == C::ListMarker).collect();
        assert_eq!(markers.len(), 3, "{spans:?}");
        assert_eq!(
            (markers[1].range.start, markers[1].range.end),
            (12, 14),
            "nested `- ` at its own column"
        );
        assert_eq!(
            (markers[2].range.start, markers[2].range.end),
            (29, 32),
            "nested `1. ` at its own column"
        );
    }

    fn kinds(source: &str) -> Vec<C> {
        let spans = highlight_spans(source, &HighlightOpts::default());
        assert_covering(&spans, source);
        spans.iter().map(|s| s.kind).collect()
    }

    #[test]
    fn empty_document_yields_no_spans() {
        assert!(highlight_spans("", &HighlightOpts::default()).is_empty());
    }

    #[test]
    fn plain_paragraph_is_body_text() {
        assert_eq!(kinds("hello world"), vec![C::BodyText]);
    }

    #[test]
    fn heading_marker_and_text_with_level() {
        let spans = highlight_spans("### Three", &HighlightOpts::default());
        assert_covering(&spans, "### Three");
        assert_eq!(spans[0].kind, C::HeadingMarker);
        assert_eq!(spans[0].range.end, 4); // "### " incl. the space
        assert_eq!(spans[1].kind, C::HeadingText);
        assert_eq!(spans[1].heading_level, Some(3));
    }

    #[test]
    fn bare_hashes_are_a_heading_like_segment_says() {
        // Divergence from Trellis: blocks.rs treats `##` (EOL, no space) as a
        // heading, so the highlighter does too.
        assert_eq!(kinds("##"), vec![C::HeadingMarker]);
    }

    #[test]
    fn inline_hashtag_is_styled_but_never_a_heading() {
        // A leading inline `#tag` is a HASHTAG run (#2001), not a heading marker,
        // and the trailing prose stays body text.
        assert_eq!(kinds("#tag here"), vec![C::Hashtag, C::BodyText]);
        // Seven hashes with no alphanumeric after the sigil is neither a heading
        // nor a hashtag — plain body text.
        assert_eq!(kinds("####### deep"), vec![C::BodyText]);
    }

    #[test]
    fn hashtag_grammar_matches_the_shared_markdown_scanner() {
        // Mid-line, at a word boundary → a tag; the surrounding prose is body.
        assert_eq!(
            kinds("a #life and #to-do here"),
            vec![
                C::BodyText,
                C::Hashtag,
                C::BodyText,
                C::Hashtag,
                C::BodyText
            ],
        );
        // A `#` glued to a preceding word char is NOT a tag (e.g. `C#`, `a#b`).
        assert_eq!(kinds("C#"), vec![C::BodyText]);
        assert_eq!(kinds("a#b"), vec![C::BodyText]);
        assert_eq!(kinds(r"Confirmation \#A4471"), vec![C::BodyText]);
        // The sigil's first char must be alphanumeric: `#-x` is not a tag (and
        // `#-` is not a heading marker either).
        assert_eq!(kinds("#-x"), vec![C::BodyText]);
        // A `#` inside inline code never fires a tag (code consumes it first).
        assert_eq!(
            kinds("`#nope`"),
            vec![
                C::InlineCodeDelimiter,
                C::CodeContent,
                C::InlineCodeDelimiter
            ],
        );
        // The whole `#tag` — sigil included — is one run.
        let spans = highlight_spans("#life", &HighlightOpts::default());
        assert_eq!(spans.len(), 1);
        assert_eq!(spans[0].kind, C::Hashtag);
        assert_eq!(spans[0].range.start, 0);
        assert_eq!(spans[0].range.end, 5);
    }

    #[test]
    fn bold_and_italic_delimiters_and_content() {
        assert_eq!(
            kinds("a **b** *c*"),
            vec![
                C::BodyText,
                C::BoldDelimiter,
                C::BoldContent,
                C::BoldDelimiter,
                C::BodyText,
                C::ItalicDelimiter,
                C::ItalicContent,
                C::ItalicDelimiter,
            ]
        );
    }

    #[test]
    fn underscore_emphasis_classifies_like_its_asterisk_twin() {
        // The same three constructs, written the other way. Before this the
        // core only knew `*`, so the same emphasis read clean one way and
        // showed its marks the other.
        assert_eq!(
            kinds("_i_"),
            vec![C::ItalicDelimiter, C::ItalicContent, C::ItalicDelimiter]
        );
        assert_eq!(
            kinds("__b__"),
            vec![C::BoldDelimiter, C::BoldContent, C::BoldDelimiter]
        );
        assert_eq!(
            kinds("___both___"),
            vec![C::BoldDelimiter, C::BoldContent, C::BoldDelimiter]
        );
    }

    #[test]
    fn intra_word_underscores_are_not_emphasis() {
        // The whole reason `_` flanking is stricter than `*`: identifiers.
        // `snake_case_name` and `un__frigging__believable` must stay plain, or
        // half of every technical document italicises.
        assert_eq!(kinds("snake_case_name"), vec![C::BodyText]);
        assert_eq!(kinds("un__frigging__believable"), vec![C::BodyText]);
        // …while the asterisk form at a word boundary still works.
        assert_eq!(
            kinds("un**frigging**believable"),
            vec![
                C::BodyText,
                C::BoldDelimiter,
                C::BoldContent,
                C::BoldDelimiter,
                C::BodyText,
            ]
        );
    }

    #[test]
    fn emphasis_nests_instead_of_swallowing_its_content() {
        // The scanner used to emit content as ONE span and jump past it, so a
        // marker nested inside emphasis was never looked at and surfaced on
        // screen — the deeper the nesting, the more markup showed.
        assert_eq!(
            kinds("~~**x**~~"),
            vec![
                C::StrikeDelimiter,
                C::BoldDelimiter,
                C::BoldContent,
                C::BoldDelimiter,
                C::StrikeDelimiter,
            ]
        );
        assert_eq!(
            kinds("**a *b* c**"),
            vec![
                C::BoldDelimiter,
                C::BoldContent,
                C::ItalicDelimiter,
                C::ItalicContent,
                C::ItalicDelimiter,
                C::BoldContent,
                C::BoldDelimiter,
            ]
        );
    }

    #[test]
    fn code_content_is_never_descended_into() {
        // A `*` between backticks is a character, not a delimiter.
        assert_eq!(
            kinds("`*not italic*`"),
            vec![
                C::InlineCodeDelimiter,
                C::CodeContent,
                C::InlineCodeDelimiter,
            ]
        );
    }

    #[test]
    fn reference_and_collapsed_links_classify() {
        assert_eq!(
            kinds("[text][label]"),
            vec![
                C::LinkBracket,
                C::LinkText,
                C::LinkBracket,
                C::LinkUrl,
                C::LinkBracket,
            ]
        );
        // Collapsed: no label to conceal, just the empty bracket pair.
        assert_eq!(
            kinds("[text][]"),
            vec![C::LinkBracket, C::LinkText, C::LinkBracket, C::LinkBracket]
        );
        // The SHORTCUT form is deliberately not a link here: its definition
        // usually lives in another block, and this scanner sees one at a time.
        assert_eq!(kinds("[Daring Fireball]"), vec![C::BodyText]);
    }

    #[test]
    fn inline_image_takes_its_bang_with_it() {
        // The link rule could not see the `!` — it matched `[alt](src)` and
        // left the bang behind, so an image mid-sentence rendered as a stray
        // `!` followed by its alt text.
        assert_eq!(
            kinds("![alt](pic.png)"),
            vec![
                C::LinkBracket,
                C::LinkText,
                C::LinkBracket,
                C::LinkUrl,
                C::LinkBracket,
            ]
        );
        assert_eq!(
            kinds("see ![alt](pic.png) here"),
            vec![
                C::BodyText,
                C::LinkBracket,
                C::LinkText,
                C::LinkBracket,
                C::LinkUrl,
                C::LinkBracket,
                C::BodyText,
            ]
        );
    }

    #[test]
    fn an_image_may_live_inside_a_link_but_a_link_may_not() {
        // CommonMark: "links may not contain other links, at any level of
        // nesting" — while an image inside a link is legal and ordinary (the
        // clickable thumbnail). So link text is descended into with LINKS
        // DISABLED, which fixes the thumbnail and emphasis-in-link-text without
        // touching the outer-link-wins rule.
        let k = kinds("[![thumb](t.png)](target)");
        assert!(
            !k.contains(&C::BodyText),
            "the inner image is classified, not left as raw text: {k:?}"
        );
        // Emphasis inside link text conceals now too.
        assert_eq!(
            kinds("[**bold link**](url)"),
            vec![
                C::LinkBracket,
                C::BoldDelimiter,
                C::BoldContent,
                C::BoldDelimiter,
                C::LinkBracket,
                C::LinkUrl,
                C::LinkBracket,
            ]
        );
        // …but a LINK inside link text is not a link. `nesting_precedence_is_documented`
        // pins the wikilink case; this is the markdown-link one.
        let nested = kinds("[outer [inner](u)](v)");
        assert_eq!(
            nested.iter().filter(|k| **k == C::LinkUrl).count(),
            1,
            "only the outer link has a URL: {nested:?}"
        );
    }

    #[test]
    fn autolinks_classify_but_html_tags_do_not() {
        assert_eq!(
            kinds("<https://example.com/x>"),
            vec![C::LinkBracket, C::LinkText, C::LinkBracket]
        );
        assert_eq!(
            kinds("<test@example.com>"),
            vec![C::LinkBracket, C::LinkText, C::LinkBracket]
        );
        // The guard: markup and arithmetic must fall through untouched.
        assert_eq!(kinds("<strong>bold</strong>"), vec![C::BodyText]);
        assert_eq!(kinds("<div align=\"center\">"), vec![C::BodyText]);
        assert_eq!(kinds("a < b and c > d"), vec![C::BodyText]);
    }

    #[test]
    fn bold_italic_triple_star_counts_as_bold() {
        assert_eq!(
            kinds("***x***"),
            vec![C::BoldDelimiter, C::BoldContent, C::BoldDelimiter]
        );
    }

    #[test]
    fn unmatched_star_and_empty_bold_stay_body_text() {
        assert_eq!(kinds("2 * 3 = 6"), vec![C::BodyText]);
        // Empty bold (no content between the delimiters) is not a token.
        // (A bare `****` line would be a horizontal rule, so keep it mid-text.)
        assert_eq!(kinds("a ****"), vec![C::BodyText]);
    }

    #[test]
    fn strike_content_is_classified() {
        // Divergence from Trellis (which leaves it as body text): native
        // surfaces need to know which text gets the strikethrough attribute.
        assert_eq!(
            kinds("a ~~gone~~ b"),
            vec![
                C::BodyText,
                C::StrikeDelimiter,
                C::StrikeContent,
                C::StrikeDelimiter,
                C::BodyText,
            ]
        );
    }

    #[test]
    fn link_brackets_text_and_url() {
        assert_eq!(
            kinds("[text](url)"),
            vec![
                C::LinkBracket,
                C::LinkText,
                C::LinkBracket,
                C::LinkUrl,
                C::LinkBracket,
            ]
        );
        // Empty text / empty url still emit the brackets.
        assert_eq!(
            kinds("[](u)"),
            vec![C::LinkBracket, C::LinkBracket, C::LinkUrl, C::LinkBracket]
        );
        assert_eq!(
            kinds("[t]()"),
            vec![C::LinkBracket, C::LinkText, C::LinkBracket, C::LinkBracket]
        );
        // No `](…)` → plain text.
        assert_eq!(kinds("[not a link]"), vec![C::BodyText]);
    }

    #[test]
    fn wikilink_bracket_target_and_title() {
        // `[[id|Title]]`: brackets, target, the splitting pipe, the title.
        assert_eq!(
            kinds("[[id|Title]]"),
            vec![
                C::WikilinkBracket,
                C::WikilinkTarget,
                C::WikilinkBracket,
                C::WikilinkText,
                C::WikilinkBracket,
            ]
        );
        // A bare `[[id]]` has no title run — the id IS the display text.
        assert_eq!(
            kinds("[[home]]"),
            vec![C::WikilinkBracket, C::WikilinkTarget, C::WikilinkBracket]
        );
        // Wins over the inline-link rule, and coexists with real links.
        assert_eq!(
            kinds("see [[a|A]] and [t](u)"),
            vec![
                C::BodyText,
                C::WikilinkBracket,
                C::WikilinkTarget,
                C::WikilinkBracket,
                C::WikilinkText,
                C::WikilinkBracket,
                C::BodyText,
                C::LinkBracket,
                C::LinkText,
                C::LinkBracket,
                C::LinkUrl,
                C::LinkBracket,
            ]
        );
        // A title that TRIMS EMPTY is apparatus, not text: `parse_wiki_links`
        // falls back to the id (#1151), so the `|…` joins the concealed brackets
        // and the id stays the visible run. No `WikilinkText` span at all.
        for blank in ["[[id|]]", "[[id|   ]]"] {
            assert_eq!(
                kinds(blank),
                vec![
                    C::WikilinkBracket,
                    C::WikilinkTarget,
                    C::WikilinkBracket,
                    C::WikilinkBracket,
                ],
                "{blank}"
            );
        }
    }

    #[test]
    fn wikilink_pipes_do_not_make_a_line_a_table_row() {
        // Two titled wikilinks carry two pipes — but they are grammar, not cell
        // boundaries, so the line stays a paragraph (segmentation already reads
        // it that way). Before #2065 the ≥2-pipe probe painted this as a table.
        let ks = kinds("see [[a|A]] and [[b|B]]");
        assert!(!ks.iter().any(|k| matches!(
            k,
            C::TablePipe | C::TableCell | C::TableHeaderCell | C::TableSeparator
        )));
        assert_eq!(ks.iter().filter(|k| **k == C::WikilinkText).count(), 2);
        // A real table row still has unmasked pipes at its cell boundaries, even
        // when a cell holds a wikilink.
        assert!(kinds("| [[a|A]] | b |").contains(&C::TablePipe));
    }

    #[test]
    fn malformed_wikilinks_stay_body_text() {
        // Unclosed, single-bracketed, empty id, and a `]` inside the payload —
        // none of these are wikilinks (nor inline links), so they stay body text.
        assert_eq!(kinds("[[unclosed"), vec![C::BodyText]);
        assert_eq!(kinds("[[a]"), vec![C::BodyText]);
        assert_eq!(kinds("[[|no id]]"), vec![C::BodyText]);
        assert_eq!(kinds("[[a|b]x]]"), vec![C::BodyText]);
        // A wikilink cannot span a line break (the per-line scan, web parity).
        assert_eq!(
            kinds("[[a\nb]]"),
            vec![C::BodyText, C::BodyText, C::BodyText]
        );
    }

    #[test]
    fn inline_code_and_backtick_edge_cases() {
        assert_eq!(
            kinds("use `x` now"),
            vec![
                C::BodyText,
                C::InlineCodeDelimiter,
                C::CodeContent,
                C::InlineCodeDelimiter,
                C::BodyText,
            ]
        );
        // Adjacent backticks have no content → not an inline-code token.
        assert_eq!(kinds("``"), vec![C::BodyText]);
        // Unterminated backtick → plain text.
        assert_eq!(kinds("`open"), vec![C::BodyText]);
    }

    #[test]
    fn inline_marks_inside_a_heading_keep_the_level_on_gaps() {
        let src = "# A **b** c";
        let spans = highlight_spans(src, &HighlightOpts::default());
        assert_covering(&spans, src);
        assert_eq!(
            spans.iter().map(|s| s.kind).collect::<Vec<_>>(),
            vec![
                C::HeadingMarker,
                C::HeadingText,
                C::BoldDelimiter,
                C::BoldContent,
                C::BoldDelimiter,
                C::HeadingText,
            ]
        );
        assert!(spans
            .iter()
            .filter(|s| s.kind == C::HeadingText)
            .all(|s| s.heading_level == Some(1)));
    }

    #[test]
    fn fenced_code_with_language_tag() {
        let src = "```rust\nfn main() {}\n```";
        let spans = highlight_spans(src, &HighlightOpts::default());
        assert_covering(&spans, src);
        assert_eq!(
            spans.iter().map(|s| s.kind).collect::<Vec<_>>(),
            vec![C::CodeFence, C::CodeContent, C::CodeFence]
        );
        // The content span owns the newlines around the code line.
        assert_eq!(spans[1].range.start, 7);
        assert_eq!(spans[1].range.end, 21);
    }

    #[test]
    fn tilde_fence_and_empty_fence() {
        assert_eq!(
            kinds("~~~\nx\n~~~"),
            vec![C::CodeFence, C::CodeContent, C::CodeFence]
        );
        // Empty block: the only content is the newline after the opening fence.
        assert_eq!(
            kinds("```\n```"),
            vec![C::CodeFence, C::CodeContent, C::CodeFence]
        );
    }

    #[test]
    fn unterminated_fence_runs_to_end_of_document() {
        assert_eq!(
            kinds("```js\nlet x = 1;"),
            vec![C::CodeFence, C::CodeContent]
        );
        // Fence alone at EOF: no content at all.
        assert_eq!(kinds("```"), vec![C::CodeFence]);
    }

    #[test]
    fn fence_content_is_inert_no_inline_or_heading_detection() {
        let src = "```\n# not a heading **x**\n```";
        let spans = highlight_spans(src, &HighlightOpts::default());
        assert_covering(&spans, src);
        assert!(spans
            .iter()
            .all(|s| matches!(s.kind, C::CodeFence | C::CodeContent)));
    }

    #[test]
    fn inline_code_still_detected_after_a_fence() {
        // Trellis #308 regression: tokens after a closed fence must classify.
        let src = "```\ncode\n```\n\nUse `foo()` and `bar()`.";
        let spans = highlight_spans(src, &HighlightOpts::default());
        assert_covering(&spans, src);
        let delims = spans
            .iter()
            .filter(|s| s.kind == C::InlineCodeDelimiter)
            .count();
        assert_eq!(delims, 4);
    }

    #[test]
    fn bullet_ordered_and_continuation_lines() {
        assert_eq!(
            kinds("- a\n* b\n+ c"),
            vec![
                C::ListMarker,
                C::BodyText,
                C::BodyText,
                C::ListMarker,
                C::BodyText,
                C::BodyText,
                C::ListMarker,
                C::BodyText,
            ]
        );
        assert_eq!(
            kinds("1. x\n12) y"),
            vec![
                C::ListMarker,
                C::BodyText,
                C::BodyText,
                C::ListMarker,
                C::BodyText,
            ]
        );
        // An indented continuation line is body text, not a marker.
        assert_eq!(
            kinds("- a\n  cont"),
            vec![C::ListMarker, C::BodyText, C::BodyText, C::BodyText]
        );
        // `*x*` at line start is italic, not a list.
        assert_eq!(
            kinds("*x* y"),
            vec![
                C::ItalicDelimiter,
                C::ItalicContent,
                C::ItalicDelimiter,
                C::BodyText
            ]
        );
    }

    #[test]
    fn block_quote_marker_and_text() {
        assert_eq!(kinds("> quoted"), vec![C::QuoteMarker, C::QuoteText]);
        assert_eq!(kinds(">"), vec![C::QuoteMarker]);
        // `>x` (no space) is not a quote.
        assert_eq!(kinds(">x"), vec![C::BodyText]);
    }

    #[test]
    fn a_quote_is_a_quote_at_any_indent() {
        // #2839: the quote branch read `> ` at column 0 only, so a quote
        // nested under a list item drew no marker and highlighted as prose.
        // `detect_list_marker` already reads its own indent (036 · finding
        // 19, #2838); this is the same argument for `>`, and the indent is
        // left to `fill_gaps` as body text exactly as the list branch does.
        assert_eq!(
            kinds("  > quoted"),
            vec![C::BodyText, C::QuoteMarker, C::QuoteText]
        );
        // A bare indented `>` is still a quote, as a bare `>` is at column 0.
        assert_eq!(kinds("   >"), vec![C::BodyText, C::QuoteMarker]);
        // Indentation does not make `>x` a quote — the space is still required.
        assert_eq!(kinds("  >x"), vec![C::BodyText]);
        // The inline grammars still descend (#2224), indented or not.
        assert_eq!(
            kinds("  > see [[home]]"),
            vec![
                C::BodyText,
                C::QuoteMarker,
                C::QuoteText,
                C::WikilinkBracket,
                C::WikilinkTarget,
                C::WikilinkBracket,
            ]
        );
    }

    #[test]
    fn inline_grammars_descend_into_block_quotes() {
        // #2224: a wikilink inside a quote is classified (was flat QuoteText).
        assert_eq!(
            kinds("> see [[home]]"),
            vec![
                C::QuoteMarker,
                C::QuoteText,
                C::WikilinkBracket,
                C::WikilinkTarget,
                C::WikilinkBracket,
            ]
        );
        // …and so is any other inline grammar (`> **b**` had the same gap).
        assert_eq!(
            kinds("> a **b**"),
            vec![
                C::QuoteMarker,
                C::QuoteText,
                C::BoldDelimiter,
                C::BoldContent,
                C::BoldDelimiter,
            ]
        );
    }

    #[test]
    fn inline_grammars_descend_into_table_cells() {
        // #2224: a wikilink inside a table cell is classified (was flat TableCell).
        assert_eq!(
            kinds("| a | [[home]] |"),
            vec![
                C::TablePipe,
                C::TableCell,
                C::TablePipe,
                C::TableCell,
                C::WikilinkBracket,
                C::WikilinkTarget,
                C::WikilinkBracket,
                C::TableCell,
                C::TablePipe,
            ]
        );
    }

    #[test]
    fn wikilink_pipe_in_a_cell_is_not_a_cell_boundary() {
        // The row is still a table (two UNMASKED pipes), and the wikilink's own
        // `|` classifies as a WikilinkBracket, not a TablePipe (#2224).
        assert_eq!(
            kinds("| [[a|A]] |"),
            vec![
                C::TablePipe,
                C::TableCell,
                C::WikilinkBracket,
                C::WikilinkTarget,
                C::WikilinkBracket,
                C::WikilinkText,
                C::WikilinkBracket,
                C::TableCell,
                C::TablePipe,
            ]
        );
    }

    #[test]
    fn horizontal_rule_variants() {
        assert_eq!(kinds("---"), vec![C::HorizontalRule]);
        assert_eq!(kinds("* * *"), vec![C::HorizontalRule]);
        assert_eq!(kinds("____"), vec![C::HorizontalRule]);
        assert_eq!(kinds("--"), vec![C::BodyText]); // too short
        assert_eq!(kinds("-*-"), vec![C::BodyText]); // mixed chars
    }

    #[test]
    fn table_header_separator_and_body_rows() {
        let src = "| H1 | H2 |\n| -- | -- |\n| C1 | C2 |";
        let spans = highlight_spans(src, &HighlightOpts::default());
        assert_covering(&spans, src);
        assert!(spans.iter().any(|s| s.kind == C::TableSeparator));
        assert!(spans.iter().any(|s| s.kind == C::TableHeaderCell));
        assert!(spans.iter().any(|s| s.kind == C::TableCell));
        assert!(spans.iter().any(|s| s.kind == C::TablePipe));
        // Header cells come before the separator, body cells after.
        let sep_start = spans
            .iter()
            .find(|s| s.kind == C::TableSeparator)
            .unwrap()
            .range
            .start;
        assert!(spans
            .iter()
            .filter(|s| s.kind == C::TableHeaderCell)
            .all(|s| s.range.end <= sep_start));
        assert!(spans
            .iter()
            .filter(|s| s.kind == C::TableCell)
            .all(|s| s.range.start > sep_start));
    }

    #[test]
    fn table_separator_is_not_a_horizontal_rule() {
        let src = "| H | H |\n| --- | --- |\n| C | C |";
        let spans = highlight_spans(src, &HighlightOpts::default());
        assert_covering(&spans, src);
        assert!(!spans.iter().any(|s| s.kind == C::HorizontalRule));
    }

    #[test]
    fn separator_less_pipe_rows_stay_body_cells() {
        let src = "| a | b |\nplain";
        let spans = highlight_spans(src, &HighlightOpts::default());
        assert_covering(&spans, src);
        assert!(spans.iter().any(|s| s.kind == C::TableCell));
        assert!(!spans.iter().any(|s| s.kind == C::TableHeaderCell));
    }

    #[test]
    fn two_tables_upgrade_headers_independently() {
        let src = "| a | b |\n| - | - |\n\n| c | d |\n| - | - |";
        let spans = highlight_spans(src, &HighlightOpts::default());
        assert_covering(&spans, src);
        assert_eq!(
            spans.iter().filter(|s| s.kind == C::TableSeparator).count(),
            2
        );
        // Both header rows upgraded (2 cell runs each: " a ", " b ").
        assert_eq!(
            spans
                .iter()
                .filter(|s| s.kind == C::TableHeaderCell)
                .count(),
            4
        );
        assert!(!spans.iter().any(|s| s.kind == C::TableCell));
    }

    #[test]
    fn whitespace_only_line_is_body_text() {
        assert_eq!(kinds("a\n   \nb"), vec![C::BodyText; 5]);
    }

    #[test]
    fn astral_chars_count_as_single_offsets() {
        let src = "# 💡 idea";
        let spans = highlight_spans(src, &HighlightOpts::default());
        assert_covering(&spans, src); // 8 chars total, not 11 bytes
        assert_eq!(spans.last().unwrap().range.end, 8);
        assert_eq!(spans.last().unwrap().range_utf16.end, 9);
    }

    #[test]
    fn mixed_document_full_coverage() {
        let src = "# Title\n\nSome **bold** and *italic* text with [a link](https://x).\n\n```rust\nlet x = 1;\n```\n\n> quote\n\n- item `code`\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n---\n";
        let spans = highlight_spans(src, &HighlightOpts::default());
        assert_covering(&spans, src);
        for kind in [
            C::HeadingMarker,
            C::HeadingText,
            C::BoldDelimiter,
            C::BoldContent,
            C::ItalicDelimiter,
            C::ItalicContent,
            C::LinkBracket,
            C::LinkText,
            C::LinkUrl,
            C::CodeFence,
            C::CodeContent,
            C::QuoteMarker,
            C::QuoteText,
            C::ListMarker,
            C::InlineCodeDelimiter,
            C::TablePipe,
            C::TableSeparator,
            C::TableHeaderCell,
            C::TableCell,
            C::HorizontalRule,
            C::BodyText,
        ] {
            assert!(
                spans.iter().any(|s| s.kind == kind),
                "expected a {kind:?} span in the mixed document"
            );
        }
    }
}
