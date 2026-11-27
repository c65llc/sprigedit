//! Insertion templates: the Insert-menu commands with NO core toggle — link,
//! image, GFM table skeleton, thematic break (#1018) and the footnote pair
//! (design 014 · 2). These are
//! pure string splices that USED to be hand-ported on both surfaces (the web's
//! `floating-toolbar-dispatch.ts` / `editor-extensions.ts` and the native
//! `FormatCommandEngine.swift`); they now live here once, so web ↔ native splice
//! byte-identical text and land the post-insert selection on the same glyph.
//!
//! Each returns an [`EditResult`] (full new source + the selection to land on),
//! exactly like [`crate::toggle_inline`]. The two surfaces convert offsets at the
//! boundary (char ↔ UTF-16) and apply the minimal splice — the same plumbing
//! every other command rides.
//!
//! ## What is NOT decided here (stays surface-side, by design)
//! Routing a `Link` command issued WHILE the caret is already inside a link —
//! the web opens its URL-edit popover, native no-ops — is a UX decision driven
//! by [`crate::selection_context`]'s `in_link`, not template arithmetic. The
//! caller checks `in_link` first and only reaches [`insert_template`] for the
//! pure-wrap case. A `Link`/`Image` template that can't apply (empty link
//! selection, or a multi-line selection — a link/image can't span lines) returns
//! the source UNCHANGED (`new_source == source`), the no-op sentinel both
//! surfaces already test (`changed = new_source != source`).

use crate::{EditResult, Range};

/// The placeholder URL a link/image wrap inserts (and selects, ready to type
/// over). Matches the web's `LINK_URL_PLACEHOLDER` / Swift `urlPlaceholder`.
const URL_PLACEHOLDER: &str = "url";

/// The placeholder alt text a caret image insertion selects. Matches the web's
/// `IMAGE_ALT_PLACEHOLDER` / Swift `altPlaceholder`.
const ALT_PLACEHOLDER: &str = "alt";

/// The first header-cell label of [`TABLE_SKELETON`] — the table insertion lands
/// the selection on it, ready to type over.
const TABLE_LABEL: &str = "Column";

/// The GFM table skeleton spliced by an `InsertTemplate::Table` command — the
/// web's `TABLE_SKELETON`, verbatim.
const TABLE_SKELETON: &str = "| Column | Column |\n| --- | --- |\n| Cell | Cell |";

/// Which insertion template a surface is requesting (the commands with no core
/// toggle). Inline marks / block toggles go through [`crate::toggle_inline`]
/// / [`crate::toggle_block`] instead.
#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum InsertTemplate {
    /// Wrap the selection as `[text](url)` with the placeholder URL selected.
    Link,
    /// Wrap the selection as `![alt](url)` (or insert the full template at a
    /// caret) with a placeholder selected.
    Image,
    /// Insert a GFM table skeleton on its own block, first header label selected.
    Table,
    /// Insert a `---` thematic break on its own block, caret after it.
    HorizontalRule,
    /// Write a footnote: a `[^n]` reference at the caret AND the `[^n]: ` line
    /// that answers it, as ONE edit, with the caret landing in the note.
    ///
    /// This is the only template that touches two places in the document, and
    /// it has to: a reference with no definition is a broken footnote, so
    /// producing one and leaving the author to go find the foot of the file is
    /// producing a defect and calling it a feature. One splice also means ⌘Z
    /// takes the whole thing back — two would leave an orphan behind.
    Footnote,
    /// A display-math block (design 037 · 9, the touch bar's Insert row):
    /// `$$` on its own lines with the LaTeX between them — the dollar
    /// spelling the outline already reads (`analysis::is_dollar_math`). A
    /// selection becomes the body and stays selected, ready to be replaced
    /// or kept; a caret opens an empty body with the caret in it.
    MathBlock,
}

/// Splice the requested insertion `template` into `source` at `range`, returning
/// the new source and the selection to land on (#1018). The single source of
/// truth for these templates — web + native both call this rather than
/// re-implementing the splice. Out-of-range offsets clamp; never errors.
///
/// A `Link`/`Image` that can't apply (empty link selection, or a multi-line
/// selection) returns `source` unchanged — the no-op sentinel both surfaces test.
pub fn insert_template(source: &str, range: Range, template: InsertTemplate) -> EditResult {
    let chars: Vec<char> = source.chars().collect();
    let n = chars.len();
    let start = (range.start as usize).min(n);
    let end = (range.end as usize).clamp(start, n);
    match template {
        InsertTemplate::Link => link(&chars, start, end),
        InsertTemplate::Image => image(&chars, start, end),
        InsertTemplate::Table => {
            block_insertion(&chars, start, end, TABLE_SKELETON, Some(TABLE_LABEL))
        }
        InsertTemplate::HorizontalRule => block_insertion(&chars, start, end, "---", None),
        InsertTemplate::Footnote => footnote(source, &chars, end),
        InsertTemplate::MathBlock => math_block(&chars, start, end),
    }
}

/// See [`InsertTemplate::MathBlock`]: the selection (trimmed) as the block's
/// body, or an empty body, between `$$` lines on their own block.
fn math_block(chars: &[char], start: usize, end: usize) -> EditResult {
    let text: String = chars[start..end].iter().collect();
    let body = text.trim();
    let lead = lead_padding(&chars[..start]);
    let trail = trail_padding(&chars[end..]);
    let insert = format!("{lead}$$\n{body}\n$${trail}");
    let new_source = splice(chars, start, end, &insert);
    let body_start = start + lead.chars().count() + 3;
    EditResult {
        new_source,
        selection: Range::new(body_start, body_start + body.chars().count()),
    }
}

/// The no-op result: source unchanged, the selection preserved.
fn unchanged(chars: &[char], start: usize, end: usize) -> EditResult {
    EditResult {
        new_source: chars.iter().collect(),
        selection: Range::new(start, end),
    }
}

/// Replace `[start, end)` with `insert` and return the new full source.
fn splice(chars: &[char], start: usize, end: usize, insert: &str) -> String {
    let mut out = String::new();
    out.extend(&chars[..start]);
    out.push_str(insert);
    out.extend(&chars[end..]);
    out
}

/// Wrap the selection as `[text](url)`, placeholder URL selected. No-ops on an
/// empty or multi-line selection (web/native parity).
fn link(chars: &[char], start: usize, end: usize) -> EditResult {
    if end <= start {
        return unchanged(chars, start, end);
    }
    let text: String = chars[start..end].iter().collect();
    if text.contains('\n') {
        return unchanged(chars, start, end);
    }
    let insert = format!("[{text}]({URL_PLACEHOLDER})");
    let new_source = splice(chars, start, end, &insert);
    // '[' + text + '](' precede the URL.
    let text_len = end - start;
    let url_start = start + 1 + text_len + 2;
    EditResult {
        new_source,
        selection: Range::new(url_start, url_start + URL_PLACEHOLDER.chars().count()),
    }
}

/// Insert `![alt](url)`: a non-empty selection becomes the alt text with the
/// placeholder URL selected; a caret inserts the full template with the alt
/// placeholder selected. Multi-line selections no-op (web/native parity).
fn image(chars: &[char], start: usize, end: usize) -> EditResult {
    let text: String = chars[start..end].iter().collect();
    if text.contains('\n') {
        return unchanged(chars, start, end);
    }
    let empty = text.is_empty();
    let alt = if empty { ALT_PLACEHOLDER } else { &text };
    let alt_len = alt.chars().count();
    let insert = format!("![{alt}]({URL_PLACEHOLDER})");
    let new_source = splice(chars, start, end, &insert);
    // `![` + alt + `](` precede the URL; select alt instead for a caret.
    let (sel_start, sel_len) = if empty {
        (start + 2, ALT_PLACEHOLDER.chars().count())
    } else {
        (start + 2 + alt_len + 2, URL_PLACEHOLDER.chars().count())
    };
    EditResult {
        new_source,
        selection: Range::new(sel_start, sel_start + sel_len),
    }
}

/// See [`InsertTemplate::Footnote`]: the reference at `at`, the note that
/// answers it at the foot of the document, one splice, caret in the note.
fn footnote(source: &str, chars: &[char], at: usize) -> EditResult {
    let label = next_footnote_label(source);
    let reference = format!("[^{label}]");

    // Where the note goes: on the line after the LAST existing definition, so
    // the foot of the document keeps the order the author built it — Edit does
    // not sort, renumber or tidy a note block (ADR 0014). With no block yet,
    // the end of the file.
    let defs = crate::footnote::definitions(source);
    let joins_block = defs.last().is_some();
    let def_at = defs.last().map_or(chars.len(), |d| d.range.end as usize);
    // The caret can sit BELOW the note block — an author writing in the notes
    // themselves. Splice in document order either way so neither offset drifts.
    let below = at > def_at;

    // Everything that will precede the note once the reference is in.
    let mut head: Vec<char> = Vec::new();
    if below {
        head.extend_from_slice(&chars[..def_at]);
    } else {
        head.extend_from_slice(&chars[..at]);
        head.extend(reference.chars());
        head.extend_from_slice(&chars[at..def_at]);
    }
    // A later note joins the block on the very next line; the FIRST one opens
    // the block, and a definition glued to the last line of prose is not one.
    //
    // The break count is unconditional because `head` can never already end in
    // one: with no note block it ends in the reference just spliced in, and with
    // one it ends at the last definition's final line, whose range excludes the
    // newline after it. There is nothing to deduplicate.
    let lead = if joins_block { "\n" } else { "\n\n" };
    let marker = format!("{lead}[^{label}]: ");

    let mut out = head;
    let caret = out.len() + marker.chars().count();
    out.extend(marker.chars());
    if below {
        out.extend_from_slice(&chars[def_at..at]);
        out.extend(reference.chars());
        out.extend_from_slice(&chars[at..]);
    } else {
        out.extend_from_slice(&chars[def_at..]);
    }
    EditResult {
        new_source: out.into_iter().collect(),
        selection: Range::new(caret, caret),
    }
}

/// The lowest number not already spoken for by a reference or a definition.
///
/// A number rather than a word: naming someone else's note is not a machine's
/// job, and the label is not what a reader sees anyway — ordinals are a
/// projection of document order, so `[^7]` sitting first in the file still
/// renders as 1.
fn next_footnote_label(source: &str) -> String {
    let taken: Vec<String> = crate::footnote::references(source)
        .into_iter()
        .map(|r| r.label)
        .chain(
            crate::footnote::definitions(source)
                .into_iter()
                .map(|d| d.label),
        )
        .collect();
    let mut n = 1u32;
    loop {
        let candidate = n.to_string();
        if !taken.contains(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

/// Insert a block-level `body` (a table skeleton / a `---` rule) on its own
/// block, padded with the blank lines the cursor context is missing. With a
/// `label`, the selection lands on the label's first occurrence in `body`; with
/// none (the rule), the caret lands just past the inserted text.
fn block_insertion(
    chars: &[char],
    start: usize,
    end: usize,
    body: &str,
    label: Option<&str>,
) -> EditResult {
    let before: &[char] = &chars[..start];
    let after: &[char] = &chars[end..];
    let lead = lead_padding(before);
    let trail = trail_padding(after);
    let insert = format!("{lead}{body}{trail}");
    let new_source = splice(chars, start, end, &insert);
    let lead_len = lead.chars().count();
    let selection = match label {
        // Land on the label's first occurrence (the first header cell).
        Some(label) => {
            let body_prefix = body
                .find(label)
                .map(|byte_off| body[..byte_off].chars().count())
                .unwrap_or(0);
            let sel_start = start + lead_len + body_prefix;
            Range::new(sel_start, sel_start + label.chars().count())
        }
        // No label (the rule): collapse the caret just past the inserted text.
        None => {
            let caret = start + insert.chars().count();
            Range::new(caret, caret)
        }
    };
    EditResult {
        new_source,
        selection,
    }
}

/// The leading blank-line padding a block insertion needs so it begins its own
/// block — `buildTableInsertion`'s rule, ported from the web regex to a char
/// scan over the document text BEFORE the cursor:
///   - empty → "" (document start)
///   - a blank line already sits above the cursor's line → ""
///   - at a line start but the line above has content → "\n"
///   - mid-line → "\n\n" (break out, then a blank separator)
///
/// "Blank" means a line with only horizontal whitespace; the web's
/// `[^\S\n]` class is exactly "whitespace that isn't a newline".
fn lead_padding(before: &[char]) -> &'static str {
    if before.is_empty() {
        return "";
    }
    // Walk back over the trailing horizontal whitespace of the current line.
    let mut i = before.len();
    while i > 0 && is_h_space(before[i - 1]) {
        i -= 1;
    }
    // Not at a line start: the cursor sits mid-line (content to its left).
    if i == 0 || before[i - 1] != '\n' {
        return "\n\n";
    }
    // At a line start (`before` ends `\n` + optional spaces). Is the line ABOVE
    // blank too? Walk back over its trailing whitespace, then look for a newline.
    let mut j = i - 1; // index of the `\n` that begins the current line
    while j > 0 && is_h_space(before[j - 1]) {
        j -= 1;
    }
    if j > 0 && before[j - 1] == '\n' {
        "" // a blank line already sits above the cursor's line
    } else {
        "\n" // at a line start, but the line above has content
    }
}

/// The trailing blank-line padding so a following paragraph stays separate —
/// `buildTableInsertion`'s `trail` rule: empty → "\n"; already starts with a
/// newline → "\n"; otherwise "\n\n".
fn trail_padding(after: &[char]) -> &'static str {
    match after.first() {
        None => "\n",
        Some('\n') => "\n",
        Some(_) => "\n\n",
    }
}

/// Horizontal (non-newline) whitespace — the web's `[^\S\n]` character class.
fn is_h_space(c: char) -> bool {
    c != '\n' && c.is_whitespace()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(source: &str, sel: (usize, usize), t: InsertTemplate) -> (String, (u32, u32)) {
        let r = insert_template(source, Range::new(sel.0, sel.1), t);
        (r.new_source, (r.selection.start, r.selection.end))
    }

    #[test]
    fn a_footnote_arrives_complete_with_the_caret_in_the_note() {
        let (src, sel) = run(
            "Counts are from one transect",
            (28, 28),
            InsertTemplate::Footnote,
        );
        assert_eq!(src, "Counts are from one transect[^1]\n\n[^1]: ");
        // The caret sits after `[^1]: `, ready to type the note — the whole
        // point of writing both halves at once.
        assert_eq!(sel, (40, 40));
        assert_eq!(src.chars().count(), 40);
    }

    #[test]
    fn a_second_note_joins_the_block_and_takes_the_next_free_number() {
        let doc = "Body[^1] and more\n\n[^1]: first\n";
        let (src, _) = run(doc, (17, 17), InsertTemplate::Footnote);
        assert_eq!(src, "Body[^1] and more[^2]\n\n[^1]: first\n[^2]: \n");
    }

    #[test]
    fn a_number_already_in_use_is_skipped_and_a_word_label_never_collides() {
        // `[^1]` is spoken for; the next note is 2. A named note holds its
        // name — Edit renumbers nothing (ADR 0014).
        let doc = "a[^1] b[^method] c\n\n[^1]: x\n[^method]: y\n";
        let (src, _) = run(doc, (18, 18), InsertTemplate::Footnote);
        assert_eq!(
            src,
            "a[^1] b[^method] c[^2]\n\n[^1]: x\n[^method]: y\n[^2]: \n"
        );
    }

    #[test]
    fn a_reference_placed_below_the_note_block_still_lands_in_order() {
        // The caret sits PAST the definitions, so the note is spliced above the
        // reference. Both offsets must survive the other's insertion.
        let doc = "Body[^1]\n\n[^1]: first\n";
        let (src, sel) = run(doc, (22, 22), InsertTemplate::Footnote);
        assert_eq!(src, "Body[^1]\n\n[^1]: first\n[^2]: \n[^2]");
        assert_eq!(sel, (28, 28));
    }

    #[test]
    fn an_empty_document_gets_a_blank_line_between_the_reference_and_the_note() {
        let (src, _) = run("", (0, 0), InsertTemplate::Footnote);
        assert_eq!(src, "[^1]\n\n[^1]: ");
    }

    #[test]
    fn link_wraps_selection_and_selects_url() {
        let (src, sel) = run("see here today", (4, 8), InsertTemplate::Link);
        assert_eq!(src, "see [here](url) today");
        // '[' + "here" + '](' = 4 + 4 + 2 = url starts at 4+7 = 11
        assert_eq!(&src[..], "see [here](url) today");
        assert_eq!(sel, (11, 14));
        assert_eq!(&src[11..14], "url");
    }

    #[test]
    fn link_empty_selection_noops() {
        let (src, sel) = run("hello", (2, 2), InsertTemplate::Link);
        assert_eq!(src, "hello");
        assert_eq!(sel, (2, 2));
    }

    #[test]
    fn link_multiline_selection_noops() {
        let (src, _) = run("a\nb", (0, 3), InsertTemplate::Link);
        assert_eq!(src, "a\nb");
    }

    #[test]
    fn image_with_selection_uses_it_as_alt_selects_url() {
        let (src, sel) = run("a cat here", (2, 5), InsertTemplate::Image);
        assert_eq!(src, "a ![cat](url) here");
        // `![` + "cat" + `](` = 2 + 3 + 2 = url at 2+7 = 9
        assert_eq!(sel, (9, 12));
        assert_eq!(&src[9..12], "url");
    }

    #[test]
    fn image_caret_inserts_full_template_selects_alt() {
        let (src, sel) = run("xy", (1, 1), InsertTemplate::Image);
        assert_eq!(src, "x![alt](url)y");
        // `![` precede alt → alt at 1+2 = 3
        assert_eq!(sel, (3, 6));
        assert_eq!(&src[3..6], "alt");
    }

    #[test]
    fn image_multiline_noops() {
        let (src, _) = run("a\nb", (0, 3), InsertTemplate::Image);
        assert_eq!(src, "a\nb");
    }

    #[test]
    fn table_at_document_start_no_lead_pad() {
        let (src, sel) = run("", (0, 0), InsertTemplate::Table);
        assert_eq!(src, format!("{TABLE_SKELETON}\n"));
        // First "Column" label of the skeleton: "| " = 2 chars in.
        assert_eq!(sel, (2, 8));
        assert_eq!(&src[2..8], "Column");
    }

    #[test]
    fn table_midline_pads_both_sides() {
        let (src, sel) = run("text", (4, 4), InsertTemplate::Table);
        assert!(src.starts_with("text\n\n| Column"));
        assert!(src.ends_with("| Cell | Cell |\n"));
        // lead "\n\n" (2) + "| " (2) → label at 4+2+2 = 8
        assert_eq!(sel, (8, 14));
        assert_eq!(&src[8..14], "Column");
    }

    #[test]
    fn table_at_line_start_with_content_above_single_lead() {
        let (src, _) = run("para\n", (5, 5), InsertTemplate::Table);
        assert!(src.starts_with("para\n\n| Column"));
    }

    #[test]
    fn table_after_blank_line_no_lead() {
        let (src, _) = run("para\n\n", (6, 6), InsertTemplate::Table);
        assert!(src.starts_with("para\n\n| Column"));
        // No extra leading newline inserted (already a blank line above).
        assert_eq!(src.matches("para\n\n| Column").count(), 1);
        assert!(!src.starts_with("para\n\n\n"));
    }

    #[test]
    fn hr_inserts_rule_and_collapses_caret_after() {
        let (src, sel) = run("text", (4, 4), InsertTemplate::HorizontalRule);
        assert_eq!(src, "text\n\n---\n");
        assert_eq!(sel.0, sel.1); // collapsed caret
        assert_eq!(sel.0 as usize, "text\n\n---\n".chars().count());
    }

    #[test]
    fn hr_trailing_content_double_pads() {
        let (src, _) = run("a\n\nb", (3, 3), InsertTemplate::HorizontalRule);
        // before = "a\n\n" (blank line above) → no lead; after = "b" → "\n\n" trail
        assert_eq!(src, "a\n\n---\n\nb");
    }

    #[test]
    fn astral_selection_offsets_are_char_based() {
        // A 😀 (one char, two UTF-16 units) before the selection must not skew
        // the char-offset arithmetic.
        let (src, sel) = run("😀word", (1, 5), InsertTemplate::Link);
        assert_eq!(src, "😀[word](url)");
        // start 1 + '[' + "word"(4) + '](' = 1+1+4+2 = 8
        assert_eq!(sel, (8, 11));
    }
}
