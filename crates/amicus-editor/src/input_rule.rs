//! ⏎ on a line the author meant as a horizontal rule — the one place typing
//! markdown in Visual mode has to rewrite the buffer.
//!
//! Everything else about typing markdown in a seamless-WYSIWYG surface needs no
//! rule at all, and that is the whole point of
//! the spec "typing markdown in Visual mode": markdown is the
//! document model, [`crate::rich_projection`] is a pure conceal projection over
//! it, and markers **stay in the source** (2026-09-01, R1). So `# ` is
//! already a heading the instant the space lands, `- ` is already a bullet, and
//! a closed `**b**` is already bold — nothing is consumed, nothing is
//! transformed, and a marker that stops being a marker stops projecting as one.
//! Typing is its own undo.
//!
//! The exception is the **setext trap**. CommonMark reads
//!
//! ```text
//! Some text
//! ---
//! ```
//!
//! as a level-2 heading, not a thematic break, and [`crate::segment`] agrees —
//! it returns ONE `Paragraph` block with the `---` absorbed. So the reader who
//! types the near-universal horizontal-rule gesture directly under a line of
//! prose gets a heading, silently, and the projection has no rule to draw
//! because there is no rule there. Bear and Notion have no setext heading at
//! all; R5 says match them. This module is how: on ⏎ it inserts the blank line
//! that makes the break a break.
//!
//! ```text
//! Some text          Some text
//! ---            →
//!                    ---
//! ```
//!
//! # Why ⏎, and not the third dash
//!
//! Notion draws its divider on the third character. We cannot, because `***` at
//! the start of a line is also how you begin `***bold italic***`, and until the
//! line is committed there is no way to know which is being typed. Under R1
//! that costs nothing visible — the projection ALREADY draws a rule for a bare
//! `***` line and stops the moment you type `***b`, reversibly, because it
//! rewrites nothing. ⏎ only fixes up the bytes, at the one moment the reader
//! has said the line is finished.
//!
//! # What it deliberately leaves alone
//!
//! - **`===`.** A setext H1 underline is not a thematic-break shape and nobody
//!   performs it as a gesture. Typing it is a deliberate act; R5 says Visual
//!   never *authors* setext, not that it rewrites what an author asked for.
//! - **A break that is already its own block.** `para\n\n---` and `- item\n---`
//!   both segment as separate blocks, so there is nothing to repair. The
//!   question is asked of [`crate::segment`] rather than re-derived here, so
//!   this rule can never disagree with the segmenter about what "absorbed"
//!   means.
//! - **A caret that is not at the end of the line.** `--|-` + ⏎ splits the line;
//!   that is the surface's ordinary newline, not a rule.
//! - **Fenced content**, which is inert here as it is everywhere else in the
//!   crate.

use crate::blocks::{fence_states, line_ranges, FenceState};
use crate::format::thematic_break;
use crate::selection::line_at;
use crate::{segment, EditResult, Range, SegmentOpts};

/// See [`crate::input_rule`].
pub(crate) fn input_rule(source: &str, range: Range) -> Option<EditResult> {
    let chars: Vec<char> = source.chars().collect();
    let n = chars.len();
    let start = (range.start as usize).min(n);
    let end = (range.end as usize).clamp(start, n);
    // A selection is a replacement, not a rule — the same bail
    // `list_continuation` takes, for the same reason.
    if start != end {
        return None;
    }

    let lines = line_ranges(source);
    let li = line_at(&lines, start);
    // The first line has nothing above it to be absorbed into.
    if li == 0 {
        return None;
    }
    if fence_states(source)[li] != FenceState::Outside {
        return None;
    }

    let (ls, le) = lines[li];
    // ⏎ mid-line splits it; only a finished break is a break.
    if start != le {
        return None;
    }
    let line: String = chars[ls..le].iter().collect();
    if !thematic_break(&line) {
        return None;
    }

    // Is this line absorbed into the block above it? Asked of the segmenter,
    // which is the authority on what an open paragraph is — a lazy quote
    // continuation and a table's row shadow both answer here without this
    // module knowing they exist.
    let (prev_start, _) = lines[li - 1];
    let blocks = segment(source, &SegmentOpts::default());
    let block_of = |off: usize| {
        blocks.iter().position(|b| {
            (b.source_range.start as usize) <= off && off < (b.source_range.end as usize)
        })
    };
    if block_of(ls) != block_of(prev_start) {
        return None;
    }

    // Absorbed. Open the break out into its own block, then take the newline
    // the reader actually pressed.
    let mut new_source: String = chars[..ls].iter().collect();
    new_source.push('\n');
    new_source.push_str(&line);
    new_source.push('\n');
    let caret = new_source.chars().count();
    new_source.extend(chars[le..].iter());

    Some(EditResult {
        new_source,
        selection: Range::new(caret, caret),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(source: &str, off: usize) -> Option<(String, u32)> {
        input_rule(source, Range::new(off, off)).map(|r| (r.new_source, r.selection.start))
    }

    /// The trap itself: `---` under prose is a setext H2 until this fires.
    #[test]
    fn a_break_absorbed_by_a_paragraph_is_opened_out() {
        assert_eq!(at("para\n---", 8), Some(("para\n\n---\n".to_string(), 10)));
    }

    #[test]
    fn asterisk_and_underscore_breaks_too() {
        assert_eq!(at("para\n***", 8), Some(("para\n\n***\n".to_string(), 10)));
        assert_eq!(at("para\n___", 8), Some(("para\n\n___\n".to_string(), 10)));
    }

    /// A longer run of the same mark is absorbed exactly as three are.
    #[test]
    fn a_longer_run_is_still_a_break() {
        assert_eq!(
            at("para\n-----", 10),
            Some(("para\n\n-----\n".to_string(), 12))
        );
    }

    /// A SPACED break (`- - -`, `* * *`) needs no repair, because `segment`
    /// already refuses to absorb it — it calls the line a `List`, which is
    /// wrong for a different reason but leaves it a block of its own, and
    /// `rich_projection` draws the rule regardless. Nothing to open out, so the
    /// rule declines and the reader still sees a rule. The segmenter's own
    /// disagreement is noted in the spec; it is not this module's to fix.
    #[test]
    fn a_spaced_break_is_already_its_own_block() {
        assert_eq!(at("para\n- - -", 10), None);
        assert_eq!(at("para\n* * *", 10), None);
    }

    /// Text following the break is carried, not lost.
    #[test]
    fn the_rest_of_the_document_is_carried() {
        assert_eq!(
            at("para\n---\nmore", 8),
            Some(("para\n\n---\n\nmore".to_string(), 10))
        );
    }

    #[test]
    fn a_break_that_is_already_its_own_block_is_left_alone() {
        assert_eq!(at("para\n\n---", 9), None);
        assert_eq!(at("- item\n---", 10), None);
    }

    #[test]
    fn the_first_line_has_nothing_above_it() {
        assert_eq!(at("---", 3), None);
    }

    #[test]
    fn a_setext_h1_underline_is_not_a_gesture() {
        assert_eq!(at("para\n===", 8), None);
    }

    #[test]
    fn a_caret_mid_line_splits_rather_than_ruling() {
        assert_eq!(at("para\n---", 7), None);
    }

    #[test]
    fn a_selection_is_a_replacement() {
        assert_eq!(input_rule("para\n---", Range::new(5, 8)), None);
    }

    #[test]
    fn fenced_content_is_inert() {
        assert_eq!(at("```\npara\n---", 12), None);
    }

    #[test]
    fn an_ordinary_line_is_not_our_business() {
        assert_eq!(at("para\nmore", 9), None);
        assert_eq!(at("para\n--", 7), None);
    }

    /// Out-of-range offsets clamp rather than panicking, as everywhere else.
    #[test]
    fn offsets_clamp() {
        assert_eq!(
            at("para\n---", 9_999),
            Some(("para\n\n---\n".to_string(), 10))
        );
    }
}
