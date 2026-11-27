//! Document-scoped undo history (#2078).
//!
//! The engine-level answer to "undo history must survive block traversal":
//! a shell feeds every SOURCE-document mutation through a [`DocumentHistory`]
//! and drives undo/redo against it, instead of relying on a platform text
//! view's storage-level undo — which goes stale (and today is cleared) the
//! moment the projection re-renders a block. History records are source
//! splices, so they stay valid across traversal, settle, re-projection, and
//! mode changes; the projection is rebuilt from the restored source.
//!
//! ## Shape
//! One undo **group** is one coalesced splice `{start, inserted_len, removed}`
//! over the current text — the classic text-editor representation. Typing
//! appends grow the group in place; backspace runs grow it leftward; an IME
//! step that rewrites the group's own tail stays in the group. Anything else
//! (a caret jump, a command, whitespace starting a new word) starts a new
//! group, giving word-granular undo.
//!
//! ## Units
//! The API speaks **UTF-16 code units** — the native unit of the Apple shells
//! (`NSString`) and the web (`String`), mirroring `source_utf16` on the rich
//! projection. Internally the text is UTF-8; ranges convert at the seam.
//!
//! ## Ownership
//! The history owns a copy of the document text and keeps it in lockstep by
//! applying every recorded splice. `text_len_utf16` returns after every
//! mutation so a shell can cheaply assert lockstep with its own canonical
//! source and fail safe (reset) on drift instead of corrupting.

/// One coalesced undo group: the inserted span currently occupying
/// `[start, start + inserted_len)` (UTF-16) replaced `removed`.
#[derive(Clone, PartialEq, Eq, Debug)]
struct Group {
    start_utf16: u32,
    inserted_len_utf16: u32,
    removed: String,
    /// Whether the group is still open for coalescing (closed once undone or
    /// once a newer group starts).
    open: bool,
}

/// What [`DocumentHistory::record_splice`] did with the edit.
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct RecordOutcome {
    /// True when the edit coalesced into the open group; false when it started
    /// a new one (the shell registers one native undo action per new group).
    pub merged: bool,
    /// Undo groups now on the stack.
    pub undo_groups: u32,
    /// The document's UTF-16 length after the edit — the lockstep check.
    pub text_len_utf16: u32,
}

/// The result of an undo/redo step: where the selection should land, in
/// UTF-16 code units of the post-step text. The shell reads the new text via
/// [`DocumentHistory::text`].
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct HistoryStep {
    /// Where the selection lands after the step (UTF-16, post-step text).
    pub selection_start_utf16: u32,
    /// Selection length — 0 for the collapsed caret every step produces today.
    pub selection_len_utf16: u32,
    /// The document's UTF-16 length after the step — the lockstep check.
    pub text_len_utf16: u32,
}

/// Groups kept before the oldest is dropped — matches a generous
/// `NSUndoManager.levelsOfUndo`.
const MAX_GROUPS: usize = 200;

/// Document-scoped undo/redo over source-text splices. See module docs.
#[derive(Default, Debug)]
pub struct DocumentHistory {
    text: String,
    undo: Vec<Group>,
    redo: Vec<Group>,
}

impl DocumentHistory {
    /// Open a history over the document's current source.
    pub fn new(text: &str) -> Self {
        Self {
            text: text.to_owned(),
            undo: Vec::new(),
            redo: Vec::new(),
        }
    }

    /// Reset to a fresh baseline (document load, mode switch): text replaced,
    /// both stacks cleared.
    pub fn reset(&mut self, text: &str) {
        self.text = text.to_owned();
        self.undo.clear();
        self.redo.clear();
    }

    /// The current document text (the shell's restore source after a step).
    pub fn text(&self) -> &str {
        &self.text
    }

    /// Whether an undo group is available.
    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }

    /// Whether a redo group is available.
    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    /// Undo groups currently on the stack.
    pub fn undo_groups(&self) -> u32 {
        self.undo.len() as u32
    }

    /// Record a user splice: `[start, start+len)` (UTF-16) replaced by
    /// `insert`. Applies it to the owned text, coalesces typing-shaped edits
    /// into the open group, and clears the redo stack.
    pub fn record_splice(
        &mut self,
        start_utf16: u32,
        len_utf16: u32,
        insert: &str,
    ) -> RecordOutcome {
        let (start, len) = clamp_utf16_range(&self.text, start_utf16, len_utf16);
        let removed = slice_utf16(&self.text, start, len).to_owned();
        let insert_len = utf16_len(insert) as u32;
        self.apply(start, len, insert);
        self.redo.clear();

        let merged = self.try_merge(start, len, &removed, insert, insert_len);
        if !merged {
            self.close_open_group();
            let open = coalescible_insert(insert, len) || coalescible_delete(insert, len);
            self.undo.push(Group {
                start_utf16: start,
                inserted_len_utf16: insert_len,
                removed,
                open,
            });
            if self.undo.len() > MAX_GROUPS {
                self.undo.remove(0);
            }
        }
        RecordOutcome {
            merged,
            undo_groups: self.undo.len() as u32,
            text_len_utf16: utf16_len(&self.text) as u32,
        }
    }

    /// Record a whole-document replacement (format command, checkbox toggle,
    /// table edit, image insert): diffed to its minimal splice via common
    /// prefix/suffix, recorded as its own (never-coalescing) group.
    pub fn record_replace_all(&mut self, new_text: &str) -> RecordOutcome {
        let (start, old_len, new_slice) = diff_splice(&self.text, new_text);
        let removed = slice_utf16(&self.text, start, old_len).to_owned();
        let inserted_len = utf16_len(new_slice) as u32;
        self.text = new_text.to_owned();
        self.redo.clear();
        self.close_open_group();
        self.undo.push(Group {
            start_utf16: start,
            inserted_len_utf16: inserted_len,
            removed,
            open: false,
        });
        if self.undo.len() > MAX_GROUPS {
            self.undo.remove(0);
        }
        RecordOutcome {
            merged: false,
            undo_groups: self.undo.len() as u32,
            text_len_utf16: utf16_len(&self.text) as u32,
        }
    }

    /// Undo the newest group: splice its `removed` text back over its inserted
    /// span, move the inverse to the redo stack, land the selection at the end
    /// of the restored text.
    pub fn undo(&mut self) -> Option<HistoryStep> {
        let group = self.undo.pop()?;
        let removed_len = utf16_len(&group.removed) as u32;
        let reinserted =
            slice_utf16(&self.text, group.start_utf16, group.inserted_len_utf16).to_owned();
        self.apply(group.start_utf16, group.inserted_len_utf16, &group.removed);
        self.redo.push(Group {
            start_utf16: group.start_utf16,
            inserted_len_utf16: removed_len,
            removed: reinserted,
            open: false,
        });
        Some(HistoryStep {
            selection_start_utf16: group.start_utf16 + removed_len,
            selection_len_utf16: 0,
            text_len_utf16: utf16_len(&self.text) as u32,
        })
    }

    /// Redo the newest undone group — the exact inverse of [`Self::undo`].
    pub fn redo(&mut self) -> Option<HistoryStep> {
        let group = self.redo.pop()?;
        let removed_len = utf16_len(&group.removed) as u32;
        let reinserted =
            slice_utf16(&self.text, group.start_utf16, group.inserted_len_utf16).to_owned();
        self.apply(group.start_utf16, group.inserted_len_utf16, &group.removed);
        self.undo.push(Group {
            start_utf16: group.start_utf16,
            inserted_len_utf16: removed_len,
            removed: reinserted,
            open: false,
        });
        Some(HistoryStep {
            selection_start_utf16: group.start_utf16 + removed_len,
            selection_len_utf16: 0,
            text_len_utf16: utf16_len(&self.text) as u32,
        })
    }

    // MARK: internals

    /// Apply a UTF-16 splice to the owned text.
    fn apply(&mut self, start_utf16: u32, len_utf16: u32, insert: &str) {
        let (bs, be) = utf16_range_to_byte_range(&self.text, start_utf16, len_utf16);
        self.text.replace_range(bs..be, insert);
    }

    /// Coalesce a typing-shaped edit into the open group. Rules:
    /// - pure insertion appended exactly at the group's inserted end, not
    ///   starting a new word (no leading whitespace/newline);
    /// - a replacement fully inside the group's own inserted span (IME steps
    ///   rewriting the composition);
    /// - a pure deletion whose end abuts the group's inserted end and stays
    ///   inside the inserted span (backspacing over just-typed text).
    fn try_merge(
        &mut self,
        start: u32,
        len: u32,
        removed: &str,
        insert: &str,
        insert_len: u32,
    ) -> bool {
        let Some(group) = self.undo.last_mut() else {
            return false;
        };
        if !group.open {
            return false;
        }
        let g_start = group.start_utf16;
        let g_end = group.start_utf16 + group.inserted_len_utf16;

        // Appended typing.
        if len == 0 && start == g_end && coalescible_insert(insert, len) {
            group.inserted_len_utf16 += insert_len;
            return true;
        }
        // A deletion run over pre-existing text: backspace grows the group
        // leftward, forward-delete eats rightward. Only for pure-deletion
        // groups — a typing group's deletions are handled below.
        if insert.is_empty() && len > 0 && group.inserted_len_utf16 == 0 {
            if start + len == g_start {
                group.start_utf16 = start;
                group.removed = format!("{removed}{}", group.removed);
                return true;
            }
            if start == g_start {
                group.removed.push_str(removed);
                return true;
            }
        }
        // A REPLACEMENT of the group's own inserted tail (an IME step
        // rewriting the composition, or backspace over just-typed text).
        // `removed` came out of the inserted span, so the group's `removed`
        // (the pre-group text) is untouched. Pure insertions never take this
        // path — the appended-typing case above owns them (and its
        // whitespace policy decides the group break).
        if len > 0 && start >= g_start && start + len == g_end {
            let _ = removed; // came from the inserted span; nothing to keep
            group.inserted_len_utf16 = group.inserted_len_utf16 - len + insert_len;
            if group.inserted_len_utf16 == 0 && group.removed.is_empty() {
                // The group cancelled itself out — drop it.
                self.undo.pop();
            }
            return true;
        }
        false
    }

    fn close_open_group(&mut self) {
        if let Some(g) = self.undo.last_mut() {
            g.open = false;
        }
    }
}

/// Whether an insertion may open/extend a coalescing group: single
/// keystrokes (incl. a surrogate pair) that don't start whitespace —
/// whitespace commits the word, giving classic word-granular undo.
fn coalescible_insert(insert: &str, removed_len: u32) -> bool {
    if removed_len > 0 {
        return false;
    }
    match insert.chars().next() {
        Some(c) if !c.is_whitespace() => utf16_len(insert) <= 2,
        _ => false,
    }
}

/// Whether a deletion may open a coalescing run: a keystroke-sized pure
/// deletion (backspace / forward-delete).
fn coalescible_delete(insert: &str, removed_len: u32) -> bool {
    insert.is_empty() && removed_len > 0 && removed_len <= 2
}

/// UTF-16 length of a str.
fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Clamp a UTF-16 range to the text, snapping interior surrogate positions
/// outward so the byte conversion never splits a scalar.
fn clamp_utf16_range(text: &str, start: u32, len: u32) -> (u32, u32) {
    let total = utf16_len(text) as u32;
    let s = start.min(total);
    let l = len.min(total - s);
    (s, l)
}

/// Convert a UTF-16 range to a byte range over `text`. A position landing
/// inside a surrogate pair snaps RIGHT to the next scalar boundary — a scalar
/// is never split, and any resulting drift from the shell's own splice is
/// caught by the `text_len_utf16` lockstep check (the shell resets on
/// mismatch rather than corrupting).
fn utf16_range_to_byte_range(text: &str, start_utf16: u32, len_utf16: u32) -> (usize, usize) {
    let start = start_utf16 as usize;
    let end = start + len_utf16 as usize;
    let mut u16_pos = 0usize;
    let mut byte_start = None;
    let mut byte_end = None;
    for (bi, ch) in text.char_indices() {
        if byte_start.is_none() && u16_pos >= start {
            byte_start = Some(bi);
        }
        if byte_end.is_none() && u16_pos >= end {
            byte_end = Some(bi);
            break;
        }
        u16_pos += ch.len_utf16();
    }
    let bs = byte_start.unwrap_or(text.len());
    let be = byte_end.unwrap_or(text.len());
    (bs, be.max(bs))
}

/// Slice `text` by a UTF-16 range.
fn slice_utf16(text: &str, start_utf16: u32, len_utf16: u32) -> &str {
    let (bs, be) = utf16_range_to_byte_range(text, start_utf16, len_utf16);
    &text[bs..be]
}

/// Minimal splice turning `old` into `new`: trim the common prefix and suffix
/// (on scalar boundaries) and return `(start_utf16, old_len_utf16, new_slice)`.
fn diff_splice<'n>(old: &str, new: &'n str) -> (u32, u32, &'n str) {
    let old_b = old.as_bytes();
    let new_b = new.as_bytes();
    let mut p = 0;
    let max_p = old_b.len().min(new_b.len());
    while p < max_p && old_b[p] == new_b[p] {
        p += 1;
    }
    while p > 0 && (!old.is_char_boundary(p) || !new.is_char_boundary(p)) {
        p -= 1;
    }
    let mut s = 0;
    let max_s = old_b.len().min(new_b.len()) - p;
    while s < max_s && old_b[old_b.len() - 1 - s] == new_b[new_b.len() - 1 - s] {
        s += 1;
    }
    while s > 0
        && (!old.is_char_boundary(old_b.len() - s) || !new.is_char_boundary(new_b.len() - s))
    {
        s -= 1;
    }
    let start_utf16 = utf16_len(&old[..p]) as u32;
    let old_len_utf16 = utf16_len(&old[p..old_b.len() - s]) as u32;
    (start_utf16, old_len_utf16, &new[p..new_b.len() - s])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typing_coalesces_into_one_group() {
        let mut h = DocumentHistory::new("");
        for (i, ch) in ["h", "e", "y"].iter().enumerate() {
            let out = h.record_splice(i as u32, 0, ch);
            assert_eq!(out.merged, i > 0);
        }
        assert_eq!(h.text(), "hey");
        assert_eq!(h.undo_groups(), 1);
        let step = h.undo().unwrap();
        assert_eq!(h.text(), "");
        assert_eq!(step.selection_start_utf16, 0);
    }

    #[test]
    fn whitespace_breaks_groups() {
        let mut h = DocumentHistory::new("");
        h.record_splice(0, 0, "h");
        h.record_splice(1, 0, "i");
        h.record_splice(2, 0, " ");
        h.record_splice(3, 0, "y");
        h.record_splice(4, 0, "o");
        assert_eq!(h.text(), "hi yo");
        assert_eq!(h.undo_groups(), 3); // "hi", " ", "yo"
        h.undo();
        assert_eq!(h.text(), "hi ");
        h.undo();
        assert_eq!(h.text(), "hi");
        h.undo();
        assert_eq!(h.text(), "");
        assert!(!h.can_undo());
    }

    #[test]
    fn backspace_over_typed_text_merges() {
        let mut h = DocumentHistory::new("");
        h.record_splice(0, 0, "a");
        h.record_splice(1, 0, "b");
        let out = h.record_splice(1, 1, ""); // backspace the b
        assert!(out.merged);
        assert_eq!(h.text(), "a");
        assert_eq!(h.undo_groups(), 1);
        h.undo();
        assert_eq!(h.text(), "");
    }

    #[test]
    fn group_cancelling_itself_disappears() {
        let mut h = DocumentHistory::new("base");
        h.record_splice(4, 0, "x");
        let out = h.record_splice(4, 1, "");
        assert!(out.merged);
        assert_eq!(h.text(), "base");
        assert_eq!(h.undo_groups(), 0);
        assert!(!h.can_undo());
    }

    #[test]
    fn undo_redo_round_trip() {
        let mut h = DocumentHistory::new("hello world");
        h.record_splice(5, 0, ","); // "hello, world"
        h.record_splice(6, 6, ""); // "hello," — deleted " world" (own group: removal)
        assert_eq!(h.text(), "hello,");
        h.undo();
        assert_eq!(h.text(), "hello, world");
        h.undo();
        assert_eq!(h.text(), "hello world");
        assert!(!h.can_undo());
        h.redo();
        assert_eq!(h.text(), "hello, world");
        h.redo();
        assert_eq!(h.text(), "hello,");
        assert!(!h.can_redo());
    }

    #[test]
    fn new_edit_clears_redo() {
        let mut h = DocumentHistory::new("");
        h.record_splice(0, 0, "a");
        h.undo();
        assert!(h.can_redo());
        h.record_splice(0, 0, "b");
        assert!(!h.can_redo());
        assert_eq!(h.text(), "b");
    }

    #[test]
    fn replace_all_diffs_to_minimal_splice() {
        let mut h = DocumentHistory::new("- [ ] task\ntail");
        let out = h.record_replace_all("- [x] task\ntail");
        assert!(!out.merged);
        assert_eq!(h.text(), "- [x] task\ntail");
        let step = h.undo().unwrap();
        assert_eq!(h.text(), "- [ ] task\ntail");
        // Selection lands at the end of the restored slice.
        assert_eq!(step.selection_start_utf16, 4);
        h.redo();
        assert_eq!(h.text(), "- [x] task\ntail");
    }

    #[test]
    fn surrogate_pairs_stay_intact() {
        let mut h = DocumentHistory::new("");
        h.record_splice(0, 0, "🙂"); // 2 UTF-16 units
        let out = h.record_splice(2, 0, "🙂");
        assert!(out.merged); // surrogate pair counts as one keystroke
        assert_eq!(h.text(), "🙂🙂");
        h.undo();
        assert_eq!(h.text(), "");
        h.redo();
        assert_eq!(h.text(), "🙂🙂");
        // A mid-surrogate range snaps right and degrades to a no-op splice —
        // the scalar is never split.
        let mut h2 = DocumentHistory::new("🙂");
        h2.record_splice(1, 1, "");
        assert_eq!(h2.text(), "🙂");
    }

    #[test]
    fn cross_block_spanning_edit_is_one_group() {
        let mut h = DocumentHistory::new("# A\n\npara one\n\npara two");
        // A paste replacing from inside "one" through "two" (spanning blocks).
        h.record_splice(10, 13, "REPLACED");
        assert_eq!(h.undo_groups(), 1);
        h.undo();
        assert_eq!(h.text(), "# A\n\npara one\n\npara two");
    }

    #[test]
    fn cap_drops_oldest() {
        let mut h = DocumentHistory::new("");
        for i in 0..(MAX_GROUPS + 10) {
            // Alternate whitespace to force a new group each time.
            h.record_splice(
                h.text().encode_utf16().count() as u32,
                0,
                if i % 2 == 0 { "a" } else { " " },
            );
        }
        assert!(h.undo_groups() as usize <= MAX_GROUPS);
    }

    #[test]
    fn reset_clears_everything() {
        let mut h = DocumentHistory::new("x");
        h.record_splice(1, 0, "y");
        h.reset("fresh");
        assert_eq!(h.text(), "fresh");
        assert!(!h.can_undo() && !h.can_redo());
    }
}
