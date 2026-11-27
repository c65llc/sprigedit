//! Keep a bare task marker a task when its first label character is typed.
//! The host owns input provenance (typing/committed IME text, never paste or
//! programmatic replacement) and applies the result as one undoable edit.

use crate::blocks::{fence_states, line_ranges, FenceState};
use crate::selection::line_at;
use crate::{EditResult, Range};

pub(crate) fn task_marker_space(source: &str, range: Range, inserted: &str) -> Option<EditResult> {
    if range.start != range.end {
        return None;
    }
    let first = inserted.chars().next()?;
    if first.is_whitespace() || inserted.chars().any(char::is_control) {
        return None;
    }
    let chars: Vec<char> = source.chars().collect();
    let caret = range.start as usize;
    if caret > chars.len() {
        return None;
    }
    let lines = line_ranges(source);
    let index = line_at(&lines, caret);
    let (start, mut end) = lines[index];
    // A Windows line ending is preserved byte-for-byte. The insertion belongs
    // before its CR, not between CR and LF.
    if end > start && chars[end - 1] == '\r' {
        end -= 1;
    }
    if caret != end || fence_states(source)[index] != FenceState::Outside {
        return None;
    }
    let line: String = chars[start..end].iter().collect();
    if !crate::task_list::is_bare_task_line(&line) {
        return None;
    }
    // The shared segmenter excludes frontmatter and indented code as well as
    // fenced code. Preserve the Windows input exclusions when hosts converge.
    if !crate::segment(source, &crate::SegmentOpts::default())
        .iter()
        .any(|block| {
            block.kind == crate::BlockKind::List
                && block.source_range.start as usize <= start
                && start < block.source_range.end as usize
        })
    {
        return None;
    }
    let mut new_source: String = chars[..caret].iter().collect();
    new_source.push(' ');
    new_source.push_str(inserted);
    new_source.extend(chars[caret..].iter());
    let end = caret + 1 + inserted.chars().count();
    Some(EditResult {
        new_source,
        selection: Range::new(end, end),
    })
}
