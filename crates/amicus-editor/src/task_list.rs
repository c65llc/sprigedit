//! GFM task-list model for the rendered editor modes (#689, unified in #1127) —
//! the single shared source of truth for the line probe, block detection, and
//! the toggle of one line's checkbox marker. This crate replaces the three
//! hand-kept-in-lockstep copies that used to live next to each surface
//! (a TypeScript `task-list.ts`, the Apple app's `RichPresentation.swift`
//! probe, and a fourth dialect inside `block_toggle.rs`), exactly like the GFM
//! table model (`table`, ADR 0017 decision 3): pure line-level logic with a
//! lossless round-trip belongs in the editor crate, bridged to web via wasm and
//! to Apple/Android via UniFFI.
//!
//! ## Dialect
//!
//! A task-list LINE is `<indent><bullet> [<state>] <label>` where the bullet is
//! `-`, `*`, or `+`, and the state is a space (unchecked) or `x`/`X` (checked).
//! A task-list BLOCK is one whose every non-blank line is a task-list line — a
//! mixed list (some plain `- foo`, some `- [ ] foo`) is NOT treated as a task
//! list, so those stay rendered as ordinary list items. Toggling preserves the
//! line's indentation, bullet, and label verbatim — only the single state
//! character inside the brackets changes (normalized to a space or a lowercase
//! `x`, so an authored uppercase `[X]` becomes `[x]` when re-checked).

use serde::{Deserialize, Serialize};

/// One parsed task-list line: its checked state and the text after `[ ] `.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct TaskListItem {
    /// True when the marker is `[x]`/`[X]`.
    pub checked: bool,
    /// The label markdown after the marker (inline content, not rendered here).
    pub label: String,
}

/// A parsed task-list line: indent+bullet prefix, the state char, and the label.
struct ParsedLine<'a> {
    /// `<indent><bullet> ` — everything up to and including the space before `[`.
    prefix: &'a str,
    /// The single state character (`' '`, `'x'`, or `'X'`).
    state: char,
    /// Whether a space follows the box (`- [ ] label`). False for the bare
    /// `- [ ]` that ends its line, so a toggle re-emits the form it was given.
    spaced: bool,
    /// The label text after `] ` (the rest of the line); empty for a bare box.
    label: &'a str,
}

/// Parse one line as a task-list line, or `None`: optional leading whitespace,
/// a single bullet + space, `[`, the one-char state, `]`, then EITHER a space
/// and the label (the rest of the line) OR the end of the line.
///
/// The bare `- [ ]` / `- [x]` that ends its line is an EMPTY task item, as it
/// is on GitHub (2026-09-11; D-97). It is the line a reader has when
/// they type a todo by hand in Source and switch modes before typing its
/// text, and the line a list of blank todos pasted from a GitHub issue is
/// made of. `- [ ]a` — a box glued to text — is not a task, on GitHub or
/// here: the text is `[ ]a` in a bullet item.
fn parse_line(line: &str) -> Option<ParsedLine<'_>> {
    // Leading whitespace run; `after_indent` starts at the first non-space.
    let indent_len = line.len() - line.trim_start().len();
    let after_indent = &line[indent_len..];
    let bytes = after_indent.as_bytes();
    // `<bullet><space>[<state>]` is the minimal marker: 5 bytes.
    if bytes.len() < 5 {
        return None;
    }
    let bullet = bytes[0];
    if bullet != b'-' && bullet != b'*' && bullet != b'+' {
        return None;
    }
    if bytes[1] != b' ' || bytes[2] != b'[' || bytes[4] != b']' {
        return None;
    }
    let state = bytes[3] as char;
    if state != ' ' && state != 'x' && state != 'X' {
        return None;
    }
    let (spaced, label) = match bytes.get(5) {
        None => (false, ""),
        Some(b' ') => (true, &after_indent[6..]),
        Some(_) => return None,
    };
    // `prefix` = indent + bullet + space (matches TS capture group 1).
    let prefix_end = indent_len + 2;
    let prefix = &line[..prefix_end];
    Some(ParsedLine {
        prefix,
        state,
        spaced,
        label,
    })
}

/// Whether the parser recognizes a task whose closing bracket ends the line.
pub(crate) fn is_bare_task_line(line: &str) -> bool {
    parse_line(line).is_some_and(|parsed| !parsed.spaced)
}

/// Whether `line` is a GFM task-list line, including a bare box ending its line.
pub fn is_task_line(line: &str) -> bool {
    parse_line(line).is_some()
}

/// A task line's checked state and label — `(done, label)` — or `None` when
/// `line` is not one. The one probe [`crate::export`] and [`crate::pp_block`]
/// share with the renderer, so a bare box is an empty item to all three.
pub(crate) fn task_line_parts(line: &str) -> Option<(bool, &str)> {
    let parsed = parse_line(line)?;
    Some((parsed.state == 'x' || parsed.state == 'X', parsed.label))
}

/// The byte length of the column-0 `-`-bullet task marker opening `line`, if
/// any: 6 for `- [ ] ` / `- [x] ` / `- [X] `, 5 for the bare `- [ ]` /
/// `- [x]` / `- [X]` that ends its line. Shared with [`crate::block_toggle`]
/// (which strips that length) and [`crate::selection`] so the toolbar's
/// task-list toggle, the selection context and this rendering model can never
/// disagree on the marker spelling. `block_toggle` deliberately uses only this
/// column-0, `-`-bullet subset of the fuller [`parse_line`] dialect, matching
/// its Trellis line-start convention.
pub(crate) fn column0_task_marker_len(line: &str) -> Option<usize> {
    let b = line.as_bytes();
    if b.len() < 5
        || b[0] != b'-'
        || b[1] != b' '
        || b[2] != b'['
        || !matches!(b[3], b' ' | b'x' | b'X')
        || b[4] != b']'
    {
        return None;
    }
    match b.get(5) {
        Some(b' ') => Some(6),
        None | Some(b'\n') => Some(5),
        Some(_) => None,
    }
}

/// Whether `line` opens a column-0 `-`-bullet task marker (the subset the
/// block-toggle command recognizes). Shared so the spelling lives in one place.
pub(crate) fn has_column0_task_marker(line: &str) -> bool {
    column0_task_marker_len(line).is_some()
}

/// Parse a block source as a GFM task list, or `None` when it isn't one: a block
/// is a task list only when it has at least one line and EVERY non-blank line is
/// a task-list line (a mixed list is left to the ordinary list rendering). A
/// trailing/blank line is tolerated.
pub fn parse_task_list(source: &str) -> Option<Vec<TaskListItem>> {
    let mut items = Vec::new();
    for line in source.split('\n') {
        if line.trim().is_empty() {
            continue; // tolerate a trailing blank line
        }
        let parsed = parse_line(line)?;
        items.push(TaskListItem {
            checked: parsed.state == 'x' || parsed.state == 'X',
            label: parsed.label.to_string(),
        });
    }
    if items.is_empty() {
        None
    } else {
        Some(items)
    }
}

/// Toggle the task marker on the `index`-th task line of `source` (counting only
/// task lines, the same order [`parse_task_list`] yields), flipping `[ ]`↔`[x]`
/// and returning the new block source. Out-of-range or a non-task block returns
/// `source` unchanged. Only the single state character changes (normalized to a
/// space or lowercase `x`) — indentation, bullet, label, and whether a space
/// follows the box are preserved verbatim.
pub fn toggle_task_line(source: &str, index: i32) -> String {
    if index < 0 {
        return source.to_string();
    }
    let index = index as usize;
    let mut lines: Vec<String> = source.split('\n').map(str::to_string).collect();
    let mut task_index = 0usize;
    for line in lines.iter_mut() {
        if let Some(parsed) = parse_line(line) {
            if task_index == index {
                let checked = parsed.state == 'x' || parsed.state == 'X';
                let new_state = if checked { ' ' } else { 'x' };
                let space = if parsed.spaced { " " } else { "" };
                *line = format!("{}[{}]{}{}", parsed.prefix, new_state, space, parsed.label);
                return lines.join("\n");
            }
            task_index += 1;
        }
    }
    source.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(checked: bool, label: &str) -> TaskListItem {
        TaskListItem {
            checked,
            label: label.to_string(),
        }
    }

    #[test]
    fn is_task_line_dialect() {
        assert!(is_task_line("- [ ] todo"));
        assert!(is_task_line("- [x] done"));
        assert!(is_task_line("- [X] done"));
        assert!(is_task_line("* [ ] star bullet"));
        assert!(is_task_line("+ [ ] plus bullet"));
        assert!(is_task_line("    - [ ] indented"));
        // Not task lines:
        assert!(!is_task_line("- plain item"));
        assert!(!is_task_line("- [] no space in box"));
        assert!(!is_task_line("-[ ] no space after bullet"));
        assert!(!is_task_line("- [ ]no space after box"));
        assert!(!is_task_line("- [y] bad state"));
        assert!(!is_task_line("text - [ ] mid-line"));
        assert!(!is_task_line(""));
    }

    #[test]
    fn empty_label_is_allowed() {
        // `- [ ] ` with an empty label (trailing space consumed by `] `).
        assert!(is_task_line("- [ ] "));
        assert_eq!(parse_task_list("- [ ] "), Some(vec![item(false, "")]));
    }

    /// **The bare box that ends its line is an empty task item**
    /// (2026-09-11; D-97) — what GitHub draws a box for, and what a reader has
    /// after typing `- [ ]` in Source and switching modes.
    #[test]
    fn a_bare_box_at_the_end_of_the_line_is_an_empty_task() {
        assert!(is_task_line("- [ ]"));
        assert!(is_task_line("- [x]"));
        assert!(is_task_line("  * [X]"));
        assert_eq!(
            parse_task_list("- [ ]\n- [x] b"),
            Some(vec![item(false, ""), item(true, "b")])
        );
        assert_eq!(task_line_parts("- [x]"), Some((true, "")));
        assert_eq!(column0_task_marker_len("- [ ]"), Some(5));
        assert_eq!(column0_task_marker_len("- [ ]\n"), Some(5));
        assert_eq!(column0_task_marker_len("- [ ] a"), Some(6));
        // Glued text is still not a task — the box needs its space or its line end.
        assert!(!is_task_line("- [ ]a"));
        assert_eq!(column0_task_marker_len("- [ ]a"), None);
        assert!(!is_task_line("- []"));
    }

    /// A toggle keeps the form it was given: no space grows on a bare box.
    #[test]
    fn toggling_a_bare_box_does_not_grow_a_space() {
        assert_eq!(toggle_task_line("- [ ]", 0), "- [x]");
        assert_eq!(toggle_task_line("- [X]\n- [ ] a", 0), "- [ ]\n- [ ] a");
    }

    #[test]
    fn parse_task_list_all_or_nothing() {
        assert_eq!(
            parse_task_list("- [ ] a\n- [x] b\n- [X] c"),
            Some(vec![item(false, "a"), item(true, "b"), item(true, "c")])
        );
        // A mixed list is NOT a task list.
        assert_eq!(parse_task_list("- [ ] a\n- plain"), None);
        // Empty / blank-only blocks are not task lists.
        assert_eq!(parse_task_list(""), None);
        assert_eq!(parse_task_list("\n\n"), None);
        // A trailing blank line is tolerated.
        assert_eq!(parse_task_list("- [ ] a\n"), Some(vec![item(false, "a")]));
    }

    #[test]
    fn toggle_flips_one_line_and_normalizes() {
        assert_eq!(toggle_task_line("- [ ] a", 0), "- [x] a");
        assert_eq!(toggle_task_line("- [x] a", 0), "- [ ] a");
        // Uppercase normalizes to a space when unchecking.
        assert_eq!(toggle_task_line("- [X] a", 0), "- [ ] a");
        // Indentation + bullet + label preserved verbatim.
        assert_eq!(toggle_task_line("  * [ ] keep me", 0), "  * [x] keep me");
    }

    #[test]
    fn toggle_targets_the_nth_task_line() {
        let src = "- [ ] a\n- [ ] b\n- [x] c";
        assert_eq!(toggle_task_line(src, 1), "- [ ] a\n- [x] b\n- [x] c");
        // Out-of-range and negative are no-ops.
        assert_eq!(toggle_task_line(src, 9), src);
        assert_eq!(toggle_task_line(src, -1), src);
        // A non-task block is a no-op.
        assert_eq!(toggle_task_line("- plain", 0), "- plain");
    }

    #[test]
    fn toggle_counts_only_task_lines_around_blanks() {
        // Blank lines between task lines don't advance the task index.
        let src = "- [ ] a\n\n- [ ] b";
        assert_eq!(toggle_task_line(src, 1), "- [ ] a\n\n- [x] b");
    }
}
