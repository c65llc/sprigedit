//! Block-level toggles — the exact mutation + new selection for the toolbar's
//! heading / list / quote / fence commands (#467, ADR 0016 decision 2). Ports
//! the Trellis `formatting.rs` block semantics (`apply_heading`,
//! `apply_list_format`, `apply_block_quote`, `apply_code_block`) onto the
//! crate's value-typed facade.
//!
//! Deliberate divergences from Trellis (documented in the crate README):
//! - **Exact selection mapping.** Trellis returns whole-line selections (a
//!   collapsed caret for headings); here the returned selection covers the
//!   same logical content, shifted through each line's marker delta — the
//!   `toggle_inline` exactness, golden-vector pinned.
//! - **Blank lines are skipped by list toggles** (Trellis operates per block
//!   and never sees one; a document-level toggle must not produce `- `).
//! - **Fence safety.** Heading / list / quote commands no-op when the
//!   selection touches fenced code (Trellis's per-block editor cannot reach
//!   this state); the code-fence toggle also unwraps when the selection is
//!   exactly a fenced block's *content*, not only when the fence lines are
//!   included.
//! - **`1)` ordered markers and `*`/`+` bullets** are recognized/stripped
//!   (agreeing with `blocks.rs` list detection; Trellis only knew `1.`/`-`).

use crate::blocks::{fence_states, heading_level, line_ranges, FenceState};
use crate::heading_style::{setext_pair, setext_underline};
use crate::selection::line_at;
use crate::{BlockToggle, EditResult, HeadingStyle, Range};

/// See [`crate::toggle_block`] and [`crate::toggle_block_with`].
pub(crate) fn toggle_block(
    source: &str,
    range: Range,
    kind: BlockToggle,
    style: HeadingStyle,
) -> EditResult {
    let chars: Vec<char> = source.chars().collect();
    let n = chars.len();
    let start = (range.start as usize).min(n);
    let end = (range.end as usize).clamp(start, n);

    let lines = line_ranges(source);
    let fences = fence_states(source);
    let li = line_at(&lines, start);
    let mut lj = line_at(&lines, end);
    // `range` is half-open: a non-empty selection ending exactly at the start
    // of a line (the common select-whole-lines shape, e.g. "line1\n") does NOT
    // include that line — the editor convention CM6/VS Code share.
    if lj > li && end > start && end == lines[lj].0 {
        lj -= 1;
    }

    let no_op = || EditResult {
        new_source: source.to_string(),
        selection: Range::new(start, end),
    };

    match kind {
        BlockToggle::Heading1
        | BlockToggle::Heading2
        | BlockToggle::Heading3
        | BlockToggle::Heading4
        | BlockToggle::Heading5
        | BlockToggle::Heading6
        | BlockToggle::HeadingNext => {
            // Fence content is inert; fence delimiter lines must not become
            // headings either.
            if fences[li] != FenceState::Outside {
                return no_op();
            }
            // A caret on a setext underline acts on the heading it
            // underlines (036 · R19): the pair of lines is the heading.
            let hi = if li > 0 && setext_pair(&chars, &lines, li - 1).is_some() {
                li - 1
            } else {
                li
            };
            let level = match kind {
                BlockToggle::HeadingNext => next_heading_level(&chars, &lines, &fences, hi),
                _ => heading_target(kind),
            };
            toggle_heading(&chars, &lines, hi, level, start, end, style)
        }
        BlockToggle::BulletList | BlockToggle::OrderedList | BlockToggle::TaskList => {
            if fences[li..=lj].iter().any(|s| *s != FenceState::Outside) {
                return no_op();
            }
            toggle_list(&chars, &lines, li, lj, kind, start, end).unwrap_or_else(no_op)
        }
        BlockToggle::Quote => {
            if fences[li..=lj].iter().any(|s| *s != FenceState::Outside) {
                return no_op();
            }
            toggle_quote(&chars, &lines, li, lj, start, end)
        }
        BlockToggle::CodeFence => {
            toggle_fence(&chars, &lines, &fences, li, lj, start, end).unwrap_or_else(no_op)
        }
    }
}

/// The heading level (1–6) a heading toggle requests.
fn heading_target(kind: BlockToggle) -> usize {
    match kind {
        BlockToggle::Heading1 => 1,
        BlockToggle::Heading2 => 2,
        BlockToggle::Heading3 => 3,
        BlockToggle::Heading4 => 4,
        BlockToggle::Heading5 => 5,
        BlockToggle::Heading6 => 6,
        _ => unreachable!("heading_target is only called for fixed heading kinds"),
    }
}

/// The level [`BlockToggle::HeadingNext`] resolves to on line `li`: one below
/// the nearest heading ABOVE it, floored at 6, or `1` when there is none.
///
/// Scans upward from the line before `li` — never `li` itself, so a line that
/// is already a heading does not push its own successor down a level and the
/// command stays stable under repetition. A `# ` inside fenced code is text,
/// not structure, so fenced lines are skipped rather than counted.
fn next_heading_level(
    chars: &[char],
    lines: &[(usize, usize)],
    fences: &[FenceState],
    li: usize,
) -> usize {
    for i in (0..li).rev() {
        if fences[i] != FenceState::Outside {
            continue;
        }
        // A setext heading's level is on its underline, its text the line
        // above (036 · R19) — either spelling counts.
        if i > 0 && fences[i - 1] == FenceState::Outside {
            if let Some(level) = setext_pair(chars, lines, i - 1) {
                return (level as usize + 1).min(6);
            }
        }
        let text: String = chars[lines[i].0..lines[i].1].iter().collect();
        if let Some(level) = heading_level(&text) {
            return (level as usize + 1).min(6);
        }
    }
    1
}

/// One transformed line: its new text plus how many characters the rewrite
/// removed from / added to the line's front. `apply_rows` maps the selection
/// through these deltas.
struct Row {
    text: String,
    removed: usize,
    added: usize,
}

impl Row {
    fn unchanged(text: String) -> Self {
        Self {
            text,
            removed: 0,
            added: 0,
        }
    }
}

/// Rebuild the source with lines `li..li + rows.len()` replaced by `rows`, one
/// row per line — see [`apply_rows_over`].
fn apply_rows(
    chars: &[char],
    lines: &[(usize, usize)],
    li: usize,
    rows: &[Row],
    start: usize,
    end: usize,
) -> EditResult {
    apply_rows_over(chars, lines, li, rows.len(), rows, start, end)
}

/// Rebuild the source with the `old_count` lines from `li` replaced by `rows`,
/// and map the selection through each line's front-marker delta: an offset
/// inside a line's old content lands on the same content character; an offset
/// inside a removed marker clamps to just after the new marker; offsets past
/// the region shift by the total delta.
///
/// The counts may differ (036 · R19): a setext heading is two lines that a
/// toggle may replace with one, or one line it replaces with two. Old line
/// `k` maps into row `k`; an old line with no row (a removed underline) maps
/// to the end of the last row, and a row with no old line (an added
/// underline) is never a caret's destination.
fn apply_rows_over(
    chars: &[char],
    lines: &[(usize, usize)],
    li: usize,
    old_count: usize,
    rows: &[Row],
    start: usize,
    end: usize,
) -> EditResult {
    let region_start = lines[li].0;
    let region_end = lines[li + old_count - 1].1;

    let before: String = chars[..region_start].iter().collect();
    let after: String = chars[region_end..].iter().collect();
    let new_block: String = rows
        .iter()
        .map(|r| r.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let new_source = format!("{before}{new_block}{after}");

    // (new_ls, new_len) per row.
    let mut row_pos = Vec::with_capacity(rows.len());
    let mut new_ls = region_start;
    for row in rows {
        let new_len = row.text.chars().count();
        row_pos.push((new_ls, new_len));
        new_ls += new_len + 1;
    }
    let total_delta = new_block.chars().count() as isize - (region_end - region_start) as isize;

    let map = |off: usize| -> usize {
        if off < region_start {
            return off;
        }
        if off > region_end {
            return (off as isize + total_delta) as usize;
        }
        let k = (0..old_count)
            .find(|&k| {
                let (ols, ole) = lines[li + k];
                off >= ols && off <= ole
            })
            .expect("every offset in the region sits on a line");
        let (ols, _) = lines[li + k];
        match rows.get(k) {
            Some(row) => {
                let (row_ls, new_len) = row_pos[k];
                (row_ls + row.added + (off - ols).saturating_sub(row.removed)).min(row_ls + new_len)
            }
            None => {
                let (row_ls, new_len) = row_pos[rows.len() - 1];
                row_ls + new_len
            }
        }
    };

    EditResult {
        new_source,
        selection: Range::new(map(start), map(end)),
    }
}

/// Trellis `apply_heading`, on the selection's start line only: same-level
/// toggles off, otherwise the heading is replaced/inserted in `style`, and
/// the selection maps through the prefix delta.
///
/// Reads the line's heading in EITHER spelling (036 · R19): an ATX prefix, or
/// a setext text line whose next line is the underline — in which case the
/// heading is two lines and both are replaced. Writes setext only for H1 and
/// H2 (setext has two levels) and only over non-blank text (an underline
/// needs a paragraph); everything else is ATX.
fn toggle_heading(
    chars: &[char],
    lines: &[(usize, usize)],
    li: usize,
    level: usize,
    start: usize,
    end: usize,
    style: HeadingStyle,
) -> EditResult {
    let (ls, le) = lines[li];
    let line: String = chars[ls..le].iter().collect();
    let atx_old = heading_level(&line).unwrap_or(0) as usize;
    let setext_old = if atx_old == 0 {
        setext_pair(chars, lines, li).map(|l| l as usize)
    } else {
        None
    };
    let old = if atx_old > 0 {
        atx_old
    } else {
        setext_old.unwrap_or(0)
    };
    let target = if old == level { 0 } else { level };

    // Old prefix: the hashes plus the following space (bare `##` has none).
    let old_prefix = if atx_old > 0 {
        if le - ls > atx_old {
            atx_old + 1
        } else {
            atx_old
        }
    } else {
        0
    };
    let content: String = line.chars().skip(old_prefix).collect();
    // A setext heading is two lines; both are replaced.
    let old_count = if setext_old.is_some() { 2 } else { 1 };

    let rows = if target == 0 {
        vec![Row {
            text: content,
            removed: old_prefix,
            added: 0,
        }]
    } else if style == HeadingStyle::Setext && target <= 2 && !content.trim().is_empty() {
        let underline = setext_underline(&content, target);
        vec![
            Row {
                text: content,
                removed: old_prefix,
                added: 0,
            },
            Row::unchanged(underline),
        ]
    } else {
        vec![Row {
            text: format!("{} {content}", "#".repeat(target)),
            removed: old_prefix,
            added: target + 1,
        }]
    };
    apply_rows_over(chars, lines, li, old_count, &rows, start, end)
}

/// Trellis `apply_list_format`: if every (non-blank) selected line already
/// has the requested kind's marker, remove the markers; otherwise strip any
/// list marker and add the requested one, renumbering ordered lists `1..n`.
/// Blank lines inside a mixed selection are skipped.
///
/// A selection that is ALL blank — the caret on an empty line, which is where
/// a reader reaching for the list button most often is — **starts the list
/// there**: the caret's line takes the marker (replacing any whitespace it
/// held) and the caret lands after it, the answer [`toggle_heading`] has
/// always given an empty line. Trellis made this a no-op, and the button
/// that did nothing until you typed something first read as a broken button.
///
/// Returns `None` (→ no-op) only when there is no line to act on, which
/// `line_ranges` never produces.
fn toggle_list(
    chars: &[char],
    lines: &[(usize, usize)],
    li: usize,
    lj: usize,
    kind: BlockToggle,
    start: usize,
    end: usize,
) -> Option<EditResult> {
    let texts: Vec<String> = (li..=lj)
        .map(|k| chars[lines[k].0..lines[k].1].iter().collect())
        .collect();
    let blank = |t: &str| t.trim().is_empty();
    if texts.iter().all(|t| blank(t)) {
        let first = texts.into_iter().next()?;
        let marker = list_marker(kind, 1);
        let rows = [Row {
            text: marker.clone(),
            removed: first.chars().count(),
            added: marker.chars().count(),
        }];
        return Some(apply_rows(chars, lines, li, &rows, start, end));
    }
    let all_have = texts
        .iter()
        .filter(|t| !blank(t))
        .all(|t| has_list_marker(t, kind));

    let mut counter = 0usize;
    let rows: Vec<Row> = texts
        .into_iter()
        .map(|t| {
            if blank(&t) {
                return Row::unchanged(t);
            }
            let (stripped, removed) = strip_list_marker(&t);
            if all_have {
                return Row {
                    text: stripped,
                    removed,
                    added: 0,
                };
            }
            counter += 1;
            let marker = list_marker(kind, counter);
            let added = marker.chars().count();
            Row {
                text: format!("{marker}{stripped}"),
                removed,
                added,
            }
        })
        .collect();

    Some(apply_rows(chars, lines, li, &rows, start, end))
}

/// The marker a list toggle writes at the front of item number `ordinal`
/// (1-based; only the ordered kind reads it).
fn list_marker(kind: BlockToggle, ordinal: usize) -> String {
    match kind {
        BlockToggle::BulletList => "- ".to_string(),
        BlockToggle::TaskList => "- [ ] ".to_string(),
        _ => format!("{ordinal}. "),
    }
}

/// Trellis `apply_block_quote`: all lines quoted → remove `> ` everywhere,
/// otherwise add `> ` to the lines that lack it (blank lines included — the
/// Trellis behavior).
fn toggle_quote(
    chars: &[char],
    lines: &[(usize, usize)],
    li: usize,
    lj: usize,
    start: usize,
    end: usize,
) -> EditResult {
    let texts: Vec<String> = (li..=lj)
        .map(|k| chars[lines[k].0..lines[k].1].iter().collect())
        .collect();
    let all_quoted = texts.iter().all(|t| t.starts_with("> "));
    let rows: Vec<Row> = texts
        .into_iter()
        .map(|t| {
            if all_quoted {
                Row {
                    text: t.chars().skip(2).collect(),
                    removed: 2,
                    added: 0,
                }
            } else if t.starts_with("> ") {
                Row::unchanged(t)
            } else {
                Row {
                    text: format!("> {t}"),
                    removed: 0,
                    added: 2,
                }
            }
        })
        .collect();
    apply_rows(chars, lines, li, &rows, start, end)
}

/// Trellis `apply_code_block`: a selection that covers a complete fenced
/// block (fence lines included) unwraps it; a selection that is exactly a
/// fenced block's content unwraps too (spec addition — wrapping there would
/// nest fences); any other selection touching fenced code is a no-op
/// (`None`); everything else wraps the selected lines in ``` fences.
fn toggle_fence(
    chars: &[char],
    lines: &[(usize, usize)],
    fences: &[FenceState],
    li: usize,
    lj: usize,
    start: usize,
    end: usize,
) -> Option<EditResult> {
    // Fence-inclusive unwrap: first + last selected lines are this block's
    // delimiters, everything between is its content.
    if lj > li
        && fences[li] == FenceState::Delimiter
        && fences[lj] == FenceState::Delimiter
        && fences[li + 1..lj].iter().all(|s| *s == FenceState::Content)
    {
        return Some(unwrap_fence(chars, lines, li, lj, start, end));
    }
    // Content-exact unwrap: the selected lines are precisely the content of
    // one fenced block.
    if fences[li..=lj].iter().all(|s| *s == FenceState::Content)
        && li > 0
        && fences[li - 1] == FenceState::Delimiter
        && lj + 1 < lines.len()
        && fences[lj + 1] == FenceState::Delimiter
    {
        return Some(unwrap_fence(chars, lines, li - 1, lj + 1, start, end));
    }
    // Any other overlap with fenced code: no-op (never nest fences).
    if fences[li..=lj].iter().any(|s| *s != FenceState::Outside) {
        return None;
    }

    // Wrap the selected lines.
    let region_start = lines[li].0;
    let region_end = lines[lj].1;
    let before: String = chars[..region_start].iter().collect();
    let region: String = chars[region_start..region_end].iter().collect();
    let after: String = chars[region_end..].iter().collect();
    Some(EditResult {
        new_source: format!("{before}```\n{region}\n```{after}"),
        // start/end sit inside the region, which shifts by the opening fence.
        selection: Range::new(start + 4, end + 4),
    })
}

/// Remove the fence-delimiter lines `fa` and `fb` (and their line breaks),
/// keeping the content between them. Offsets on the removed lines clamp to
/// the content's edges; content offsets shift up by the opening cut.
fn unwrap_fence(
    chars: &[char],
    lines: &[(usize, usize)],
    fa: usize,
    fb: usize,
    start: usize,
    end: usize,
) -> EditResult {
    let (fa_ls, fa_le) = lines[fa];
    let (fb_ls, fb_le) = lines[fb];
    // The opening fence line plus its newline.
    let open_cut = fa_le + 1 - fa_ls;
    // The closing fence line plus the newline before it (which is the same
    // newline as the opener's when the fence is empty).
    let close_cut = (fb_le - fb_ls) + if fb > fa + 1 { 1 } else { 0 };

    let (content_start, content_end) = if fb > fa + 1 {
        (fa_le + 1, fb_ls - 1)
    } else {
        (fa_le + 1, fa_le + 1)
    };
    let content: String = chars[content_start..content_end].iter().collect();
    let before: String = chars[..fa_ls].iter().collect();
    let after: String = chars[fb_le.min(chars.len())..].iter().collect();

    let new_content_start = fa_ls;
    let new_content_end = fa_ls + (content_end - content_start);
    let map = |off: usize| -> usize {
        if off < fa_ls {
            off
        } else if off <= fa_le {
            new_content_start
        } else if off < content_end {
            off - open_cut
        } else if off < fb_le {
            new_content_end
        } else {
            off - open_cut - close_cut
        }
    };

    EditResult {
        new_source: format!("{before}{content}{after}"),
        selection: Range::new(map(start), map(end)),
    }
}

/// Whether a line starts with the marker of the requested list kind (column 0,
/// the Trellis convention; `blocks.rs`-aligned marker set). The task spelling is
/// the shared `task_list` column-0 subset (#1127) so the toolbar toggle and the
/// checkbox renderer never disagree on what a `- [ ] ` marker is.
fn has_list_marker(line: &str, kind: BlockToggle) -> bool {
    let task = crate::task_list::has_column0_task_marker(line);
    match kind {
        BlockToggle::TaskList => task,
        BlockToggle::BulletList => {
            !task && (line.starts_with("- ") || line.starts_with("* ") || line.starts_with("+ "))
        }
        BlockToggle::OrderedList => ordered_marker_len(line).is_some(),
        _ => false,
    }
}

/// `Some(marker_len)` when the line starts with `N. ` or `N) `.
fn ordered_marker_len(line: &str) -> Option<usize> {
    let digits = line.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits == 0 {
        return None;
    }
    let after: Vec<char> = line.chars().skip(digits).take(2).collect();
    if matches!(after.first(), Some('.') | Some(')')) && after.get(1) == Some(&' ') {
        Some(digits + 2)
    } else {
        None
    }
}

/// Strip any list marker from the line's front (task / bullet / ordered),
/// returning the rest plus how many characters were removed.
fn strip_list_marker(line: &str) -> (String, usize) {
    if let Some(len) = crate::task_list::column0_task_marker_len(line) {
        return (line[len..].to_string(), len);
    }
    for bullet in ["- ", "* ", "+ "] {
        if let Some(rest) = line.strip_prefix(bullet) {
            return (rest.to_string(), 2);
        }
    }
    if let Some(len) = ordered_marker_len(line) {
        return (line.chars().skip(len).collect(), len);
    }
    (line.to_string(), 0)
}

#[cfg(test)]
mod tests {
    use crate::{
        toggle_block, toggle_block_with, BlockToggle, BlockToggleOpts, HeadingStyle, Range,
    };

    fn run(source: &str, start: u32, end: u32, kind: BlockToggle) -> (String, u32, u32) {
        let r = toggle_block(source, Range { start, end }, kind);
        (r.new_source, r.selection.start, r.selection.end)
    }

    #[test]
    fn heading_set_replace_and_clear() {
        assert_eq!(
            run("Title", 0, 5, BlockToggle::Heading1),
            ("# Title".into(), 2, 7)
        );
        assert_eq!(
            run("# T", 2, 3, BlockToggle::Heading2),
            ("## T".into(), 3, 4)
        );
        assert_eq!(run("## T", 3, 4, BlockToggle::Heading2), ("T".into(), 0, 1));
    }

    fn run_with(
        source: &str,
        start: u32,
        end: u32,
        kind: BlockToggle,
        style: HeadingStyle,
    ) -> (String, u32, u32) {
        let r = toggle_block_with(
            source,
            Range { start, end },
            kind,
            &BlockToggleOpts {
                heading_style: Some(style),
            },
        );
        (r.new_source, r.selection.start, r.selection.end)
    }

    /// 036 · R19 · 2: the toggle writes the chosen spelling — setext for H1
    /// and H2, ATX for H3–H6, because setext has two levels.
    #[test]
    fn toggle_heading_writes_setext_for_h1_and_h2_when_asked() {
        use HeadingStyle::Setext;
        assert_eq!(
            run_with("Title", 0, 5, BlockToggle::Heading1, Setext),
            ("Title\n=====".into(), 0, 5)
        );
        assert_eq!(
            run_with("Title\nbody", 2, 2, BlockToggle::Heading2, Setext),
            ("Title\n-----\nbody".into(), 2, 2)
        );
        assert_eq!(
            run_with("Title", 0, 0, BlockToggle::Heading3, Setext),
            ("### Title".into(), 4, 4)
        );
        // An ATX line re-spells into setext; a blank line has no paragraph to
        // underline and takes ATX whatever the style.
        assert_eq!(
            run_with("## T", 3, 4, BlockToggle::Heading1, Setext),
            ("T\n===".into(), 0, 1)
        );
        assert_eq!(
            run_with("", 0, 0, BlockToggle::Heading1, Setext),
            ("# ".into(), 2, 2)
        );
    }

    /// The toggle READS setext in either style: the same level toggles it
    /// off, another level re-spells it, and the caret on the underline acts
    /// on the heading it underlines.
    #[test]
    fn toggle_heading_reads_an_existing_setext_heading() {
        use HeadingStyle::{Atx, Setext};
        assert_eq!(
            run_with("Title\n===\nbody", 0, 5, BlockToggle::Heading1, Atx),
            ("Title\nbody".into(), 0, 5)
        );
        assert_eq!(
            run_with("Title\n===\nbody", 0, 5, BlockToggle::Heading1, Setext),
            ("Title\nbody".into(), 0, 5)
        );
        assert_eq!(
            run_with("Title\n===", 0, 5, BlockToggle::Heading2, Atx),
            ("## Title".into(), 3, 8)
        );
        assert_eq!(
            run_with("Title\n===", 0, 5, BlockToggle::Heading2, Setext),
            ("Title\n-----".into(), 0, 5)
        );
        assert_eq!(
            run_with("Title\n===", 0, 5, BlockToggle::Heading3, Setext),
            ("### Title".into(), 4, 9)
        );
        // Caret on the underline: the heading is the pair of lines.
        assert_eq!(
            run_with("Title\n===", 7, 7, BlockToggle::Heading1, Atx),
            ("Title".into(), 5, 5)
        );
        // HeadingNext descends from a setext heading above, too.
        assert_eq!(
            run_with("Top\n===\n\nnext", 9, 9, BlockToggle::HeadingNext, Setext),
            ("Top\n===\n\nnext\n----".into(), 9, 9)
        );
        // The old entry point is unchanged: ATX, whatever the line was.
        assert_eq!(
            run("Title\n===", 0, 5, BlockToggle::Heading2),
            ("## Title".into(), 3, 8)
        );
    }

    #[test]
    fn heading_acts_on_the_start_line_only() {
        assert_eq!(
            run("a\nb", 0, 3, BlockToggle::Heading1),
            ("# a\nb".into(), 2, 5)
        );
    }

    #[test]
    fn heading_caret_inside_the_old_prefix_clamps_to_content_start() {
        assert_eq!(run("# T", 1, 1, BlockToggle::Heading1), ("T".into(), 0, 0));
    }

    #[test]
    fn heading_on_bare_hashes_and_empty_lines() {
        // Bare `##` (no space) is a heading; toggling the same level clears it.
        assert_eq!(run("##", 2, 2, BlockToggle::Heading2), ("".into(), 0, 0));
        assert_eq!(run("", 0, 0, BlockToggle::Heading1), ("# ".into(), 2, 2));
    }

    #[test]
    fn bullet_toggle_adds_and_removes() {
        assert_eq!(
            run("a\nb", 0, 3, BlockToggle::BulletList),
            ("- a\n- b".into(), 2, 7)
        );
        assert_eq!(
            run("- a\n- b", 0, 7, BlockToggle::BulletList),
            ("a\nb".into(), 0, 3)
        );
        // Star/plus bullets count as bullets too (blocks.rs agreement).
        assert_eq!(
            run("* a\n+ b", 0, 7, BlockToggle::BulletList),
            ("a\nb".into(), 0, 3)
        );
    }

    #[test]
    fn ordered_renumbers_and_unwraps_both_marker_forms() {
        assert_eq!(
            run("a\nb\nc", 0, 5, BlockToggle::OrderedList),
            ("1. a\n2. b\n3. c".into(), 3, 14)
        );
        assert_eq!(
            run("1) a\n2) b", 0, 9, BlockToggle::OrderedList),
            ("a\nb".into(), 0, 3)
        );
    }

    #[test]
    fn list_conversions_replace_markers() {
        assert_eq!(
            run("- a\n2. b", 0, 8, BlockToggle::OrderedList),
            ("1. a\n2. b".into(), 3, 9)
        );
        assert_eq!(
            run("- a", 0, 3, BlockToggle::TaskList),
            ("- [ ] a".into(), 6, 7)
        );
        assert_eq!(
            run("1. a\n- b\nplain", 0, 14, BlockToggle::BulletList),
            ("- a\n- b\n- plain".into(), 2, 15)
        );
    }

    #[test]
    fn task_removal_accepts_checked_boxes() {
        assert_eq!(
            run("- [x] a\n- [ ] b", 0, 15, BlockToggle::TaskList),
            ("a\nb".into(), 0, 3)
        );
    }

    /// D-97: the bare box ending its line is a task marker to the toggle too,
    /// so toggling a list off strips it (5 chars) and toggling a bare-box list
    /// is a removal, not a second marker.
    #[test]
    fn task_removal_accepts_a_bare_box() {
        assert_eq!(
            run("- [ ]\n- [x] b", 0, 13, BlockToggle::TaskList),
            ("\nb".into(), 0, 2)
        );
        assert_eq!(run("- [ ]", 0, 5, BlockToggle::TaskList), ("".into(), 0, 0));
    }

    #[test]
    fn list_toggle_skips_blank_lines_inside_a_selection() {
        assert_eq!(
            run("a\n\nb", 0, 4, BlockToggle::BulletList),
            ("- a\n\n- b".into(), 2, 8)
        );
    }

    /// The caret on an empty line is where a reader reaching for the list
    /// button most often is, and it used to be the one place the button did
    /// nothing (a Trellis no-op, inherited): a checklist had to be typed into
    /// a line that already had text. An all-blank selection now STARTS the
    /// list on the caret's line, the caret landing after the marker — the
    /// answer `toggle_heading` has always given an empty line.
    #[test]
    fn list_toggle_starts_a_list_on_an_all_blank_selection() {
        // The empty document, and the empty line at the end of one.
        assert_eq!(run("", 0, 0, BlockToggle::BulletList), ("- ".into(), 2, 2));
        assert_eq!(
            run("", 0, 0, BlockToggle::TaskList),
            ("- [ ] ".into(), 6, 6)
        );
        assert_eq!(
            run("a\n", 2, 2, BlockToggle::TaskList),
            ("a\n- [ ] ".into(), 8, 8)
        );
        // A whole-line selection of a blank line keeps its shape: the marker
        // goes in and the selection still runs to the start of the next line.
        assert_eq!(
            run("\n", 0, 1, BlockToggle::BulletList),
            ("- \n".into(), 2, 3)
        );
        // A blank line BETWEEN paragraphs: only the caret's line takes the
        // marker, and the lines around it are untouched.
        assert_eq!(
            run("a\n\n\nb", 2, 2, BlockToggle::TaskList),
            ("a\n- [ ] \n\nb".into(), 8, 8)
        );
        // Whitespace-only is blank too; it is replaced, not prefixed, so the
        // item does not start with a run of spaces after the marker.
        assert_eq!(
            run("   ", 1, 1, BlockToggle::OrderedList),
            ("1. ".into(), 3, 3)
        );
        // Two blank lines selected: one list item, on the first.
        assert_eq!(
            run("\n\n", 0, 2, BlockToggle::BulletList),
            ("- \n\n".into(), 2, 4)
        );
    }

    #[test]
    fn quote_toggle_add_remove_and_mixed() {
        assert_eq!(
            run("a\nb", 0, 3, BlockToggle::Quote),
            ("> a\n> b".into(), 2, 7)
        );
        assert_eq!(
            run("> a\n> b", 0, 7, BlockToggle::Quote),
            ("a\nb".into(), 0, 3)
        );
        assert_eq!(
            run("> a\nb", 0, 5, BlockToggle::Quote),
            ("> a\n> b".into(), 0, 7)
        );
        // Trellis quotes blank lines too (no skip — deliberate).
        assert_eq!(
            run("a\n\nb", 0, 4, BlockToggle::Quote),
            ("> a\n> \n> b".into(), 2, 10)
        );
    }

    #[test]
    fn fence_wrap_and_unwrap() {
        assert_eq!(
            run("code", 0, 4, BlockToggle::CodeFence),
            ("```\ncode\n```".into(), 4, 8)
        );
        assert_eq!(
            run("let x = 1", 4, 5, BlockToggle::CodeFence),
            ("```\nlet x = 1\n```".into(), 8, 9)
        );
        // Fences included in the selection.
        assert_eq!(
            run("```\nx\n```", 0, 9, BlockToggle::CodeFence),
            ("x".into(), 0, 1)
        );
        // Selection exactly the content.
        assert_eq!(
            run("```\nx\n```", 4, 5, BlockToggle::CodeFence),
            ("x".into(), 0, 1)
        );
        // Empty fence unwraps to nothing.
        assert_eq!(
            run("```\n```", 0, 7, BlockToggle::CodeFence),
            ("".into(), 0, 0)
        );
        // Unwrap in surrounding context keeps the neighbors' line breaks.
        assert_eq!(
            run("a\n```\nx\n```\nb", 6, 7, BlockToggle::CodeFence),
            ("a\nx\nb".into(), 2, 3)
        );
        assert_eq!(
            run("", 0, 0, BlockToggle::CodeFence),
            ("```\n\n```".into(), 4, 4)
        );
    }

    #[test]
    fn fence_partial_overlaps_are_no_ops() {
        // Part of the content only.
        assert_eq!(
            run("```\ncode\nmore\n```", 4, 6, BlockToggle::CodeFence),
            ("```\ncode\nmore\n```".into(), 4, 6)
        );
        // Opening fence + some content, no close.
        assert_eq!(
            run("```\nx\n```", 0, 5, BlockToggle::CodeFence),
            ("```\nx\n```".into(), 0, 5)
        );
        // Unterminated fence at EOF.
        assert_eq!(
            run("```\nx", 4, 5, BlockToggle::CodeFence),
            ("```\nx".into(), 4, 5)
        );
    }

    #[test]
    fn inside_a_fence_heading_list_and_quote_are_no_ops() {
        let src = "```\ncode\n```";
        for kind in [
            BlockToggle::Heading1,
            BlockToggle::BulletList,
            BlockToggle::OrderedList,
            BlockToggle::TaskList,
            BlockToggle::Quote,
        ] {
            assert_eq!(run(src, 4, 6, kind), (src.to_string(), 4, 6));
        }
        // A selection reaching INTO a fence from outside is a no-op too.
        assert_eq!(
            run("a\n```\nx\n```", 0, 8, BlockToggle::BulletList),
            ("a\n```\nx\n```".into(), 0, 8)
        );
        // And a fence delimiter line cannot become a heading.
        assert_eq!(
            run("```\nx\n```", 0, 0, BlockToggle::Heading1),
            ("```\nx\n```".into(), 0, 0)
        );
    }

    #[test]
    fn plain_heading_descends_one_level_from_the_heading_above() {
        // Nothing above: the document's first heading is an H1.
        assert_eq!(
            run("Title", 0, 5, BlockToggle::HeadingNext),
            ("# Title".into(), 2, 7)
        );
        // Under an H1, the next section is an H2 — the level a writer wants
        // without being asked to count.
        let doc = "# Top\n\nBody";
        assert_eq!(
            run(doc, 7, 11, BlockToggle::HeadingNext),
            ("# Top\n\n## Body".into(), 10, 14)
        );
        // Level 6 is the floor: there is nothing below it to descend to.
        assert_eq!(
            run("###### Deep\n\nBody", 13, 17, BlockToggle::HeadingNext),
            ("###### Deep\n\n###### Body".into(), 20, 24)
        );
    }

    #[test]
    fn plain_heading_ignores_the_caret_s_own_line_so_it_is_stable() {
        // Running it twice must not walk the heading down the tree. The second
        // run resolves to the SAME level and therefore toggles it back off —
        // the ordinary toggle behaviour every other block command has.
        let doc = "# Top\n\n## Body";
        assert_eq!(
            run(doc, 10, 14, BlockToggle::HeadingNext),
            ("# Top\n\nBody".into(), 7, 11),
            "already at the resolved level → clears, never deepens"
        );
    }

    #[test]
    fn a_hash_inside_a_fence_is_text_and_does_not_set_the_level() {
        // Otherwise a shell comment in a code block would silently push every
        // heading after it one level deeper.
        let doc = "# Top\n\n```sh\n### not a heading\n```\n\nBody";
        assert_eq!(
            run(doc, 36, 40, BlockToggle::HeadingNext).0,
            "# Top\n\n```sh\n### not a heading\n```\n\n## Body"
        );
    }

    #[test]
    fn out_of_range_offsets_clamp() {
        assert_eq!(
            run("a", 5, 9, BlockToggle::BulletList),
            ("- a".into(), 3, 3)
        );
    }
}
