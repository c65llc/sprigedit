//! Footnotes — the one construct where **two distant parts of one document
//! refer to each other** (design 014 · 2), and the only thing in this crate
//! that needs a whole-document view to project a single block.
//!
//! The rule that shapes the module: **a footnote's number is a projection, not
//! a fact about the file.** `[^method]` stays `[^method]` in the bytes; the `2`
//! a reader sees is this module's opinion, recomputed from document order every
//! time the document changes. That is what lets Edit render, follow and author
//! footnotes without ever renumbering, reordering, deduplicating or tidying the
//! definition block — each of which would rewrite bytes the author did not
//! touch, and get the feature reverted under ADR 0014.
//!
//! Ordinals come from **first reference** order rather than definition order,
//! because that is the order a reader meets them in. A definition nothing
//! references gets no ordinal at all: it keeps its place and takes a dash.

use crate::{FootnoteIndex, Range};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// One `[^label]` reference in the prose.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct FootnoteReference {
    /// The author's label, without `[^` and `]`.
    pub label: String,
    /// The whole `[^label]` token's span in the document.
    pub range: Range,
    /// 1-based ordinal in document order.
    pub ordinal: u32,
}

/// One `[^label]: …` definition at the foot of the document.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct FootnoteDefinition {
    /// The author's label, without `[^` and `]:`.
    pub label: String,
    /// The `[^label]:` marker's span, including the space after the colon.
    pub marker: Range,
    /// The definition's whole span: the marker line plus any indented
    /// continuation lines that belong to it.
    pub range: Range,
    /// The note's text, marker excluded — what the peek shows and edits.
    pub text: String,
    /// This note's ordinal, or `0` when nothing references it.
    pub ordinal: u32,
}

/// Every label in the order its first **reference** appears.
pub(crate) fn labels_in_document_order(source: &str) -> Vec<String> {
    index(source).labels
}

/// Every reference in the document, with its resolved ordinal.
pub fn references(source: &str) -> Vec<FootnoteReference> {
    index(source).references
}

/// Every definition, in the order the file states them — never sorted.
pub fn definitions(source: &str) -> Vec<FootnoteDefinition> {
    index(source).definitions
}

/// Build the whole footnote index from one source decode and one reference
/// walk. A hash index makes duplicate detection and ordinal lookup O(1)
/// average rather than searching the growing label vector for every token.
pub(crate) fn index(source: &str) -> FootnoteIndex {
    let chars: Vec<char> = source.chars().collect();
    let lines = line_ranges(&chars);
    let mut labels = Vec::new();
    let mut ordinals: HashMap<String, u32> = HashMap::new();
    let mut references = Vec::new();
    let mut definition_starts = Vec::new();

    for (i, &(ls, le)) in lines.iter().enumerate() {
        let line = &chars[ls..le];
        let definition = definition_marker(line);
        let from = definition.as_ref().map_or(0, |(_, end)| *end);
        if let Some((label, marker_end)) = definition {
            definition_starts.push((i, label, marker_end));
        }

        let mut cursor = from;
        while cursor < line.len() {
            if let Some((label, end)) = reference_at(line, cursor) {
                let ordinal = match ordinals.get(&label) {
                    Some(value) => *value,
                    None => {
                        let value = labels.len() as u32 + 1;
                        labels.push(label.clone());
                        ordinals.insert(label.clone(), value);
                        value
                    }
                };
                references.push(FootnoteReference {
                    label,
                    range: Range::new(ls + cursor, ls + end),
                    ordinal,
                });
                cursor = end;
            } else {
                cursor += 1;
            }
        }
    }

    let mut definitions = Vec::with_capacity(definition_starts.len());
    for (i, label, marker_end) in definition_starts {
        let (ls, _) = lines[i];
        // Continuation lines: indented, non-blank, and not themselves a
        // definition. A note may run to several lines and all of them are its.
        let mut last = i;
        for (j, &(cs, ce)) in lines.iter().enumerate().skip(i + 1) {
            let l = &chars[cs..ce];
            let indented = l.first().is_some_and(|c| *c == ' ' || *c == '\t');
            if !indented || l.iter().all(|c| c.is_whitespace()) {
                break;
            }
            last = j;
        }
        let end = lines[last].1;
        let text: String = chars[ls + marker_end..end].iter().collect();
        definitions.push(FootnoteDefinition {
            ordinal: ordinals.get(&label).copied().unwrap_or(0),
            label,
            marker: Range::new(ls, ls + marker_end),
            range: Range::new(ls, end),
            text,
        });
    }

    FootnoteIndex {
        labels,
        references,
        definitions,
    }
}

fn line_ranges(chars: &[char]) -> Vec<(usize, usize)> {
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
}

/// A `[^label]` reference starting at `i`, returning the label and the position
/// just past the closing `]`.
///
/// A label may not be empty, may not contain whitespace or a bracket, and may
/// not be followed by a `:` — that is a definition, not a reference.
pub(crate) fn reference_at(line: &[char], i: usize) -> Option<(String, usize)> {
    if line.get(i) != Some(&'[') || line.get(i + 1) != Some(&'^') {
        return None;
    }
    let close = (i + 2..line.len()).find(|&k| line[k] == ']')?;
    let body = &line[i + 2..close];
    if body.is_empty()
        || body
            .iter()
            .any(|c| c.is_whitespace() || *c == '[' || *c == ']')
    {
        return None;
    }
    if line.get(close + 1) == Some(&':') {
        return None;
    }
    Some((body.iter().collect(), close + 1))
}

/// A `[^label]:` opening a definition line, returning the label and the
/// position just past the colon **and its following space** — the whole marker,
/// so concealing it leaves no ragged half-line.
pub(crate) fn definition_marker(line: &[char]) -> Option<(String, usize)> {
    if line.first() != Some(&'[') || line.get(1) != Some(&'^') {
        return None;
    }
    let close = (2..line.len()).find(|&k| line[k] == ']')?;
    if line.get(close + 1) != Some(&':') {
        return None;
    }
    let body = &line[2..close];
    if body.is_empty()
        || body
            .iter()
            .any(|c| c.is_whitespace() || *c == '[' || *c == ']')
    {
        return None;
    }
    let mut end = close + 2;
    if line.get(end) == Some(&' ') {
        end += 1;
    }
    Some((body.iter().collect(), end))
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOC: &str = "# Tern counts\n\nCounts are from the north transect only[^north], walked at\nfirst light. The method has not changed since 2019[^method].\nThe north figure again[^north].\n\n[^method]: Fixed-route, fixed-start, no playback.\n[^north]: The south transect was closed for the nesting\n    survey. **Both** counts are single-observer.\n[^stale]: An older note, left in the file.\n";

    #[test]
    fn ordinals_follow_first_reference_not_definition_order() {
        // `north` is referenced first but DEFINED second. A reader meets the
        // notes in reference order, so that is the order they are numbered in —
        // and the file's own definition order is left exactly as written.
        assert_eq!(labels_in_document_order(DOC), ["north", "method"]);
    }

    #[test]
    fn one_note_referenced_twice_keeps_one_ordinal() {
        let refs = references(DOC);
        let north: Vec<u32> = refs
            .iter()
            .filter(|r| r.label == "north")
            .map(|r| r.ordinal)
            .collect();
        assert_eq!(north, [1, 1], "no duplication, no renaming");
    }

    #[test]
    fn a_note_nobody_references_gets_no_number() {
        let defs = definitions(DOC);
        let stale = defs.iter().find(|d| d.label == "stale").unwrap();
        assert_eq!(
            stale.ordinal, 0,
            "Edit does not tidy the foot of a document"
        );
        assert_eq!(
            defs.len(),
            3,
            "and it stays exactly where the author left it"
        );
    }

    #[test]
    fn a_definition_owns_its_indented_continuation_lines() {
        let defs = definitions(DOC);
        let north = defs.iter().find(|d| d.label == "north").unwrap();
        assert!(
            north.text.contains("single-observer"),
            "the peek must show the whole note, not its first line: {:?}",
            north.text
        );
    }

    #[test]
    fn a_definitions_own_label_is_not_a_reference_to_itself() {
        // Otherwise every note would reference itself and the ordinals would be
        // definition order wearing a disguise.
        assert_eq!(
            labels_in_document_order("[^a]: text\n"),
            Vec::<String>::new()
        );
    }

    #[test]
    fn a_reference_with_no_note_still_gets_an_ordinal() {
        // Present, not broken: the surface tints it warn and offers to write
        // the note. Dropping it from the numbering would renumber the notes
        // that DO exist every time an author typed a reference first.
        let refs = references("text[^ghost].\n");
        assert_eq!(refs[0].ordinal, 1);
        assert!(definitions("text[^ghost].\n").is_empty());
    }

    #[test]
    fn brackets_that_are_not_footnotes_are_left_alone() {
        assert!(reference_at(&"[link]".chars().collect::<Vec<_>>(), 0).is_none());
        assert!(reference_at(&"[^ two]".chars().collect::<Vec<_>>(), 0).is_none());
        assert!(reference_at(&"[^]".chars().collect::<Vec<_>>(), 0).is_none());
    }
}
