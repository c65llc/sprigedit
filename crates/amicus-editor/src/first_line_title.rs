//! The first character typed into an EMPTY document opens its title
//! (2026-09-11; spec "first-line title and scratch naming"):
//! `x` becomes `# x` with the caret after the `x`, so a new document's first
//! line is a level-1 heading and — because ⏎ at the end of a heading already
//! gives a plain paragraph on every home — the second line is body text.
//!
//! This AUTHORS the marker into the source. It is the one other mutation
//! "typing markdown in Visual mode" allows itself besides the setext repair
//! (`input_rule`), and it keeps that spec's R1 promise in the same way: the
//! marker is in the bytes, the projection merely reads it, and deleting the
//! `# ` is how the reader says "not a title after all". Typing is its own
//! undo: the surface applies the result as ONE step, so ⌘Z removes the typed
//! character and the `# ` together.
//!
//! # What asks, and when
//!
//! A surface asks only when
//!
//! - its "start new documents with a title" setting is on (on by default in
//!   Sprig Edit and Pigeonpile Wiki, off in Sosta Log and Dopo Tasks), and
//! - the buffer was blank before the keystroke, and
//! - the insertion is a KEYSTROKE or an IME commit — never a paste, a drop,
//!   a template, or a programmatic replace. The rule cannot tell those
//!   apart; the surface can, and must.
//!
//! # What declines
//!
//! - A document with any non-whitespace text: the title moment has passed.
//! - A selection: replacing a selection is not a first keystroke.
//! - Whitespace, a newline, or a control character: nothing to title.
//! - A character that already opens markdown at the start of a line — `#`,
//!   `-`, `*`, `+`, `>`, a digit, `` ` ``, `[`, `!`, `|`, `$`, `~`, `<`, `=`,
//!   `_`, `\` — because the reader is writing markup on purpose and `# -`
//!   would turn their bullet into a heading whose text is a dash.
//!
//! A multi-character insertion without a newline IS accepted: an IME commits
//! whole words, and a reader typing Japanese into a blank document expects
//! the title the same as one typing English.

use crate::{EditResult, Range};

/// Characters that open a markdown construct at the start of a line. A first
/// keystroke that is one of these is markup, not a title.
const LINE_OPENERS: &[char] = &[
    '#', '-', '*', '+', '>', '`', '[', '!', '|', '$', '~', '<', '=', '_', '\\',
];

/// See [`crate::first_line_title`].
pub(crate) fn first_line_title(source: &str, range: Range, inserted: &str) -> Option<EditResult> {
    if range.start != range.end {
        return None;
    }
    if !source.trim().is_empty() {
        return None;
    }
    let mut chars = inserted.chars();
    let first = chars.next()?;
    if first.is_whitespace() || first.is_control() || first.is_ascii_digit() {
        return None;
    }
    if LINE_OPENERS.contains(&first) {
        return None;
    }
    if inserted.chars().any(|c| c == '\n' || c == '\r') {
        return None;
    }
    let new_source = format!("# {inserted}");
    let end = new_source.chars().count();
    Some(EditResult {
        new_source,
        selection: Range::new(end, end),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(source: &str, at: usize, inserted: &str) -> Option<(String, u32)> {
        first_line_title(source, Range::new(at, at), inserted)
            .map(|r| (r.new_source, r.selection.start))
    }

    #[test]
    fn the_first_letter_into_a_blank_document_opens_the_title() {
        assert_eq!(run("", 0, "T"), Some(("# T".into(), 3)));
        assert_eq!(run("", 0, "é"), Some(("# é".into(), 3)));
        assert_eq!(run("", 0, "😀"), Some(("# 😀".into(), 3)));
    }

    #[test]
    fn whitespace_only_counts_as_blank_and_is_replaced() {
        assert_eq!(run("\n\n", 2, "T"), Some(("# T".into(), 3)));
        assert_eq!(run("  ", 0, "T"), Some(("# T".into(), 3)));
    }

    #[test]
    fn an_ime_commit_is_a_first_keystroke_too() {
        assert_eq!(run("", 0, "日本語"), Some(("# 日本語".into(), 5)));
    }

    #[test]
    fn a_document_with_text_has_had_its_title_moment() {
        assert_eq!(run("a", 1, "b"), None);
        assert_eq!(run("# Title", 7, "!"), None);
        assert_eq!(run("\n\nx", 3, "y"), None);
    }

    #[test]
    fn markup_openers_are_left_to_be_markup() {
        for c in [
            "#", "-", "*", "+", ">", "1", "`", "[", "!", "|", "$", "~", "<", "=", "_", "\\",
        ] {
            assert_eq!(run("", 0, c), None, "{c:?} should not open a title");
        }
    }

    #[test]
    fn whitespace_newlines_and_selections_decline() {
        assert_eq!(run("", 0, " "), None);
        assert_eq!(run("", 0, "\n"), None);
        assert_eq!(run("", 0, "a\nb"), None);
        assert_eq!(run("", 0, ""), None);
        assert_eq!(first_line_title("", Range::new(0, 1), "a"), None);
    }
}
