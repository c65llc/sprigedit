//! Selection context — the floating toolbar's brain (#467, ADR 0016
//! decision 2). Ports the Trellis `ToolbarState` detection semantics
//! (`format_toolbar.rs` `active_styles` / `heading_level` / `in_block_quote`
//! / `in_code_block`) to pure values, and ADDS the list-kind + link context
//! Trellis lacked.
//!
//! Inline-mark detection rides on `highlight::highlight_spans` (one
//! classification pass shared with source-mode coloring); block context rides
//! on the `blocks.rs` line rules — so the toolbar always agrees with
//! `segment` and `highlight_spans` about document structure.
//!
//! **Multi-line selections:** block context comes from the line containing
//! the range START (the Trellis convention). Inline marks are evaluated over
//! the whole selection, so a selection spanning lines reports none active.

use crate::blocks::{fence_states, heading_level, line_ranges, FenceState};
use crate::{HighlightClass, HighlightSpan, ListKind, Range, SelectionContext};

/// See [`crate::selection_context`].
pub(crate) fn selection_context(source: &str, range: Range) -> SelectionContext {
    let chars: Vec<char> = source.chars().collect();
    let n = chars.len();
    let start = (range.start as usize).min(n);
    let end = (range.end as usize).clamp(start, n);

    // The toolbar reports on the marks it can toggle, so the notation grammars
    // stay off here: whether `~5 min` is a subscript changes nothing about
    // whether the selection is bold.
    let spans = crate::highlight::highlight_spans(source, &crate::HighlightOpts::default());

    // A mark is active when the selection sits inside ONE content span of the
    // mark's class (highlight spans are flat, so "inside or exactly bracketed
    // by the delimiters" is exactly "within the content span").
    let bold_idx = covering_content(&spans, start, end, HighlightClass::BoldContent);
    // `***x***` classifies as a bold token with a 3-char delimiter; Trellis's
    // `BoldItalic` style counts it for both bold AND italic.
    let triple_star = bold_idx.is_some_and(|i| {
        i > 0
            && spans[i - 1].kind == HighlightClass::BoldDelimiter
            && spans[i - 1].range.end - spans[i - 1].range.start >= 3
    });
    let italic = covering_content(&spans, start, end, HighlightClass::ItalicContent).is_some()
        || triple_star;
    let strike = covering_content(&spans, start, end, HighlightClass::StrikeContent).is_some();
    let highlight =
        covering_content(&spans, start, end, HighlightClass::HighlightContent).is_some();
    // `CodeContent` is shared with fenced blocks; inline code is the variant
    // whose opening neighbor is an inline-code backtick delimiter.
    let inline_code = covering_content(&spans, start, end, HighlightClass::CodeContent)
        .is_some_and(|i| i > 0 && spans[i - 1].kind == HighlightClass::InlineCodeDelimiter);
    let in_link = link_run_contains(&spans, start, end);

    // Block context from the START line (the Trellis convention).
    let lines = line_ranges(source);
    let li = line_at(&lines, start);
    // Trellis `detect_code_block`: scan the lines strictly before the start
    // line, toggling on fence delimiters (symmetric `is_fence`, agreeing with
    // `segment`). The opening-fence line itself is outside; the closing-fence
    // line is still inside.
    let fences = fence_states(source);
    let in_code_fence = fences[..li]
        .iter()
        .filter(|s| **s == FenceState::Delimiter)
        .count()
        % 2
        == 1;

    let (mut level, mut in_block_quote, mut list_kind) = (0u8, false, ListKind::None);
    if !in_code_fence {
        let (ls, le) = lines[li];
        let line: String = chars[ls..le].iter().collect();
        level = heading_level(&line).unwrap_or(0) as u8;
        in_block_quote = line.starts_with("> ") || line == ">";
        list_kind = list_kind_of(&line);
    }

    SelectionContext {
        bold: bold_idx.is_some(),
        italic,
        strike,
        highlight,
        inline_code,
        in_link,
        heading_level: level,
        in_block_quote,
        in_code_fence,
        list_kind,
    }
}

/// Index of the line whose `[start, end]` range (newline excluded, but the
/// newline offset itself counts as end-of-line) contains `off`. Shared
/// convention with `block_toggle`.
pub(crate) fn line_at(lines: &[(usize, usize)], off: usize) -> usize {
    lines
        .iter()
        .position(|&(ls, le)| off >= ls && off <= le)
        .unwrap_or(lines.len() - 1)
}

/// Index of the single `kind` content span containing the selection: for a
/// caret, a span whose closed range `[start, end]` contains it (a caret
/// touching the content edge — right after the opening delimiter or right
/// before the closing one — counts as inside); for a non-empty selection, a
/// span containing all of `[start, end)`.
fn covering_content(
    spans: &[HighlightSpan],
    start: usize,
    end: usize,
    kind: HighlightClass,
) -> Option<usize> {
    spans.iter().position(|s| {
        s.kind == kind && (s.range.start as usize) <= start && end <= (s.range.end as usize)
    })
}

/// Whether the selection sits inside one `[text](url)` token — a maximal run
/// of link-classified spans. A caret must be strictly inside the token (a
/// caret hugging the outer brackets is not "in" the link); a non-empty
/// selection may cover up to the whole token.
fn link_run_contains(spans: &[HighlightSpan], start: usize, end: usize) -> bool {
    let is_link = |k: HighlightClass| {
        matches!(
            k,
            HighlightClass::LinkBracket | HighlightClass::LinkText | HighlightClass::LinkUrl
        )
    };
    let mut i = 0;
    while i < spans.len() {
        if !is_link(spans[i].kind) {
            i += 1;
            continue;
        }
        let run_start = spans[i].range.start as usize;
        let mut j = i;
        while j + 1 < spans.len() && is_link(spans[j + 1].kind) {
            j += 1;
        }
        let run_end = spans[j].range.end as usize;
        let inside = if start == end {
            run_start < start && start < run_end
        } else {
            run_start <= start && end <= run_end
        };
        if inside {
            return true;
        }
        i = j + 1;
    }
    false
}

/// Classify a line's list kind, after leading whitespace (matching
/// `blocks.rs::is_list_item`, so indented items still count).
fn list_kind_of(line: &str) -> ListKind {
    let t = line.trim_start();
    // One spelling for the task marker (`task_list`), bare end-of-line box included.
    if crate::task_list::column0_task_marker_len(t).is_some() {
        return ListKind::Task;
    }
    if t.starts_with("- ") || t.starts_with("* ") || t.starts_with("+ ") {
        return ListKind::Bullet;
    }
    let digits = t.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits > 0 {
        let after: Vec<char> = t.chars().skip(digits).take(2).collect();
        if matches!(after.first(), Some('.') | Some(')')) && after.get(1) == Some(&' ') {
            return ListKind::Ordered;
        }
    }
    ListKind::None
}

#[cfg(test)]
mod tests {
    use crate::{selection_context, ListKind, Range, SelectionContext};

    fn ctx(source: &str, start: u32, end: u32) -> SelectionContext {
        selection_context(source, Range { start, end })
    }

    #[test]
    fn plain_caret_is_all_defaults() {
        assert_eq!(ctx("hello", 2, 2), SelectionContext::default());
    }

    #[test]
    fn empty_document_is_all_defaults() {
        assert_eq!(ctx("", 0, 0), SelectionContext::default());
    }

    #[test]
    fn bold_active_inside_and_exactly_bracketed() {
        assert!(ctx("a **b** c", 4, 5).bold);
        assert!(ctx("**bold**", 2, 6).bold);
        // Caret touching the content edge counts as inside.
        assert!(ctx("**b**", 2, 2).bold);
        assert!(ctx("**b**", 3, 3).bold);
        // Selecting the delimiters too does not.
        assert!(!ctx("**bold**", 0, 8).bold);
        // Caret between the two closing stars is on the delimiter, not inside.
        assert!(!ctx("**b**", 4, 4).bold);
    }

    #[test]
    fn triple_star_is_bold_and_italic() {
        let c = ctx("***x***", 3, 4);
        assert!(c.bold);
        assert!(c.italic);
        // Plain bold is not italic.
        assert!(!ctx("**x**", 2, 3).italic);
    }

    #[test]
    fn italic_strike_and_inline_code() {
        assert!(ctx("*i*", 1, 2).italic);
        assert!(ctx("~~s~~", 2, 3).strike);
        assert!(ctx("use `x` now", 5, 6).inline_code);
        // Fenced content is CodeContent too but must NOT count as inline code.
        assert!(!ctx("```\ncode\n```", 4, 6).inline_code);
    }

    #[test]
    fn link_detection_selection_and_caret() {
        assert!(ctx("[t](u)", 1, 2).in_link);
        assert!(ctx("[t](u)", 0, 6).in_link); // whole token selected
        assert!(ctx("[t](u)", 3, 3).in_link); // caret strictly inside
        assert!(!ctx("[t](u)", 0, 0).in_link); // caret hugging the outside
        assert!(!ctx("[t](u)", 6, 6).in_link);
        assert!(!ctx("a [t](u)", 0, 1).in_link);
    }

    #[test]
    fn multi_line_selection_has_no_inline_marks() {
        let c = ctx("**a**\n**b**", 2, 9);
        assert!(!c.bold && !c.italic && !c.strike);
    }

    #[test]
    fn heading_quote_and_list_context_come_from_the_start_line() {
        assert_eq!(ctx("## Hi", 3, 5).heading_level, 2);
        assert_eq!(ctx("# A\nplain", 2, 8).heading_level, 1);
        assert!(ctx("> q", 2, 3).in_block_quote);
        assert!(ctx(">", 0, 0).in_block_quote);
        assert!(!ctx(">x", 1, 1).in_block_quote);
        assert_eq!(ctx("- a", 2, 3).list_kind, ListKind::Bullet);
        assert_eq!(ctx("  - a", 4, 5).list_kind, ListKind::Bullet);
        assert_eq!(ctx("* a", 2, 2).list_kind, ListKind::Bullet);
        assert_eq!(ctx("1. a", 3, 3).list_kind, ListKind::Ordered);
        assert_eq!(ctx("12) a", 4, 4).list_kind, ListKind::Ordered);
        assert_eq!(ctx("- [ ] t", 6, 7).list_kind, ListKind::Task);
        assert_eq!(ctx("- [x] t", 6, 7).list_kind, ListKind::Task);
        // The bare box ending its line is an (empty) task item (D-97).
        assert_eq!(ctx("- [ ]", 5, 5).list_kind, ListKind::Task);
        assert_eq!(ctx("- [x]\n- b", 3, 3).list_kind, ListKind::Task);
        assert_eq!(ctx("- [ ]a", 6, 6).list_kind, ListKind::Bullet);
        assert_eq!(ctx("1.x", 0, 0).list_kind, ListKind::None);
    }

    #[test]
    fn fence_context_suppresses_block_context() {
        let c = ctx("```\n# x\n```", 4, 5);
        assert!(c.in_code_fence);
        assert_eq!(c.heading_level, 0);
        assert_eq!(c.list_kind, ListKind::None);
        assert!(!c.in_block_quote);
    }

    #[test]
    fn fence_delimiter_lines_follow_the_trellis_convention() {
        // Opening fence line: outside. Closing fence line: still inside.
        assert!(!ctx("```\nx\n```", 1, 1).in_code_fence);
        assert!(ctx("```\nx\n```", 7, 7).in_code_fence);
        // After a closed fence: outside again.
        assert!(!ctx("```\nx\n```\nafter", 12, 12).in_code_fence);
    }

    #[test]
    fn out_of_range_offsets_clamp() {
        assert_eq!(ctx("ab", 5, 9), SelectionContext::default());
    }
}
