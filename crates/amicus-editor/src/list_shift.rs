//! Indent and outdent list items — the two verbs a writer reaches for
//! mid-list. Every editor with a keyboard answers them with Tab and Shift-Tab;
//! a phone has no key for either, which is why the touch bar's List row
//! carries them (design 037 · 9), and why the rule lives here once rather
//! than in five shells.
//!
//! # The rule
//!
//! An item nests under the item ABOVE it. Indenting prefixes the line with the
//! width of the nearest preceding marker at the same indent — the column
//! CommonMark wants a sublist to begin at, its parent's content column — so
//! `- b` under `- a` becomes `  - b`, and `2. b` under `1. a` becomes
//! `   2. b`. An item with no sibling above it stays where it is: a first
//! child is already as deep as its parent allows, and a first item has
//! nothing to nest under.
//!
//! Outdenting removes the width of the enclosing parent's marker — the amount
//! a standard nesting added — or the line's own indent when there is no
//! parent, and a line already at the margin stays.
//!
//! Continuation lines of a wrapped item move with their item. Blank lines and
//! fenced code are inert. Markers are left as written: a renderer numbers a
//! sublist from its first item, so `3.` under `2.` is not a defect, and
//! leaving the number alone is what keeps this a splice rather than a rewrite.
//!
//! Every line in the selection is shifted against ITS OWN context in the
//! source as it was, so a selected run of siblings nests as a group under the
//! item above the first of them, and a wrapped item's continuation follows
//! the marker line it belongs to.
//!
//! Tabs are not consulted: every editor in the suite is space-indented, the
//! position [`crate::list_continuation`] already takes.

use crate::blocks::{fence_states, line_ranges, FenceState};
use crate::selection::line_at;
use crate::{EditResult, Range};

/// Which way a list item moves.
#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum ListShift {
    /// One level deeper: under the item above.
    Indent,
    /// One level shallower: out to the parent's column.
    Outdent,
}

/// How far the context scan looks upward for the item a line nests under.
/// A bound, not a rule — it keeps the verb cheap on a long document, and no
/// real list runs deeper than this between two markers at one level.
const UPWARD_SCAN_LIMIT: usize = 256;

/// A list item's prefix geometry: its indent and the width of its marker
/// (marker, task box if any, and the space after).
#[derive(Clone, Copy, Debug)]
struct Item {
    indent: usize,
    marker: usize,
}

/// The item prefix on `line`, if it is an item line. Bullets `-` `*` `+`,
/// ordered `1.` / `1)` up to nine digits (CommonMark's limit), with an optional
/// task box after a bullet.
fn item_prefix(line: &[char]) -> Option<Item> {
    let indent = line.iter().take_while(|c| **c == ' ').count();
    let rest = &line[indent..];
    if rest.len() >= 2 && matches!(rest[0], '-' | '*' | '+') && rest[1] == ' ' {
        let mut marker = 2;
        if rest.len() >= marker + 4
            && rest[marker] == '['
            && matches!(rest[marker + 1], ' ' | 'x' | 'X')
            && rest[marker + 2] == ']'
            && rest[marker + 3] == ' '
        {
            marker += 4;
        }
        return Some(Item { indent, marker });
    }
    let digits = rest.iter().take_while(|c| c.is_ascii_digit()).count();
    if (1..=9).contains(&digits)
        && rest.len() > digits + 1
        && matches!(rest[digits], '.' | ')')
        && rest[digits + 1] == ' '
    {
        return Some(Item {
            indent,
            marker: digits + 2,
        });
    }
    None
}

/// See [`crate::shift_list_items`].
pub(crate) fn shift_list_items(source: &str, range: Range, shift: ListShift) -> Option<EditResult> {
    let chars: Vec<char> = source.chars().collect();
    let n = chars.len();
    let start = (range.start as usize).min(n);
    let end = (range.end as usize).clamp(start, n);
    let lines = line_ranges(source);
    if lines.is_empty() {
        return None;
    }
    let fences = fence_states(source);
    let li = line_at(&lines, start);
    let mut lj = line_at(&lines, end);
    // A selection that ends exactly at a line's start does not include that
    // line — the reader dragged to the end of the previous one.
    if lj > li && end == lines[lj].0 {
        lj -= 1;
    }

    let items: Vec<Option<Item>> = lines
        .iter()
        .map(|&(a, b)| item_prefix(&chars[a..b]))
        .collect();

    // (line, chars added at column 0; negative = removed).
    let mut deltas: Vec<(usize, isize)> = Vec::new();
    // The unit applied to the last item line, for its continuation lines.
    let mut carried: Option<usize> = None;
    for k in li..=lj {
        let (a, b) = lines[k];
        let line = &chars[a..b];
        if fences[k] != FenceState::Outside || line.iter().all(|c| *c == ' ') {
            carried = None;
            continue;
        }
        match items[k] {
            Some(item) => {
                let unit = match shift {
                    ListShift::Indent => nest_unit(&items, &fences, k, item.indent),
                    ListShift::Outdent => outdent_unit(&items, &fences, k, item.indent),
                };
                carried = None;
                if let Some(unit) = unit {
                    match shift {
                        ListShift::Indent => {
                            deltas.push((k, unit as isize));
                            carried = Some(unit);
                        }
                        ListShift::Outdent => {
                            let unit = unit.min(item.indent);
                            if unit > 0 {
                                deltas.push((k, -(unit as isize)));
                                carried = Some(unit);
                            }
                        }
                    }
                }
            }
            None => {
                if let Some(unit) = carried {
                    match shift {
                        ListShift::Indent => deltas.push((k, unit as isize)),
                        ListShift::Outdent => {
                            let indent = line.iter().take_while(|c| **c == ' ').count();
                            let unit = unit.min(indent);
                            if unit > 0 {
                                deltas.push((k, -(unit as isize)));
                            }
                        }
                    }
                }
            }
        }
    }
    // The last shifted item's continuation lines below the selection move
    // with it too — a wrapped item is one item, wherever the caret sat in it.
    let mut k = lj + 1;
    while let Some(unit) = carried {
        if k >= lines.len() || fences[k] != FenceState::Outside || items[k].is_some() {
            break;
        }
        let (a, b) = lines[k];
        let line = &chars[a..b];
        let indent = line.iter().take_while(|c| **c == ' ').count();
        if indent == 0 || indent == line.len() {
            break;
        }
        match shift {
            ListShift::Indent => deltas.push((k, unit as isize)),
            ListShift::Outdent => {
                let unit = unit.min(indent);
                if unit > 0 {
                    deltas.push((k, -(unit as isize)));
                }
            }
        }
        k += 1;
    }
    if deltas.is_empty() {
        return None;
    }
    let lj = deltas.iter().map(|(k, _)| *k).max().unwrap_or(lj).max(lj);

    // Rebuild the shifted region line by line.
    let region_start = lines[li].0;
    let region_end = lines[lj].1;
    let mut out: String = chars[..region_start].iter().collect();
    for (k, &(a, b)) in lines.iter().enumerate().take(lj + 1).skip(li) {
        let delta = deltas.iter().find(|(l, _)| *l == k).map_or(0, |(_, d)| *d);
        if delta > 0 {
            out.extend(std::iter::repeat_n(' ', delta as usize));
            out.extend(chars[a..b].iter());
        } else {
            out.extend(chars[a + delta.unsigned_abs()..b].iter());
        }
        if k < lj {
            out.push('\n');
        }
    }
    out.extend(chars[region_end..].iter());

    // Map an offset through the deltas: an offset inside a removed prefix
    // lands at the line's new start; everything else on or after a shifted
    // line moves by that line's delta.
    let map = |off: usize| -> usize {
        let mut shifted = off as isize;
        for &(k, d) in &deltas {
            let (a, _) = lines[k];
            if off < a {
                break;
            }
            if d < 0 && off < a + d.unsigned_abs() {
                shifted = a as isize + (shifted - off as isize);
                break;
            }
            shifted += d;
        }
        shifted.max(0) as usize
    };
    let selection = Range::new(map(start), map(end));
    Some(EditResult {
        new_source: out,
        selection,
    })
}

/// The width to indent line `k` by: the marker of the nearest item above it
/// at the SAME indent (its previous sibling — the item it nests under). An
/// item above at a shallower indent means this line is already that item's
/// first child, and there is nothing to nest it under; none at all means the
/// same.
fn nest_unit(
    items: &[Option<Item>],
    fences: &[FenceState],
    k: usize,
    indent: usize,
) -> Option<usize> {
    for j in (k.saturating_sub(UPWARD_SCAN_LIMIT)..k).rev() {
        if fences[j] != FenceState::Outside {
            continue;
        }
        if let Some(above) = items[j] {
            if above.indent == indent {
                return Some(above.marker);
            }
            if above.indent < indent {
                return None;
            }
        }
    }
    None
}

/// The width to outdent line `k` by: the marker of the nearest enclosing
/// parent (the nearest item above at a shallower indent), or the line's whole
/// indent when no parent encloses it.
fn outdent_unit(
    items: &[Option<Item>],
    fences: &[FenceState],
    k: usize,
    indent: usize,
) -> Option<usize> {
    if indent == 0 {
        return None;
    }
    for j in (k.saturating_sub(UPWARD_SCAN_LIMIT)..k).rev() {
        if fences[j] != FenceState::Outside {
            continue;
        }
        if let Some(above) = items[j] {
            if above.indent < indent {
                return Some(above.marker.min(indent - above.indent));
            }
        }
    }
    Some(indent)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(source: &str, sel: (usize, usize), shift: ListShift) -> Option<(String, (u32, u32))> {
        shift_list_items(source, Range::new(sel.0, sel.1), shift)
            .map(|r| (r.new_source, (r.selection.start, r.selection.end)))
    }

    #[test]
    fn an_item_nests_under_its_sibling_by_the_siblings_marker_width() {
        assert_eq!(
            run("- a\n- b", (6, 6), ListShift::Indent),
            Some(("- a\n  - b".to_string(), (8, 8)))
        );
        assert_eq!(
            run("1. a\n2. b", (8, 8), ListShift::Indent),
            Some(("1. a\n   2. b".to_string(), (11, 11)))
        );
        assert_eq!(
            run("- [ ] a\n- [x] b", (14, 14), ListShift::Indent),
            Some(("- [ ] a\n      - [x] b".to_string(), (20, 20)))
        );
    }

    #[test]
    fn a_first_item_and_a_first_child_have_nothing_to_nest_under() {
        assert_eq!(run("- a", (2, 2), ListShift::Indent), None);
        assert_eq!(run("- a\n  - b", (8, 8), ListShift::Indent), None);
        assert_eq!(run("prose\n- a", (8, 8), ListShift::Indent), None);
    }

    #[test]
    fn nesting_looks_past_a_siblings_children() {
        // `c` nests under `a`, its sibling, not under a's child `b`.
        assert_eq!(
            run("- a\n  - b\n- c", (12, 12), ListShift::Indent),
            Some(("- a\n  - b\n  - c".to_string(), (14, 14)))
        );
    }

    #[test]
    fn an_item_outdents_by_its_parents_marker_width() {
        assert_eq!(
            run("- a\n  - b", (8, 8), ListShift::Outdent),
            Some(("- a\n- b".to_string(), (6, 6)))
        );
        assert_eq!(
            run("1. a\n   2. b", (11, 11), ListShift::Outdent),
            Some(("1. a\n2. b".to_string(), (8, 8)))
        );
    }

    #[test]
    fn an_item_at_the_margin_stays_and_an_orphan_indent_drops_to_it() {
        assert_eq!(run("- a\n- b", (6, 6), ListShift::Outdent), None);
        assert_eq!(
            run("   - a", (5, 5), ListShift::Outdent),
            Some(("- a".to_string(), (2, 2)))
        );
    }

    #[test]
    fn a_caret_inside_the_removed_prefix_lands_at_the_new_line_start() {
        assert_eq!(
            run("- a\n  - b", (5, 5), ListShift::Outdent),
            Some(("- a\n- b".to_string(), (4, 4)))
        );
    }

    #[test]
    fn a_wrapped_items_continuation_moves_with_it() {
        assert_eq!(
            run("- a\n- b\n  wrapped", (6, 6), ListShift::Indent),
            Some(("- a\n  - b\n    wrapped".to_string(), (8, 8)))
        );
        assert_eq!(
            run("- a\n  - b\n    wrapped", (8, 8), ListShift::Outdent),
            Some(("- a\n- b\n  wrapped".to_string(), (6, 6)))
        );
    }

    #[test]
    fn a_selected_run_of_siblings_nests_as_a_group() {
        assert_eq!(
            run("- a\n- b\n- c", (6, 10), ListShift::Indent),
            Some(("- a\n  - b\n  - c".to_string(), (8, 14)))
        );
        assert_eq!(
            run("- a\n  - b\n  - c", (8, 14), ListShift::Outdent),
            Some(("- a\n- b\n- c".to_string(), (6, 10)))
        );
    }

    #[test]
    fn a_selection_ending_at_a_line_start_leaves_that_line_alone() {
        assert_eq!(
            run("- a\n- b\n- c", (6, 8), ListShift::Indent),
            Some(("- a\n  - b\n- c".to_string(), (8, 10)))
        );
    }

    #[test]
    fn fenced_code_prose_and_blank_lines_are_inert() {
        assert_eq!(run("```\n- x\n```", (6, 6), ListShift::Indent), None);
        assert_eq!(run("- a\nprose", (5, 5), ListShift::Indent), None);
        assert_eq!(run("- a\n\n- b", (4, 4), ListShift::Indent), None);
    }

    #[test]
    fn out_of_range_offsets_clamp() {
        assert_eq!(
            run("- a\n- b", (99, 99), ListShift::Indent),
            Some(("- a\n  - b".to_string(), (9, 9)))
        );
    }
}
