//! Return inside a list or blockquote — the exact mutation the surface should
//! apply when the reader presses ⏎ with a caret inside markup.
//!
//! The web has had this from the beginning, for free: CodeMirror's
//! `insertNewlineContinueMarkup` (`@codemirror/lang-markdown`), bound in
//! `packages/markdown-editor/src/editor-extensions.ts` behind the repo's own
//! `exitQuoteOnEmptyLine` (#1975). No native shell had ANY of it — Return was a
//! plain newline on macOS, iOS, Android and Windows, so a reader working
//! through a checklist on an iPad got a paragraph instead of the next item.
//! This module is the rule, once, in the core (ADR 0012), so the five surfaces
//! cannot disagree about it.
//!
//! # What the reference implementation does
//!
//! CodeMirror resolves nesting through a real CommonMark syntax tree. This
//! crate has no tree — it is a line scanner, by the same choice that made
//! `highlight` and `block_toggle` line scanners — so the context is recovered
//! from the caret's own line prefix plus a bounded scan of its neighbours.
//! That reproduces the library's observable behaviour on what documents
//! actually contain, and the divergences are named below rather than
//! discovered later.
//!
//! Matched deliberately, because these are the behaviours a reader feels:
//!
//! - A **task item continues UNCHECKED**, whatever the item above it was.
//!   CodeMirror spells this `type += match[3].replace(/[xX]/, ' ')`; ⏎ after a
//!   finished task must not pre-tick the next one.
//! - An **ordered item increments**, and the items below it renumber — but only
//!   while they were already sequential, so a list an author numbered
//!   `1. 1. 1.` on purpose is left alone (the library's `renumberList` bails
//!   the same way).
//! - **⏎ on an empty item outdents** rather than inserting anything: the marker
//!   is removed in place and the caret stays on the line. A nested item falls
//!   back to its parent's marker; a top-level one becomes an empty paragraph.
//! - **⏎ on a marker-only quote line clears the line** — the exit gesture
//!   `insertNewlineContinueMarkup` gives lists but never gives quotes, which is
//!   why the web carries `exitQuoteOnEmptyLine` ahead of it (#1975). Both
//!   commands live here now, in that order, so a shell binds ONE call.
//! - **Trailing whitespace before the caret is trimmed**, so `- item   ` + ⏎
//!   does not leave a ragged line behind.
//! - **Fence content is inert** and a non-empty selection is not our business:
//!   both answer `None`, and the surface inserts its ordinary newline.
//!
//! # Deliberate divergences from CodeMirror
//!
//! - **An empty item ALWAYS exits the list.** The library exits on the first
//!   item and on the third onward, but on the SECOND item of a tight list it
//!   takes its "move second item down, making tight two-item list non-tight"
//!   branch instead: it inserts a blank line and keeps the bullet, so escaping
//!   a two-item list costs two presses where every other position costs one.
//!   Nested, that branch emits a separator line containing a single space. The
//!   inconsistency is the defect, so this exits everywhere — and the web binds
//!   [`crate::list_continuation`] ahead of `insertNewlineContinueMarkup` to
//!   inherit that, the layering #1975 already established for the quote exit.
//!   `crates/amicus-editor/tests/vectors.json` is therefore the contract for
//!   all five surfaces, the web included, rather than a mirror of the library.
//! - **Nesting is read from the line, not the tree.** `> - [ ] x` composes
//!   correctly because all three markers are on the caret's line. An item whose
//!   nesting is expressed only by indentation over several lines is recovered
//!   by [`enclosing_item`], which scans upward — enough for a wrapped item's
//!   continuation line, not a general block parse.
//! - **Indented (non-fenced) code blocks are not recognized**, so ⏎ on a
//!   `    - not a list` line continues it as one. That is the whole crate's
//!   position, not this module's: `blocks::fence_states` is the only code-block
//!   authority `segment`, `highlight` and `block_toggle` consult either.
//! - **`indentUnit` is not consulted**, so no tab re-indentation
//!   (`normalizeIndent`). Every editor in the suite is space-indented.

use crate::blocks::{fence_states, line_ranges, FenceState};
use crate::selection::line_at;
use crate::{EditResult, Range};

/// How far [`enclosing_item`] looks upward for the item a wrapped line belongs
/// to. A bound, not a rule: it keeps ⏎ cheap on a large document, and no real
/// list item wraps over more lines than this without restating a marker.
const UPWARD_SCAN_LIMIT: usize = 64;

/// How far [`renumber_following`] looks downward for siblings to renumber.
const DOWNWARD_SCAN_LIMIT: usize = 512;

/// One level of markup on the caret line's prefix — a quote marker or a list
/// marker — in the shape of CodeMirror's `Context`.
#[derive(Clone, Debug)]
struct Level {
    /// Character offset into the line where this level's prefix begins.
    from: usize,
    /// Character offset into the line where this level's content begins.
    to: usize,
    /// Leading whitespace of this level (the library's `spaceBefore`).
    indent: String,
    /// Whitespace between the marker and the content (its `spaceAfter`).
    space: String,
    /// What this level is.
    kind: LevelKind,
}

/// The three things a prefix level can be.
#[derive(Clone, Debug, PartialEq, Eq)]
enum LevelKind {
    /// A `>` blockquote marker.
    Quote,
    /// A bullet item. `body` is the marker as it should be RE-EMITTED — for a
    /// task item that is the bullet plus an *unchecked* box (`- [ ]`), which is
    /// how a continued task loses its tick.
    Bullet { body: String },
    /// An ordered item: its number and its `.` / `)` delimiter.
    Ordered { number: u32, delim: char },
}

impl Level {
    /// Whether this level is a list item (as opposed to a quote).
    fn is_list(&self) -> bool {
        !matches!(self.kind, LevelKind::Quote)
    }

    /// The text that continues this level on a fresh line. `add` is added to an
    /// ordered marker's number (1 for the next item, 0 to restate this one).
    fn marker(&self, add: u32) -> String {
        match &self.kind {
            LevelKind::Quote => format!("{}>{}", self.indent, self.space),
            LevelKind::Bullet { body } => format!("{}{}{}", self.indent, body, self.space),
            LevelKind::Ordered { number, delim } => format!(
                "{}{}{}{}",
                self.indent,
                number.saturating_add(add),
                delim,
                self.space
            ),
        }
    }

    /// The text that occupies this level's width WITHOUT restating its marker —
    /// what an outer level becomes while an inner one continues. A quote keeps
    /// its `>` (dropping it would end the quote); a list level becomes spaces.
    ///
    /// `trailing` carries the level's `spaceAfter`. It is dropped on the LAST
    /// level of a separator line, so the blank line a loose list gets does not
    /// end in stray whitespace (the library's `blank(maxWidth, trailing)`).
    fn blank(&self, trailing: bool) -> String {
        let width = self.to - self.from;
        let space_len = self.space.chars().count();
        match self.kind {
            LevelKind::Quote => {
                let mut out = format!("{}>", self.indent);
                while out.chars().count() + space_len < width {
                    out.push(' ');
                }
                if trailing {
                    out += &self.space;
                }
                out
            }
            _ => " ".repeat(if trailing { width } else { width - space_len }),
        }
    }

    /// The number of an ordered level, or `None` for anything else.
    fn ordered(&self) -> Option<(u32, char)> {
        match self.kind {
            LevelKind::Ordered { number, delim } => Some((number, delim)),
            _ => None,
        }
    }
}

/// See [`crate::list_continuation`].
pub(crate) fn list_continuation(source: &str, range: Range) -> Option<EditResult> {
    let chars: Vec<char> = source.chars().collect();
    let n = chars.len();
    let start = (range.start as usize).min(n);
    let end = (range.end as usize).clamp(start, n);
    // A selection is a replacement, not a continuation — the surface's own
    // newline handling owns it, exactly as the library bails on `!range.empty`.
    if start != end {
        return None;
    }

    let lines = line_ranges(source);
    let fences = fence_states(source);
    let li = line_at(&lines, start);
    // Fence content — and the delimiter lines themselves — are inert.
    if fences[li] != FenceState::Outside {
        return None;
    }

    let (ls, le) = lines[li];
    let line: Vec<char> = chars[ls..le].to_vec();
    let pos = start - ls;

    // The quote exit runs FIRST, ahead of the list continuation, because
    // `insertNewlineContinueMarkup` never exits a blockquote and would chain
    // `> ` lines forever (#1975).
    if let Some(result) = exit_quote_on_empty_line(&chars, ls, le, &line) {
        return Some(result);
    }

    let mut levels = parse_levels(&line);
    // Drop any level that begins AFTER the caret: the reader is standing to its
    // left, so it is not context yet.
    while levels.last().is_some_and(|l| l.from > pos) {
        levels.pop();
    }

    let Some(inner) = levels.last().cloned() else {
        // No markup on this line. It may still be the wrapped tail of an item
        // above, which continues as indentation rather than as a new marker.
        return continue_wrapped_line(&chars, &lines, &fences, li, pos);
    };

    // The caret sits INSIDE the marker, before its trailing space: ⏎ there
    // splits the marker, which is the surface's plain newline, not ours.
    let content_start = inner.to - inner.space.chars().count();
    if content_start > pos {
        return None;
    }

    let after: String = line[inner.to.min(line.len())..].iter().collect();
    if inner.is_list() && after.trim().is_empty() {
        // A nested item states only ITS OWN marker on this line — the parent's
        // is on an earlier one. The library reads the parent off the tree and
        // then applies its marker geometry to the CURRENT line; when this
        // line's own prefix does not carry the parent, that is this lookup.
        let marker_column = inner.from + inner.indent.chars().count();
        let inherited = (levels.len() == 1 && marker_column > 0)
            .then(|| enclosing_level(&chars, &lines, &fences, li, marker_column))
            .flatten();
        return Some(outdent_empty_item(&chars, ls, &levels, inherited, start));
    }

    // A LOOSE list — one whose first two items are separated by a blank line —
    // keeps that spacing, so continuing it does not silently tighten it.
    let loose = inner.is_list() && is_loose_list(&chars, &lines, &fences, li, &inner);
    let separator = loose.then(|| blank_line(&levels));

    Some(continue_levels(
        &chars, ls, &line, &levels, separator, start,
    ))
}

/// ⏎ on a line that is nothing but quote markers ends the quote: the markers
/// go, leaving an empty paragraph for what comes next. The port of the web's
/// `exitQuoteOnEmptyLine` (#1975) — which is why it deletes the line rather
/// than inserting anything.
fn exit_quote_on_empty_line(
    chars: &[char],
    ls: usize,
    le: usize,
    line: &[char],
) -> Option<EditResult> {
    let mut saw_quote = false;
    for &c in line {
        match c {
            '>' => saw_quote = true,
            c if c.is_whitespace() => {}
            _ => return None,
        }
    }
    if !saw_quote {
        return None;
    }
    let mut out: String = chars[..ls].iter().collect();
    out.extend(chars[le..].iter());
    Some(EditResult {
        new_source: out,
        selection: Range::new(ls, ls),
    })
}

/// ⏎ on an empty item removes one level of markup IN PLACE — no newline. A
/// nested item falls back to its parent's marker; the outermost one leaves an
/// empty line. Mirrors the library's "delete a level of markup" branch.
fn outdent_empty_item(
    chars: &[char],
    ls: usize,
    levels: &[Level],
    inherited: Option<Level>,
    caret: usize,
) -> EditResult {
    let inner = &levels[levels.len() - 1];
    let outer = levels
        .len()
        .checked_sub(2)
        .and_then(|i| levels.get(i))
        .or(inherited.as_ref());

    // Delete back to the enclosing level — re-stating its marker if it is a
    // list, or landing just past it if it is a quote — and with nothing
    // enclosing, back to the start of the line.
    let (del_from, insert) = match outer {
        Some(o) if o.is_list() => (ls + o.from, o.marker(1)),
        Some(o) => (ls + o.to, String::new()),
        None => (ls, String::new()),
    };

    let mut out: String = chars[..del_from].iter().collect();
    out.push_str(&insert);
    out.extend(chars[caret..].iter());
    let caret_out = del_from + insert.chars().count();

    // Two different lists can need renumbering here. The item being removed
    // leaves a hole in ITS list, so what follows comes back by one; and if the
    // outdent restated an enclosing ordered marker, that list gains an item.
    // Only one of the two can be the level the following siblings sit at.
    if let Some(o) = outer.filter(|o| o.is_list()) {
        if let Some((number, delim)) = o.ordered() {
            return renumber_following(&out, caret_out, o.from, delim, number + 1, 1);
        }
    } else if let Some((number, delim)) = inner.ordered() {
        return renumber_following(&out, caret_out, inner.from, delim, number + 1, -1);
    }
    EditResult {
        new_source: out,
        selection: Range::new(caret_out, caret_out),
    }
}

/// The ordinary case: insert a newline plus this line's markup, with the
/// innermost marker restated (ordered incremented, task un-ticked) and the
/// outer levels blanked so the alignment holds.
fn continue_levels(
    chars: &[char],
    ls: usize,
    line: &[char],
    levels: &[Level],
    separator: Option<String>,
    caret: usize,
) -> EditResult {
    let last = levels.len() - 1;
    let mut insert = String::new();
    // A loose list's blank separator line comes first, prefixed by whatever
    // outer levels the caret sits under (a quote keeps its `>`).
    if let Some(separator) = separator {
        insert.push_str(&separator);
        insert.push('\n');
    }
    for (i, level) in levels.iter().enumerate() {
        if i == last {
            insert.push_str(&level.marker(1));
        } else {
            insert.push_str(&level.blank(true));
        }
    }

    // Trim the whitespace the caret was sitting behind, so `- item   ` + ⏎
    // leaves `- item`. The library walks back the same way.
    let mut from = caret;
    while from > ls && line[from - ls - 1].is_whitespace() {
        from -= 1;
    }

    let mut out: String = chars[..from].iter().collect();
    out.push('\n');
    out.push_str(&insert);
    out.extend(chars[caret..].iter());
    let caret_out = from + 1 + insert.chars().count();

    let inner = &levels[last];
    if let Some((number, delim)) = inner.ordered() {
        return renumber_following(&out, caret_out, inner.from, delim, number + 1, 1);
    }
    EditResult {
        new_source: out,
        selection: Range::new(caret_out, caret_out),
    }
}

/// ⏎ on the wrapped tail of a list item continues the item's INDENTATION, not a
/// new marker — the library's `continued` case. `None` when the line is not
/// inside an item, which is the ordinary "just insert a newline" answer.
fn continue_wrapped_line(
    chars: &[char],
    lines: &[(usize, usize)],
    fences: &[FenceState],
    li: usize,
    pos: usize,
) -> Option<EditResult> {
    let (ls, le) = lines[li];
    let line: Vec<char> = chars[ls..le].to_vec();
    let indent = line.iter().take_while(|c| c.is_whitespace()).count();
    // An unindented line is a fresh paragraph, whatever sits above it; a caret
    // inside the indentation is to the left of the content and not our business.
    if indent == 0 || pos < indent {
        return None;
    }
    let content_column = enclosing_item(chars, lines, fences, li, indent)?;

    let caret = ls + pos;
    let mut from = caret;
    while from > ls && line[from - ls - 1].is_whitespace() {
        from -= 1;
    }
    let mut out: String = chars[..from].iter().collect();
    out.push('\n');
    out.push_str(&" ".repeat(content_column));
    out.extend(chars[caret..].iter());
    let caret_out = from + 1 + content_column;
    Some(EditResult {
        new_source: out,
        selection: Range::new(caret_out, caret_out),
    })
}

/// The innermost list item ABOVE line `li` whose marker starts strictly left of
/// column `marker_column` — the enclosing item of a nested one whose own line
/// carries no parent marker. Its geometry is the parent line's, which is what
/// the library applies to the current line when it outdents.
fn enclosing_level(
    chars: &[char],
    lines: &[(usize, usize)],
    fences: &[FenceState],
    li: usize,
    marker_column: usize,
) -> Option<Level> {
    scan_up(chars, lines, fences, li, |levels| {
        // A list line whose markers all sit at or right of ours is a SIBLING,
        // not a parent — answering `None` keeps the walk going past it.
        levels
            .iter()
            .rev()
            .find(|l| l.is_list() && l.from + l.indent.chars().count() < marker_column)
            .cloned()
    })
}

/// The content column of the list item that owns the wrapped line `li`, or
/// `None` when no item does.
fn enclosing_item(
    chars: &[char],
    lines: &[(usize, usize)],
    fences: &[FenceState],
    li: usize,
    indent: usize,
) -> Option<usize> {
    scan_up(chars, lines, fences, li, |levels| {
        let item = levels.iter().rev().find(|l| l.is_list())?;
        // The wrapped line must sit at or past the item's content column.
        (indent >= item.to).then_some(item.to)
    })
}

/// Walk upward from line `li`, offering each preceding non-blank line's parsed
/// levels to `pick` until one answers. Stops at fenced code, at two consecutive
/// blank lines, at an unindented line that opens no markup, and at
/// [`UPWARD_SCAN_LIMIT`].
fn scan_up<T>(
    chars: &[char],
    lines: &[(usize, usize)],
    fences: &[FenceState],
    li: usize,
    mut pick: impl FnMut(&[Level]) -> Option<T>,
) -> Option<T> {
    let mut i = li;
    for _ in 0..UPWARD_SCAN_LIMIT {
        i = i.checked_sub(1)?;
        if fences[i] != FenceState::Outside {
            return None;
        }
        let (s, e) = lines[i];
        let text: Vec<char> = chars[s..e].to_vec();
        if text.iter().all(|c| c.is_whitespace()) {
            // One blank line inside an item is a loose list; two end it.
            let (ps, pe) = lines[i.checked_sub(1)?];
            if chars[ps..pe].iter().all(|c| c.is_whitespace()) {
                return None;
            }
            continue;
        }
        let levels = parse_levels(&text);
        if let Some(found) = pick(&levels) {
            return Some(found);
        }
        // An unindented line that opens nothing is a fresh block: the item we
        // were looking for does not exist.
        if levels.is_empty() && text.iter().take_while(|c| c.is_whitespace()).count() == 0 {
            return None;
        }
    }
    None
}

/// The separator line a loose list gets between its items: every level the
/// caret sits under EXCEPT the innermost, the last of them without its trailing
/// space so the line does not end in whitespace. Empty for a top-level list,
/// which is why `- a\n\n- b` continues with a bare blank line. The library's
/// `blankLine`.
fn blank_line(levels: &[Level]) -> String {
    let outer = levels.len().saturating_sub(1);
    levels
        .iter()
        .take(outer)
        .enumerate()
        .map(|(i, level)| level.blank(i + 1 < outer))
        .collect()
}

/// Whether the list holding the caret's item is LOOSE — a blank line separates
/// its first two items. The library reads this off the tree (`nonTightList`);
/// here it is the two topmost siblings and the line between them.
fn is_loose_list(
    chars: &[char],
    lines: &[(usize, usize)],
    fences: &[FenceState],
    li: usize,
    inner: &Level,
) -> bool {
    let blank = |i: usize| {
        let (s, e) = lines[i];
        chars[s..e].iter().all(|c| c.is_whitespace())
    };
    let ordered = inner.ordered().is_some();
    let sibling = |i: usize| {
        let (s, e) = lines[i];
        parse_levels(&chars[s..e])
            .iter()
            .any(|l| l.from == inner.from && l.is_list() && l.ordered().is_some() == ordered)
    };

    // Walk up to the list's first item, then down to its second.
    let mut top = li;
    let mut i = li;
    let mut blanks = 0;
    for _ in 0..UPWARD_SCAN_LIMIT {
        let Some(prev) = i.checked_sub(1) else { break };
        i = prev;
        if fences[i] != FenceState::Outside {
            break;
        }
        if blank(i) {
            blanks += 1;
            if blanks == 2 {
                break;
            }
            continue;
        }
        blanks = 0;
        if sibling(i) {
            top = i;
            continue;
        }
        // Text indented past the marker belongs to an item above; anything else
        // is outside the list.
        let (s, e) = lines[i];
        if chars[s..e].iter().take_while(|c| c.is_whitespace()).count() > inner.from {
            continue;
        }
        break;
    }

    let mut blanks = 0;
    let below = (top + 1)..lines.len().min(top + 1 + DOWNWARD_SCAN_LIMIT);
    for (i, fence) in below.clone().zip(fences[below].iter()) {
        if *fence != FenceState::Outside {
            return false;
        }
        if blank(i) {
            blanks += 1;
            if blanks == 2 {
                return false;
            }
            continue;
        }
        blanks = 0;
        if sibling(i) {
            // The blank line the library looks for sits directly above item two.
            return i > 0 && blank(i - 1);
        }
    }
    false
}

/// Renumber the ordered items below the caret, shifting each by `delta`.
///
/// Only a run that was already sequential is touched: `expect_first` is the
/// number the next sibling must carry, incrementing from there, and the first
/// item that breaks the sequence stops the walk. That leaves a list an author
/// numbered `1. 1. 1.` alone, the way the library's `renumberList` does.
/// A sibling is an ordered marker at column `from` with the same `delim`.
fn renumber_following(
    source: &str,
    caret: usize,
    from: usize,
    delim: char,
    expect_first: u32,
    delta: i64,
) -> EditResult {
    let chars: Vec<char> = source.chars().collect();
    let lines = line_ranges(source);
    let fences = fence_states(source);
    let start_line = line_at(&lines, caret);
    // The content column siblings' own text must clear to count as theirs.
    let mut expect = expect_first;
    let mut blanks = 0;
    // (line index, digits' start offset, digit count, new number).
    let mut edits: Vec<(usize, usize, u32)> = Vec::new();

    for (i, &(s, e)) in lines
        .iter()
        .enumerate()
        .skip(start_line + 1)
        .take(DOWNWARD_SCAN_LIMIT)
    {
        if fences[i] != FenceState::Outside {
            break;
        }
        let text: Vec<char> = chars[s..e].to_vec();
        if text.iter().all(|c| c.is_whitespace()) {
            blanks += 1;
            if blanks == 2 {
                break;
            }
            continue;
        }
        blanks = 0;
        let levels = parse_levels(&text);
        let sibling = levels
            .iter()
            .find(|l| l.from == from && l.ordered().is_some_and(|(_, d)| d == delim));
        let Some(sibling) = sibling else {
            // Text belonging to the item above keeps the walk alive; anything
            // dedented out of the list ends it.
            let line_indent = text.iter().take_while(|c| c.is_whitespace()).count();
            if line_indent > from {
                continue;
            }
            break;
        };
        let Some((number, _)) = sibling.ordered() else {
            break;
        };
        // Already out of sequence before we touched it: the author meant it.
        if number != expect {
            break;
        }
        let renumbered = number as i64 + delta;
        if renumbered < 0 {
            break;
        }
        edits.push((
            s + sibling.from + sibling.indent.chars().count(),
            number.to_string().chars().count(),
            renumbered as u32,
        ));
        expect = expect.saturating_add(1);
    }

    if edits.is_empty() {
        return EditResult {
            new_source: source.to_string(),
            selection: Range::new(caret, caret),
        };
    }

    // Applied in one forward pass: every offset was gathered against `chars`
    // and the edits are in ascending order, so nothing shifts under us.
    let mut out = String::new();
    let mut cursor = 0usize;
    for (digits_from, digits, new_number) in edits {
        out.extend(chars[cursor..digits_from].iter());
        out.push_str(&new_number.to_string());
        cursor = digits_from + digits;
    }
    out.extend(chars[cursor..].iter());

    EditResult {
        new_source: out,
        selection: Range::new(caret, caret),
    }
}

/// Split a line's prefix into its nesting levels, outermost first. Empty for a
/// line that opens no markup — including a thematic break, whose `- - -`
/// spelling would otherwise scan as two nested bullets.
fn parse_levels(line: &[char]) -> Vec<Level> {
    if is_thematic_break(line) {
        return Vec::new();
    }
    let mut levels: Vec<Level> = Vec::new();
    let mut i = 0usize;
    loop {
        let from = i;
        let indent_len = line[i..].iter().take_while(|c| c.is_whitespace()).count();
        let indent: String = line[i..i + indent_len].iter().collect();
        let j = i + indent_len;
        if j >= line.len() {
            break;
        }

        if line[j] == '>' {
            // CommonMark eats ONE optional space after `>`.
            let k = if line.get(j + 1) == Some(&' ') {
                j + 2
            } else {
                j + 1
            };
            levels.push(Level {
                from,
                to: k,
                indent,
                space: line[j + 1..k].iter().collect(),
                kind: LevelKind::Quote,
            });
            i = k;
            continue;
        }

        let Some((kind, marker_end, to)) = parse_list_marker(line, j) else {
            break;
        };
        levels.push(Level {
            from,
            to,
            indent,
            space: line[marker_end..to].iter().collect(),
            kind,
        });
        i = to;
    }
    levels
}

/// A list marker starting at `at`: its kind, where the marker itself ends, and
/// where its trailing whitespace ends. `None` when `at` opens no marker.
///
/// The two shapes are the library's two regexes, asymmetry included: a bullet
/// is `([-+*])( {1,4}\[[ xX]\])?( +)` and so needs at least one following
/// space, while an ordered marker is `\d+([.)])( *)` and does not.
fn parse_list_marker(line: &[char], at: usize) -> Option<(LevelKind, usize, usize)> {
    let c = *line.get(at)?;
    let space_of = |from: usize| {
        line[from.min(line.len())..]
            .iter()
            .take_while(|c| **c == ' ' || **c == '\t')
            .count()
    };

    if c == '-' || c == '+' || c == '*' {
        let after_bullet = at + 1;
        let gap = space_of(after_bullet);
        if gap == 0 {
            return None;
        }
        // A task box turns the bullet into a task item, re-emitted UNCHECKED.
        // The library allows 1–4 spaces between the bullet and the box.
        if gap <= 4 {
            if let Some(box_end) = parse_task_box(line, after_bullet + gap) {
                let trailing = space_of(box_end);
                // A box followed by a space, or the bare box that ends its
                // line (2026-09-11; D-97): both are task items, the
                // second an empty one — so ⏎ on it outdents like `- [ ] `.
                if trailing > 0 || box_end == line.len() {
                    let gap_text: String = line[after_bullet..after_bullet + gap].iter().collect();
                    let space = if trailing > 4 { trailing - 4 } else { trailing };
                    return Some((
                        LevelKind::Bullet {
                            body: format!("{c}{gap_text}[ ]"),
                        },
                        box_end,
                        box_end + space,
                    ));
                }
            }
        }
        let space = if gap > 4 { gap - 4 } else { gap };
        return Some((
            LevelKind::Bullet {
                body: c.to_string(),
            },
            after_bullet,
            after_bullet + space,
        ));
    }

    if c.is_ascii_digit() {
        let digits = line[at..].iter().take_while(|c| c.is_ascii_digit()).count();
        // CommonMark caps an ordered marker at nine digits.
        if digits > 9 {
            return None;
        }
        let delim = *line.get(at + digits)?;
        if delim != '.' && delim != ')' {
            return None;
        }
        let number: u32 = line[at..at + digits]
            .iter()
            .collect::<String>()
            .parse()
            .ok()?;
        let marker_end = at + digits + 1;
        let gap = space_of(marker_end);
        let space = if gap >= 4 { gap - 4 } else { gap };
        return Some((
            LevelKind::Ordered { number, delim },
            marker_end,
            marker_end + space,
        ));
    }

    None
}

/// A `[ ]` / `[x]` / `[X]` task box starting at `at`; the offset just past it.
fn parse_task_box(line: &[char], at: usize) -> Option<usize> {
    if *line.get(at)? != '[' {
        return None;
    }
    let state = *line.get(at + 1)?;
    if state != ' ' && state != 'x' && state != 'X' {
        return None;
    }
    if *line.get(at + 2)? != ']' {
        return None;
    }
    Some(at + 3)
}

/// A thematic break (`---`, `***`, `___`, internal spaces allowed): three or
/// more of ONE character and nothing else. `- - -` is a rule, not a list.
fn is_thematic_break(line: &[char]) -> bool {
    let mut marker: Option<char> = None;
    let mut count = 0;
    for &c in line {
        if c == ' ' || c == '\t' {
            continue;
        }
        if c != '-' && c != '*' && c != '_' {
            return false;
        }
        match marker {
            None => marker = Some(c),
            Some(m) if m == c => {}
            Some(_) => return false,
        }
        count += 1;
    }
    count >= 3
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Run ⏎ with the caret written into `source` as `|`, and render the result
    /// the same way — so a test reads as the before/after a reader would see.
    fn run(source: &str) -> Option<String> {
        let caret = source.find('|').expect("the fixture must mark a caret");
        let caret = source[..caret].chars().count() as u32;
        let text = source.replace('|', "");
        let result = list_continuation(
            &text,
            Range {
                start: caret,
                end: caret,
            },
        )?;
        let at = result.selection.start as usize;
        let chars: Vec<char> = result.new_source.chars().collect();
        let mut out: String = chars[..at].iter().collect();
        out.push('|');
        out.extend(chars[at..].iter());
        Some(out)
    }

    #[test]
    fn a_task_item_continues_unchecked() {
        // The defect the iPad reader hit: ⏎ inside a checklist gave a paragraph.
        assert_eq!(run("- [ ] buy milk|").unwrap(), "- [ ] buy milk\n- [ ] |");
        // …and a FINISHED task must not pre-tick the next one.
        assert_eq!(run("- [x] done|").unwrap(), "- [x] done\n- [ ] |");
        assert_eq!(run("- [X] done|").unwrap(), "- [X] done\n- [ ] |");
    }

    #[test]
    fn a_bullet_continues_with_its_own_marker() {
        assert_eq!(run("- one|").unwrap(), "- one\n- |");
        assert_eq!(run("* one|").unwrap(), "* one\n* |");
        assert_eq!(run("+ one|").unwrap(), "+ one\n+ |");
        // Indentation is part of the marker.
        assert_eq!(run("  - one|").unwrap(), "  - one\n  - |");
    }

    #[test]
    fn an_ordered_item_increments() {
        assert_eq!(run("1. one|").unwrap(), "1. one\n2. |");
        assert_eq!(run("3) three|").unwrap(), "3) three\n4) |");
    }

    #[test]
    fn the_items_below_an_ordered_insertion_renumber() {
        assert_eq!(
            run("1. one|\n2. two\n3. three").unwrap(),
            "1. one\n2. |\n3. two\n4. three"
        );
    }

    #[test]
    fn a_list_numbered_all_ones_on_purpose_is_left_alone() {
        // The library's `renumberList` bails on the first out-of-sequence item,
        // so an author who wrote `1. 1. 1.` keeps it.
        assert_eq!(
            run("1. one|\n1. two\n1. three").unwrap(),
            "1. one\n2. |\n1. two\n1. three"
        );
    }

    #[test]
    fn an_empty_item_outdents_instead_of_continuing() {
        // No newline: the marker is removed in place and the caret stays put.
        assert_eq!(run("- one\n- |").unwrap(), "- one\n|");
        assert_eq!(run("- [ ] |").unwrap(), "|");
        assert_eq!(run("1. |").unwrap(), "|");
        // The bare box ending its line is an empty task item too (D-97).
        assert_eq!(run("- [ ]|").unwrap(), "|");
        assert_eq!(run("- [x]|").unwrap(), "|");
        assert_eq!(run("- a\n- [ ]|").unwrap(), "- a\n|");
    }

    #[test]
    fn an_empty_nested_item_falls_back_to_its_parent() {
        assert_eq!(run("- one\n  - |").unwrap(), "- one\n- |");
    }

    #[test]
    fn an_empty_item_exits_from_the_second_position_too() {
        // The one place this deliberately parts company with CodeMirror, which
        // would answer `- a\n\n- ` here and `> - one\n>\n> - ` below: its
        // "make a tight two-item list non-tight" branch keeps the bullet and
        // inserts a blank line, so leaving a TWO-item list costs two presses
        // where every other position costs one. See the module docs.
        assert_eq!(run("- a\n- |").unwrap(), "- a\n|");
        assert_eq!(
            run("1. one\n2. |\n3. three").unwrap(),
            "1. one\n|\n2. three"
        );
        assert_eq!(run("> - one\n> - |").unwrap(), "> - one\n> |");
        assert_eq!(
            run("- outer\n  - inner\n  - |").unwrap(),
            "- outer\n  - inner\n- |"
        );
    }

    #[test]
    fn a_loose_list_keeps_its_spacing() {
        // `nonTightList`: items already separated by a blank line stay that way.
        assert_eq!(run("- a\n\n- b|").unwrap(), "- a\n\n- b\n\n- |");
        assert_eq!(
            run("- a\n\n  para\n\n- b|").unwrap(),
            "- a\n\n  para\n\n- b\n\n- |"
        );
        // …and a tight one is not loosened.
        assert_eq!(run("- a\n- b|").unwrap(), "- a\n- b\n- |");
    }

    #[test]
    fn removing_an_empty_ordered_item_brings_the_rest_back() {
        assert_eq!(
            run("1. one\n2. |\n3. three").unwrap(),
            "1. one\n|\n2. three"
        );
    }

    #[test]
    fn a_quote_continues_and_a_marker_only_line_ends_it() {
        assert_eq!(run("> quoted|").unwrap(), "> quoted\n> |");
        // `insertNewlineContinueMarkup` never exits a quote; #1975 does.
        assert_eq!(run("> quoted\n> |").unwrap(), "> quoted\n|");
        assert_eq!(run("> a\n>|").unwrap(), "> a\n|");
    }

    #[test]
    fn a_quote_around_a_list_composes() {
        assert_eq!(run("> - [ ] task|").unwrap(), "> - [ ] task\n> - [ ] |");
        assert_eq!(run("> 1. one|").unwrap(), "> 1. one\n> 2. |");
    }

    #[test]
    fn the_caret_splits_the_item_it_sits_in() {
        assert_eq!(run("- one|two").unwrap(), "- one\n- |two");
    }

    #[test]
    fn trailing_whitespace_before_the_caret_is_trimmed() {
        assert_eq!(run("- one   |").unwrap(), "- one\n- |");
    }

    #[test]
    fn a_wrapped_line_continues_the_indentation_not_the_marker() {
        assert_eq!(run("- one\n  wrapped|").unwrap(), "- one\n  wrapped\n  |");
    }

    #[test]
    fn fence_content_is_inert() {
        assert!(run("```\n- not a list|\n```").is_none());
        // The delimiter lines themselves too.
        assert!(run("```|\n- x\n```").is_none());
    }

    #[test]
    fn a_selection_is_not_a_continuation() {
        let source = "- one";
        assert!(list_continuation(source, Range { start: 0, end: 3 }).is_none());
    }

    #[test]
    fn plain_text_is_left_to_the_surface() {
        assert!(run("just a paragraph|").is_none());
        assert!(run("# a heading|").is_none());
        assert!(run("|").is_none());
    }

    #[test]
    fn a_thematic_break_is_not_a_nested_bullet_list() {
        assert!(run("- - -|").is_none());
        assert!(run("---|").is_none());
        assert!(run("***|").is_none());
    }

    #[test]
    fn a_caret_inside_the_marker_falls_through() {
        // The library's guard is `inner.to - spaceAfter.length > pos`, so it
        // fires only STRICTLY left of the marker's trailing space.
        assert!(run("1|. one").is_none());
        assert!(run("  |- one").is_none());
        // Right after the bullet is the boundary, not inside: the library
        // continues there (and leaves the bare `-` behind, spacing and all).
        assert_eq!(run("-| one").unwrap(), "-\n- | one");
    }

    #[test]
    fn a_dash_with_no_following_space_is_not_a_list() {
        assert!(run("-|").is_none());
        assert!(run("-no space|").is_none());
    }

    #[test]
    fn out_of_range_offsets_clamp() {
        let r = list_continuation("- one", Range { start: 99, end: 99 });
        assert_eq!(r.unwrap().new_source, "- one\n- ");
    }

    #[test]
    fn multi_byte_text_keeps_character_offsets() {
        // The crate's offsets are CHARACTERS; an emoji must not shift them.
        assert_eq!(run("- 🎉 party|").unwrap(), "- 🎉 party\n- |");
    }
}
