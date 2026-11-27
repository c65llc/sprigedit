//! Block segmentation: split a document into [`Block`]s by structural kind.
//!
//! Line-based and deliberately simple — a tracer-bullet segmenter, not a full
//! CommonMark parser. Blank lines separate blocks; fenced code absorbs blank
//! lines and stays inert. Full re-segmentation on settle is fine at single-note
//! scale; an incremental path (only re-segment the touched line span) would slot
//! in here if large documents arrive.

use crate::{Block, BlockKind, FenceDelimiter, Range, SegmentOpts};

/// One source line with its half-open character range (excluding the newline).
struct Line {
    start: usize,
    end: usize,
    text: String,
}

/// Half-open character ranges (newline excluded) of every line in `source`.
/// Shared with `offset_map`. Always returns at least one line (covering the
/// empty-string and no-trailing-newline cases).
pub(crate) fn line_ranges(source: &str) -> Vec<(usize, usize)> {
    let chars: Vec<char> = source.chars().collect();
    let mut out = Vec::new();
    let mut start = 0;
    for (i, &c) in chars.iter().enumerate() {
        if c == '\n' {
            out.push((start, i));
            start = i + 1;
        }
    }
    out.push((start, chars.len()));
    out
}

/// Split `source` into lines, tracking character offsets (newline excluded from
/// each line's range).
fn lines_of(chars: &[char]) -> Vec<Line> {
    let mut ranges = Vec::new();
    let mut start = 0;
    for (index, value) in chars.iter().enumerate() {
        if *value == '\n' {
            ranges.push((start, index));
            start = index + 1;
        }
    }
    ranges.push((start, chars.len()));
    ranges
        .into_iter()
        .map(|(start, end)| Line {
            start,
            end,
            text: chars[start..end].iter().collect(),
        })
        .collect()
}

fn is_blank(line: &str) -> bool {
    line.trim().is_empty()
}

/// A fenced-code delimiter line (```` ``` ```` or `~~~`). Shared with `offset_map`.
pub(crate) fn is_fence(line: &str) -> bool {
    fence_open(line).is_some()
}

/// The delimiter a fence line opens with: its character and its run length.
/// `None` when the line is not a fence delimiter at all.
pub(crate) fn fence_open(line: &str) -> Option<(char, usize)> {
    crate::fence::opening(line).map(|open| (open.delimiter.marker(), open.delimiter_len))
}

/// Whether `line` closes a fence opened with `ch` × `min_len`: the SAME
/// character, a run at least as long, and nothing but whitespace after.
///
/// The character and the length both matter. A ```` ``` ```` block documenting
/// a `~~~` block — which markdown documentation does constantly — must not end
/// at the tilde line, and a ```` ```` ```` block quoting a ```` ``` ```` block
/// must not end at the shorter run. An info string means the line opens
/// something, so it can only be content: ```` ```js ```` inside a fence is a
/// line of code, not a close.
pub(crate) fn fence_closes(line: &str, ch: char, min_len: usize) -> bool {
    FenceDelimiter::from_marker(ch)
        .is_some_and(|delimiter| crate::fence::closes(line, delimiter, min_len))
}

/// Where a line sits relative to fenced code, per [`fence_states`].
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum FenceState {
    /// Not part of any fenced block.
    Outside,
    /// A fence delimiter line itself (opening or closing).
    Delimiter,
    /// A content line between an opening fence and its close (or EOF).
    Content,
}

/// Classify every line of `source` against fenced code, tracking the OPEN
/// fence's character and run length the same way [`segment`], `offset_map` and
/// `highlight` do — so `selection_context` / `toggle_block` agree with block
/// segmentation about what is inert fence content. One entry per
/// [`line_ranges`] line.
pub(crate) fn fence_states(source: &str) -> Vec<FenceState> {
    let chars: Vec<char> = source.chars().collect();
    let mut out = Vec::new();
    let mut open_fence: Option<(char, usize)> = None;
    for (start, end) in line_ranges(source) {
        let text: String = chars[start..end].iter().collect();
        match open_fence {
            // Inside a fence only a matching close ends it (see `fence_closes`);
            // every other line is content, delimiter-shaped or not.
            Some((ch, len)) => {
                if fence_closes(&text, ch, len) {
                    out.push(FenceState::Delimiter);
                    open_fence = None;
                } else {
                    out.push(FenceState::Content);
                }
            }
            None => match fence_open(&text) {
                Some(open) => {
                    out.push(FenceState::Delimiter);
                    open_fence = Some(open);
                }
                None => out.push(FenceState::Outside),
            },
        }
    }
    out
}

/// ATX heading: 1–6 leading `#` followed by a space or end of line. A `#tag`
/// (no following space) is intentionally *not* a heading. Shared with
/// `offset_map`.
pub(crate) fn heading_level(line: &str) -> Option<u32> {
    let hashes = line.chars().take_while(|&c| c == '#').count();
    if (1..=6).contains(&hashes) {
        let rest: String = line.chars().skip(hashes).collect();
        if rest.is_empty() || rest.starts_with(' ') {
            return Some(hashes as u32);
        }
    }
    None
}

/// A GFM table delimiter row, e.g. `| --- | :-: |` — only `|`, `-`, `:`, space,
/// and at least one `-`.
pub(crate) fn is_delimiter_row(line: &str) -> bool {
    let t = line.trim();
    !t.is_empty() && t.contains('-') && t.chars().all(|c| matches!(c, '|' | '-' | ':' | ' '))
}

/// A bullet (`-`/`*`/`+`) or ordered (`1.`/`1)`) list item, at any indent.
pub(crate) fn is_list_item(line: &str) -> bool {
    let t = line.trim_start();
    if let Some(rest) = t
        .strip_prefix("- ")
        .or_else(|| t.strip_prefix("* "))
        .or_else(|| t.strip_prefix("+ "))
    {
        let _ = rest;
        return true;
    }
    // ordered: digits then '.' or ')' then a space
    let digits = t.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits > 0 {
        let after: Vec<char> = t.chars().skip(digits).collect();
        if matches!(after.first(), Some('.') | Some(')')) && after.get(1) == Some(&' ') {
            return true;
        }
    }
    false
}

/// Rebuild what a surface puts in storage: every block's projection, with the
/// blank runs between them copied through verbatim. The Swift
/// `BlockProjectionTable` and the web's `toCmBlocks` both do exactly this, and
/// it is the thing design 018 · S2 · 4 is actually about — so the tests below
/// assert on it rather than on block ranges, which are a means.
#[cfg(test)]
fn storage_of(source: &str, frontmatter_label: bool) -> String {
    let chars: Vec<char> = source.chars().collect();
    let blocks = segment(source, &SegmentOpts { tab_width: 4 });
    let mut out = String::new();
    let mut pos = 0usize;
    for (i, b) in blocks.iter().enumerate() {
        let start = b.source_range.start as usize;
        out.extend(chars[pos..start].iter());
        let block_source: String = chars[start..b.source_range.end as usize].iter().collect();
        let p = crate::rich_projection::rich_projection(
            &block_source,
            &crate::RichOpts {
                doc_start: i == 0,
                frontmatter_label,
                ..crate::RichOpts::default()
            },
        );
        out.push_str(&p.text);
        pos = b.source_range.end as usize;
    }
    out.extend(chars[pos..].iter());
    out
}

fn is_indented(line: &str) -> bool {
    line.starts_with(' ') || line.starts_with('\t')
}

fn utf16_prefix(chars: &[char]) -> Vec<u32> {
    let mut prefix = Vec::with_capacity(chars.len() + 1);
    prefix.push(0);
    for value in chars {
        let next = prefix.last().copied().unwrap_or(0) + value.len_utf16() as u32;
        prefix.push(next);
    }
    prefix
}

fn block(range: Range, kind: BlockKind, utf16: &[u32]) -> Block {
    Block {
        source_utf16: Range {
            start: utf16[range.start as usize],
            end: utf16[range.end as usize],
        },
        source_range: range,
        kind,
    }
}

/// A blockquote line: optional leading spaces then a `>` marker. Shared with the
/// rich-projection quote treatment (a bare `>` is still a quote line).
pub(crate) fn is_quote_line(line: &str) -> bool {
    line.trim_start().starts_with('>')
}

/// Split `source` into structural blocks. See the module docs for the rules.
/// The index of the line that closes an HTML comment opening line `i` (up to
/// three spaces of indent, then `<!--`) when that is a LATER line; `None` for
/// a comment that closes on its own line, a line that opens none, or an
/// opener with no `-->` after it (recorded in `no_close_from`).
fn comment_block_end(lines: &[Line], i: usize, no_close_from: &mut Option<usize>) -> Option<usize> {
    let text = &lines[i].text;
    let indent = text.len() - text.trim_start_matches(' ').len();
    let rest = text[indent..].strip_prefix("<!--")?;
    if indent > 3 || rest.contains("-->") || no_close_from.is_some_and(|k| i >= k) {
        return None;
    }
    match (i + 1..lines.len()).find(|&j| lines[j].text.contains("-->")) {
        Some(j) => Some(j),
        None => {
            *no_close_from = Some(i);
            None
        }
    }
}

pub fn segment(source: &str, _opts: &SegmentOpts) -> Vec<Block> {
    let frontmatter = crate::frontmatter::parse(source);
    segment_with_frontmatter(source, _opts, frontmatter.as_ref())
}

/// Segment with an already-parsed frontmatter result. Whole-document analysis
/// uses this seam so grammar resolution and segmentation do not independently
/// repeat the same frontmatter scan.
pub(crate) fn segment_with_frontmatter(
    source: &str,
    _opts: &SegmentOpts,
    frontmatter: Option<&crate::Frontmatter>,
) -> Vec<Block> {
    let chars: Vec<char> = source.chars().collect();
    let lines = lines_of(&chars);
    let utf16 = utf16_prefix(&chars);
    let mut blocks = Vec::new();
    let mut i = 0;

    // Frontmatter owns its trailing blank line (design 018 · S2 · 4).
    //
    // Every other block ends at the end of its last line, and the blank run
    // after it is a GAP — text the surfaces copy through verbatim. That is the
    // right shape for prose, where the gap separates two things a reader can
    // see. Frontmatter is the one block that may render as NOTHING, and a gap
    // separating nothing from the first heading is a blank line at the top of
    // every document that has metadata.
    //
    // `frontmatter::parse` already drew the boundary here — its `block` range
    // runs through the closing fence, its newline, and one blank line, on the
    // stated grounds that "removing frontmatter should leave the document
    // starting on its title, not on the blank line the fence used to be
    // followed by" (frontmatter.rs). The segmenter simply disagreed with it,
    // which is why Remove got this right and the reading column did not.
    //
    // The block still ends exactly where the next one begins, so the gap
    // between them is empty rather than absent — nothing downstream has to
    // learn a new shape. What a surface DRAWS for the block is
    // `rich_projection`'s business, and it keeps the newlines when it keeps
    // the label (so nothing that renders `Metadata · N keys` moves by a pixel).
    if let Some(fm) = frontmatter {
        blocks.push(block(fm.block, BlockKind::Paragraph, &utf16));
        i = lines
            .iter()
            .position(|l| l.start >= fm.block.end as usize)
            .unwrap_or(lines.len());
    }

    // The first line from which no `-->` follows (so a run of unclosed
    // openers is scanned once).
    let mut no_close_from: Option<usize> = None;
    while i < lines.len() {
        let line = &lines[i];

        if is_blank(&line.text) {
            i += 1;
            continue;
        }

        // An HTML comment that opens this line and closes on a later one is
        // ONE block through its closing line, blank lines included (#3212),
        // so `rich_projection` sees it whole and conceals all of it. Without
        // this a blank line inside it would split it into paragraphs that
        // each show a stray delimiter. An unclosed opener is ordinary text.
        if let Some(j) = comment_block_end(&lines, i, &mut no_close_from) {
            blocks.push(block(
                Range::new(lines[i].start, lines[j].end),
                BlockKind::Paragraph,
                &utf16,
            ));
            i = j + 1;
            continue;
        }

        // Fenced code: consume through the closing fence (or end of document).
        // A fence whose info string names a `pp-block` (B3 #1625) segments
        // identically but is reported as its own kind, so Wiki surfaces can
        // render the typed widget; everything else about it stays inert code.
        if let Some(opening) = crate::fence::opening(&line.text) {
            let open = i;
            let mut j = i + 1;
            while j < lines.len()
                && !crate::fence::closes(&lines[j].text, opening.delimiter, opening.delimiter_len)
            {
                j += 1;
            }
            let last = j.min(lines.len() - 1);
            let kind = if crate::pp_block::is_pp_block_info(opening.info) {
                BlockKind::PpBlock
            } else {
                BlockKind::Code
            };
            blocks.push(block(
                Range::new(lines[open].start, lines[last].end),
                kind,
                &utf16,
            ));
            i = j + 1;
            continue;
        }

        // ATX heading: a single line.
        if heading_level(&line.text).is_some() {
            blocks.push(block(
                Range::new(line.start, line.end),
                BlockKind::Heading,
                &utf16,
            ));
            i += 1;
            continue;
        }

        // GFM table: a row containing `|` immediately followed by a delimiter row.
        if line.text.contains('|') && i + 1 < lines.len() && is_delimiter_row(&lines[i + 1].text) {
            let start = i;
            let mut j = i;
            while j < lines.len() && !is_blank(&lines[j].text) && lines[j].text.contains('|') {
                j += 1;
            }
            blocks.push(block(
                Range::new(lines[start].start, lines[j - 1].end),
                BlockKind::Table,
                &utf16,
            ));
            i = j;
            continue;
        }

        // List: consecutive list items and their indented continuation lines.
        if is_list_item(&line.text) {
            let start = i;
            let mut j = i + 1;
            while j < lines.len()
                && !is_blank(&lines[j].text)
                && (is_list_item(&lines[j].text) || is_indented(&lines[j].text))
            {
                j += 1;
            }
            blocks.push(block(
                Range::new(lines[start].start, lines[j - 1].end),
                BlockKind::List,
                &utf16,
            ));
            i = j;
            continue;
        }

        // Blockquote: a `>`-marked line plus its lazy continuations (a quote
        // paragraph continues on a non-`>` line, CommonMark §5.1). Stops at a
        // blank or a line that begins a new structural block — so a blockquote
        // can interrupt a paragraph and vice versa.
        if is_quote_line(&line.text) {
            let start = i;
            let mut j = i + 1;
            while j < lines.len()
                && !is_blank(&lines[j].text)
                && !is_fence(&lines[j].text)
                && heading_level(&lines[j].text).is_none()
                && !is_list_item(&lines[j].text)
            {
                j += 1;
            }
            blocks.push(block(
                Range::new(lines[start].start, lines[j - 1].end),
                BlockKind::Quote,
                &utf16,
            ));
            i = j;
            continue;
        }

        // Paragraph: consecutive plain lines until a blank or a structural line.
        //
        // Setext (036 · R19 · 1, CommonMark §4.3): a pure `=`/`-` run under a
        // text line ENDS the run as a heading — the underline is absorbed,
        // the kind changes, and whatever follows is the next block. A rule
        // with only a blank above it never gets here, and a rule under a
        // rule is two rules (`setext_text_line`).
        let start = i;
        let ends_setext = |j: usize| {
            j - start >= 2
                && crate::heading_style::setext_underline_level(&lines[j - 1].text).is_some()
                && crate::heading_style::setext_text_line(&lines[j - 2].text)
        };
        let mut j = i + 1;
        while j < lines.len()
            && !is_blank(&lines[j].text)
            && !is_fence(&lines[j].text)
            && heading_level(&lines[j].text).is_none()
            && !is_list_item(&lines[j].text)
            && !is_quote_line(&lines[j].text)
            && !ends_setext(j)
            // A multi-line comment interrupts a paragraph, so it stays whole
            // (#3212); CommonMark's HTML block 2 may interrupt one too.
            && comment_block_end(&lines, j, &mut no_close_from).is_none()
        {
            j += 1;
        }
        let kind = if ends_setext(j) {
            BlockKind::Heading
        } else {
            BlockKind::Paragraph
        };
        blocks.push(block(
            Range::new(lines[start].start, lines[j - 1].end),
            kind,
            &utf16,
        ));
        i = j;
    }

    blocks
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(s: &str) -> Vec<Block> {
        segment(s, &SegmentOpts::default())
    }

    /// #3212 (Codex review 2): a comment spanning blank lines is one block,
    /// and the projection of it shows nothing.
    #[test]
    fn a_comment_across_blank_lines_is_one_block() {
        let src = "Before.\n\n<!-- hidden\n\nSECRET\n\n# not a heading\n-->\n\nAfter.";
        let b = seg(src);
        assert_eq!(b.len(), 3, "{b:?}");
        let chars: Vec<char> = src.chars().collect();
        let mid: String = chars[b[1].source_range.start as usize..b[1].source_range.end as usize]
            .iter()
            .collect();
        assert_eq!(mid, "<!-- hidden\n\nSECRET\n\n# not a heading\n-->");
        let p = crate::rich_projection(&mid, &crate::RichOpts::default());
        assert_eq!(p.text, "");
        // An opener right under prose still starts its own whole block.
        let after = seg("Before\n<!-- hidden\n\nSECRET\n-->");
        assert_eq!(after.len(), 2, "{after:?}");
        assert_eq!(after[1].source_range.start, 7);
        // Text after the closer on its line stays visible (Codex review 3).
        let tail =
            crate::rich_projection("<!-- hidden\n\n--> Visible", &crate::RichOpts::default());
        assert_eq!(tail.text, " Visible");
        // Unclosed: ordinary paragraphs, and many of them stay linear.
        assert_eq!(seg("<!-- open\n\ntext").len(), 2);
        let many = "<!-- x\n\n".repeat(20_000);
        assert_eq!(seg(&many).len(), 20_000);
    }

    #[test]
    fn empty_source_is_one_empty_paragraph_free() {
        // a single blank line yields no blocks
        assert!(seg("").is_empty());
        assert!(seg("   ").is_empty());
    }

    #[test]
    fn a_setext_underline_makes_a_two_line_heading_block() {
        // 036 · R19 · 1: `Title\n===` is an H1 and `Sub\n---` an H2 to
        // CommonMark §4.3, and the segmenter used to call both a paragraph.
        let b = seg("Title\n===\n\nProse");
        assert_eq!(b[0].kind, BlockKind::Heading, "{b:?}");
        assert_eq!(
            b[0].source_range.end - b[0].source_range.start,
            "Title\n===".len() as u32
        );
        assert_eq!(b[1].kind, BlockKind::Paragraph);
        let h2 = seg("Sub\n---");
        assert_eq!(h2[0].kind, BlockKind::Heading);
        // The underline ENDS the heading: what follows is its own block.
        let after = seg("Title\n===\nMore");
        assert_eq!(after.len(), 2, "{after:?}");
        assert_eq!(after[0].kind, BlockKind::Heading);
        assert_eq!(after[1].kind, BlockKind::Paragraph);
        // A rule after a BLANK line is still a rule — there is no `Rule` kind,
        // a rule segments as the paragraph the highlighter draws as a rule —
        // and a rule under a rule is rules, not a heading made of one.
        assert_eq!(seg("Para\n\n---")[1].kind, BlockKind::Paragraph);
        let rules = seg("---\n---");
        assert!(
            rules.iter().all(|b| b.kind == BlockKind::Paragraph),
            "{rules:?}"
        );
    }

    #[test]
    fn heading_then_paragraph_split_on_blank() {
        let b = seg("# Title\n\nbody text");
        assert_eq!(b.len(), 2);
        assert_eq!(b[0].kind, BlockKind::Heading);
        assert_eq!(b[1].kind, BlockKind::Paragraph);
    }

    #[test]
    fn fence_absorbs_blank_lines_and_hashes() {
        let b = seg("```\n# not a heading\n\nstill code\n```");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kind, BlockKind::Code);
    }

    #[test]
    fn unterminated_fence_runs_to_end() {
        let b = seg("```rust\nlet x = 1;");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kind, BlockKind::Code);
    }

    #[test]
    fn blocks_include_precomputed_utf16_ranges() {
        let blocks = seg("💡\n\n# Title");
        assert_eq!(blocks[0].source_range, Range::new(0, 1));
        assert_eq!(blocks[0].source_utf16, Range::new(0, 2));
        assert_eq!(blocks[1].source_range.start, 3);
        assert_eq!(blocks[1].source_utf16.start, 4);
    }

    #[test]
    fn nested_list_is_one_block() {
        let b = seg("- a\n  - nested\n- b");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kind, BlockKind::List);
    }

    #[test]
    fn ordered_list_detected() {
        let b = seg("1. first\n2. second");
        assert_eq!(b[0].kind, BlockKind::List);
    }

    #[test]
    fn gfm_table_is_one_block() {
        let b = seg("| a | b |\n| --- | --- |\n| 1 | 2 |");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kind, BlockKind::Table);
    }

    #[test]
    fn pipes_without_delimiter_row_are_a_paragraph() {
        let b = seg("a | b\nc | d");
        assert_eq!(b[0].kind, BlockKind::Paragraph);
    }

    #[test]
    fn hash_without_space_is_not_a_heading() {
        let b = seg("#tag in a line");
        assert_eq!(b[0].kind, BlockKind::Paragraph);
    }

    #[test]
    fn pp_block_fence_is_its_own_kind() {
        // Identity by info string (B3 #1625): the pp-block fence segments
        // exactly like code (fence absorption) but reports its own kind…
        let b = seg("```pp-block type=callout variant=warning\nHeads up.\n```");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kind, BlockKind::PpBlock);
        // …even when the payload is malformed (render-time degrade decides),
        // and even unterminated (absorbs to EOF like any fence).
        assert_eq!(
            seg("```pp-block\nstill one block")[0].kind,
            BlockKind::PpBlock
        );
        // A plain fence stays Code; `pp-block` must be the exact first token.
        assert_eq!(seg("```rust\nlet x = 1;\n```")[0].kind, BlockKind::Code);
        assert_eq!(seg("```pp-blocked\nx\n```")[0].kind, BlockKind::Code);
    }

    #[test]
    fn blockquote_is_its_own_kind() {
        let b = seg("> quoted");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kind, BlockKind::Quote);
    }

    #[test]
    fn blockquote_absorbs_lazy_continuation() {
        // A non-`>` line right after a quote line continues the quote (no blank
        // separator) — the #1015 case that used to render a literal `>`.
        let b = seg("> quoted\nlazy line");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kind, BlockKind::Quote);
    }

    #[test]
    fn blockquote_interrupts_and_follows_a_paragraph() {
        // Adjacent prose + quote with no blank line splits into two blocks
        // instead of one paragraph showing a visible `>`.
        let b = seg("prose\n> quoted");
        assert_eq!(b.len(), 2);
        assert_eq!(b[0].kind, BlockKind::Paragraph);
        assert_eq!(b[1].kind, BlockKind::Quote);
    }

    // A fence ends where its OWN delimiter ends it: same character, run at
    // least as long, nothing but whitespace after. Markdown documentation
    // quotes other fences constantly, and every one of these used to split
    // one block into two.

    #[test]
    fn a_backtick_fence_does_not_end_at_a_tilde_line() {
        let src = "```md\n~~~\ninner\n~~~\n```";
        let b = seg(src);
        assert_eq!(b.len(), 1, "the tilde lines are content, not a close");
        assert_eq!(b[0].kind, BlockKind::Code);
        assert_eq!(b[0].source_range.end as usize, src.chars().count());
    }

    #[test]
    fn a_tilde_fence_does_not_end_at_a_backtick_line() {
        let b = seg("~~~md\n```\ninner\n```\n~~~");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kind, BlockKind::Code);
    }

    #[test]
    fn a_longer_fence_does_not_end_at_a_shorter_run() {
        // ````md quoting a ``` block — the three-backtick lines are content.
        let b = seg("````md\n```\ninner\n```\n````");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kind, BlockKind::Code);
    }

    #[test]
    fn a_close_may_be_longer_than_its_open() {
        // CommonMark: the close must be AT LEAST as long, not exactly.
        let b = seg("```\ncode\n`````");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kind, BlockKind::Code);
    }

    #[test]
    fn an_info_carrying_line_cannot_close_a_fence() {
        // ```js inside a fence opens nothing and closes nothing: it is code.
        let b = seg("```js\na\n```js\nb\n```");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kind, BlockKind::Code);
    }

    #[test]
    fn fence_states_agree_with_segmentation_about_inner_fences() {
        // `selection_context` / `toggle_block` must see the inner ~~~ lines as
        // inert content, exactly as `segment` does.
        let states = fence_states("```md\n~~~\ninner\n~~~\n```");
        assert_eq!(
            states,
            vec![
                FenceState::Delimiter,
                FenceState::Content,
                FenceState::Content,
                FenceState::Content,
                FenceState::Delimiter,
            ]
        );
    }

    #[test]
    fn an_unclosed_fence_still_runs_to_the_end_of_the_document() {
        let b = seg("```js\nlet x = 1;\nmore");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kind, BlockKind::Code);
    }

    // MARK: Frontmatter owns its trailing blank line (design 018 · S2 · 4)

    #[test]
    fn frontmatter_block_runs_through_its_trailing_blank_line() {
        // It used to end at the closing fence, leaving `\n\n` as a GAP. The
        // gap is copied through verbatim, so a block that renders as nothing
        // left the gap behind — a blank line at the top of every document with
        // metadata.
        let b = seg("---\ntitle: A\n---\n\n# Title\n\nBody.\n");
        assert_eq!(b[0].source_range, Range::new(0, 18));
        // It ends exactly where the heading begins: the gap between them is
        // empty rather than absent, so nothing downstream learns a new shape.
        assert_eq!(b[1].source_range.start, 18);
        assert_eq!(b[1].kind, BlockKind::Heading);
    }

    #[test]
    fn segment_agrees_with_the_frontmatter_parser_about_where_the_block_ends() {
        // The two disagreed, which is why Remove got this right (it deletes the
        // blank line) and the reading column did not.
        let src = "---\ntitle: A\ndate: B\n---\n\n# Title\n";
        let fm = crate::frontmatter::parse(src).unwrap();
        assert_eq!(seg(src)[0].source_range, fm.block);
    }

    #[test]
    fn a_document_that_only_has_frontmatter_still_segments() {
        let b = seg("---\ntitle: A\n---\n");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].source_range.start, 0);
    }

    #[test]
    fn a_leading_rule_is_not_frontmatter() {
        // `---` with no closing fence is a thematic break the author wrote, and
        // the parser says so by returning None. Nothing here may claim it.
        let b = seg("---\n\n# Title\n");
        assert_eq!(b[0].source_range, Range::new(0, 3));
    }

    #[test]
    fn storage_is_unchanged_wherever_the_label_survives() {
        // The ONE thing that must not move: a surface that still renders
        // `Metadata · N keys` — the web, iOS, anything with no metadata pane —
        // gets byte-identical storage to before the block owned its newlines.
        let src = "---\ntitle: A\ndate: B\n---\n\n# Title\n\nBody.\n";
        // The heading's `# ` is concealed because this is the rich
        // presentation — that is 013's business, not this ruling's. What
        // matters here is the leading region: label, one blank line, title.
        assert_eq!(
            storage_of(src, true),
            "Metadata · 2 keys\n\nTitle\n\nBody.\n"
        );
    }

    #[test]
    fn storage_starts_on_the_title_where_the_label_is_off() {
        // Design 018 · S2 · 4, end to end: no label, no blank line, no trace.
        let src = "---\ntitle: A\ndate: B\n---\n\n# Title\n\nBody.\n";
        assert_eq!(storage_of(src, false), "Title\n\nBody.\n");
    }

    #[test]
    fn a_document_without_frontmatter_is_untouched_either_way() {
        let src = "# Title\n\nBody.\n";
        assert_eq!(storage_of(src, true), "Title\n\nBody.\n");
        // The flag is about frontmatter and nothing else: with no block to
        // claim, the two agree exactly.
        assert_eq!(storage_of(src, false), storage_of(src, true));
    }
}
