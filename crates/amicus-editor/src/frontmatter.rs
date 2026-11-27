//! The document's YAML frontmatter as an **ordered, span-carrying view**
//! (design 014 · 1) — the model behind the Document inspector.
//!
//! ## Why not `amicus-markdown::yaml`
//!
//! That parser exists, is in production for the day-file archive codec, and is
//! the right tool for *reading* metadata: it returns a `BTreeMap<String,
//! YamlValue>`. Two things make it the wrong tool for *editing* metadata:
//!
//! - A `BTreeMap` is sorted by key, so it has already thrown away the order the
//!   author wrote. An inspector that lists keys alphabetically is showing a
//!   different document from the one on disk.
//! - It reports values, not **spans**. The round-trip contract (ADR 0014) is
//!   that editing one field rewrites the value span of the line you edited and
//!   nothing else — which cannot be honoured by a model that does not know
//!   where the line was.
//!
//! So this is a second reader over the same bytes, and it is deliberately
//! *shallower*: it never re-serialises, so it never has to be able to. A value
//! it does not understand is reported verbatim with
//! [`FrontmatterValueKind::Opaque`] and edited in Source mode.
//!
//! ## What is preserved
//!
//! Everything the parser does not explicitly claim: key order, indentation,
//! quoting style (`'a'` stays single), flow vs block sequence form,
//! hand-wrapped lines, comments, blank lines inside the block, and the fence
//! characters themselves. The view is a lens, not a normaliser.

use crate::Range;
use serde::{Deserialize, Serialize};

/// How much of a frontmatter value the inspector can safely offer a typed
/// editor for. **Tier 2** of design 014 · 08: typed where unambiguous, text
/// everywhere else.
///
/// Tier 3 — a select for `status`, a stepper for a number — was rejected there
/// and is rejected here: a select needs a vocabulary the file does not declare,
/// so it either forbids a value the author is allowed to write or lies about
/// being closed. Numbers are [`FrontmatterValueKind::Text`] for the same reason:
/// a stepper buys nothing and a typo silently changes the type.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum FrontmatterValueKind {
    /// An inline flow sequence, `[research, fieldwork, draft]` — edits as chips.
    Sequence,
    /// `true` / `false` — edits as a switch.
    Boolean,
    /// A bare `YYYY-MM-DD` — edits as a date.
    Date,
    /// An empty value, or an explicit `null` / `~` — shown as a faint `empty`.
    Null,
    /// Anything else on one line: a string, a number, a quoted scalar. Edits as
    /// text, which is what it is.
    Text,
    /// A value this reader will not claim to understand — a nested mapping, a
    /// block scalar (`|-`), an anchor or alias (`*ref`), a multi-line block
    /// sequence. **Shown, never re-serialised**, and never hidden: a document
    /// you cannot fully see in the inspector is worse than one field you must
    /// edit as text.
    Opaque,
}

/// One key of the document's frontmatter, with the spans an editor needs.
///
/// All ranges are **character** offsets into the whole document source (the
/// crate-wide convention), so a surface can splice a value without re-finding
/// the line.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct FrontmatterEntry {
    /// The key text, without its colon or surrounding whitespace.
    pub key: String,
    /// The key's own span, `title` of `title: Notes` — not including the colon.
    pub key_range: Range,
    /// The value span: everything after the colon and its following spaces, to
    /// the end of the line. **This is the only span an edit may rewrite.**
    /// Empty (start == end) when the key has no inline value.
    pub value_range: Range,
    /// The value exactly as written, untrimmed of nothing but the leading
    /// space after the colon.
    pub value: String,
    /// Every line this key owns, first through last — the span a *removal*
    /// deletes. Equals one line for an ordinary key; more for a nested mapping
    /// or a block scalar, whose continuation lines belong to it.
    pub lines: Range,
    /// How much of a typed editor the value can carry.
    pub kind: FrontmatterValueKind,
    /// For [`FrontmatterValueKind::Sequence`], the items with their surrounding
    /// whitespace trimmed; empty for every other kind.
    pub items: Vec<String>,
}

/// The document's frontmatter block: its fences, its keys in **file order**,
/// and the span the whole thing occupies.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct Frontmatter {
    /// The opening `---` line (without its newline).
    pub open_fence: Range,
    /// The closing `---` (or `...`) line (without its newline).
    pub close_fence: Range,
    /// The whole block including both fences and the newline after the closing
    /// fence — the span a "remove frontmatter" edit deletes, plus one following
    /// blank line when there is one, so removal never leaves a stray gap.
    pub block: Range,
    /// The keys, in the order the file states them.
    pub entries: Vec<FrontmatterEntry>,
}

/// Parse `source`'s frontmatter, or `None` when it has none.
///
/// A `---` opens frontmatter only when it is the document's **first line** and
/// a later line closes it. That is the whole rule, and it is what lets a `---`
/// in the body keep the full-measure thematic rule it has always had: one
/// glyph, two meanings, told apart with certainty rather than by heuristic.
pub fn parse(source: &str) -> Option<Frontmatter> {
    let chars: Vec<char> = source.chars().collect();
    let lines = crate::blocks::line_ranges(source);
    let first = *lines.first()?;
    if !is_fence(&chars[first.0..first.1]) {
        return None;
    }
    // The closing fence: the first later line that is exactly `---` or `...`.
    let close_idx = (1..lines.len()).find(|&i| {
        let l = &chars[lines[i].0..lines[i].1];
        is_fence(l) || is_doc_end(l)
    })?;
    let close = lines[close_idx];

    // The block runs to the end of the closing fence's line, plus its newline
    // and one blank line after it when the document has one. Removing
    // frontmatter should leave the document starting on its title, not on the
    // blank line the fence used to be followed by.
    let mut block_end = close.1;
    if close_idx + 1 < lines.len() {
        block_end = close.1 + 1; // the newline
        let next = lines[close_idx + 1];
        if chars[next.0..next.1].iter().all(|c| c.is_whitespace()) && close_idx + 2 < lines.len() {
            block_end = next.1 + 1;
        }
    }

    let entries = read_entries(&chars, &lines[1..close_idx]);
    Some(Frontmatter {
        open_fence: Range::new(first.0, first.1),
        close_fence: Range::new(close.0, close.1),
        block: Range::new(0, block_end),
        entries,
    })
}

/// Exactly three dashes, nothing else on the line.
fn is_fence(line: &[char]) -> bool {
    let t = trimmed(line);
    t.len() == 3 && t.iter().all(|&c| c == '-')
}

/// YAML's explicit end-of-document marker, which closes frontmatter just as a
/// `---` does.
fn is_doc_end(line: &[char]) -> bool {
    let t = trimmed(line);
    t.len() == 3 && t.iter().all(|&c| c == '.')
}

fn trimmed(line: &[char]) -> &[char] {
    let start = line.iter().take_while(|c| c.is_whitespace()).count();
    let end = line.len()
        - line[start..]
            .iter()
            .rev()
            .take_while(|c| c.is_whitespace())
            .count();
    &line[start..end]
}

/// Walk the block's content lines and collect top-level keys in file order.
///
/// A key is a line at **column zero** whose first token is followed by a `:`.
/// Everything indented under it, and every blank or comment line between it and
/// the next key, belongs to that key — which is how a nested mapping or a block
/// scalar gets a `lines` span that covers all of itself and is therefore
/// removable in one edit.
fn read_entries(chars: &[char], lines: &[(usize, usize)]) -> Vec<FrontmatterEntry> {
    // (index into `lines`, key text, key span, colon position)
    let mut heads: Vec<(usize, String, Range, usize)> = Vec::new();
    for (i, &(ls, le)) in lines.iter().enumerate() {
        let line = &chars[ls..le];
        if line.first().is_some_and(|c| c.is_whitespace()) {
            continue; // a continuation line, owned by the key above it
        }
        let Some(colon) = key_colon(line) else {
            continue;
        };
        let key: String = line[..colon].iter().collect();
        let key = key.trim_end().to_string();
        if key.is_empty() {
            continue;
        }
        heads.push((i, key, Range::new(ls, ls + colon), ls + colon));
    }

    let mut out = Vec::with_capacity(heads.len());
    for (n, (i, key, key_range, colon)) in heads.iter().enumerate() {
        // This key owns every line up to the next key's line (or the end).
        let last_line = heads.get(n + 1).map_or(lines.len(), |h| h.0) - 1;
        let (first_start, _) = lines[*i];
        let (_, last_end) = lines[last_line];

        // The value is everything after the colon and the ONE space that
        // conventionally follows it — the rest is the author's, including any
        // further spaces they chose to align with.
        let (_, line_end) = lines[*i];
        let mut vs = colon + 1;
        if vs < line_end && chars[vs] == ' ' {
            vs += 1;
        }
        let value: String = chars[vs..line_end].iter().collect();
        let multiline = last_line > *i;
        let kind = classify(&value, multiline);
        let items = if kind == FrontmatterValueKind::Sequence {
            flow_items(&value)
        } else {
            Vec::new()
        };
        out.push(FrontmatterEntry {
            key: key.clone(),
            key_range: *key_range,
            value_range: Range::new(vs, line_end),
            value,
            lines: Range::new(first_start, last_end),
            kind,
            items,
        });
    }
    out
}

/// The position of the `:` that makes this line a mapping key, or `None`.
///
/// The colon must be followed by a space or end the line — YAML's own rule, and
/// the one that keeps `date: 2026-08-06` a key while leaving a `10:30` in a
/// value alone. A quoted key is not claimed: it is legal YAML, rare in
/// frontmatter, and reporting it as a plain key would mean the inspector's
/// idea of the key text and the file's disagree.
fn key_colon(line: &[char]) -> Option<usize> {
    if matches!(line.first(), Some('#') | Some('\'') | Some('"') | Some('-')) {
        return None;
    }
    let colon = line.iter().position(|&c| c == ':')?;
    if colon == 0 {
        return None;
    }
    if colon + 1 == line.len() || line[colon + 1] == ' ' {
        Some(colon)
    } else {
        None
    }
}

/// Classify a value into the tier-2 kinds. `multiline` means the key owns more
/// than its own line, which is always opaque: a nested mapping, a block scalar
/// or a block sequence.
fn classify(value: &str, multiline: bool) -> FrontmatterValueKind {
    let v = value.trim();
    if multiline {
        return FrontmatterValueKind::Opaque;
    }
    if v.is_empty() || v == "null" || v == "~" {
        return FrontmatterValueKind::Null;
    }
    if v == "true" || v == "false" {
        return FrontmatterValueKind::Boolean;
    }
    if v.starts_with('[') && v.ends_with(']') {
        return FrontmatterValueKind::Sequence;
    }
    // An anchor, an alias, or a block-scalar header — real YAML this reader
    // will not pretend to model.
    if v.starts_with('*') || v.starts_with('&') || v.starts_with('|') || v.starts_with('>') {
        return FrontmatterValueKind::Opaque;
    }
    if is_iso_date(v) {
        return FrontmatterValueKind::Date;
    }
    FrontmatterValueKind::Text
}

/// A bare `YYYY-MM-DD`. Deliberately strict: a date editor that opens on
/// something that is not a date is worse than a text field.
fn is_iso_date(v: &str) -> bool {
    let b = v.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[..4].iter().all(u8::is_ascii_digit)
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[8..].iter().all(u8::is_ascii_digit)
}

/// Split a flow sequence `[a, b, c]` into its items, trimmed. Quotes are left
/// exactly as written — the inspector shows a chip labelled with the author's
/// own text, and any edit rewrites the whole value span rather than trying to
/// re-quote one item.
fn flow_items(value: &str) -> Vec<String> {
    let inner = value.trim();
    let inner = &inner[1..inner.len() - 1];
    if inner.trim().is_empty() {
        return Vec::new();
    }
    inner
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

/// The name a document carries when it has neither a title nor a file.
pub const UNTITLED: &str = "Untitled";

/// The document's name, resolved once for every surface (design 029 · session 1
/// · Rule 4): the **trimmed frontmatter `title`** when it has one, else the
/// **filename with its extension**, else [`UNTITLED`].
///
/// This is deliberately the one place the question is answered. 029 measured
/// four different answers across six surfaces — the filename on web and Windows,
/// the frontmatter title on both Androids, the path in macOS's header band, and
/// on iOS a filename belonging to a different buffer entirely — so every shell
/// binds its chrome here rather than deciding for itself.
///
/// The filename stays **identity, not a name**: it belongs in the rail row, the
/// tooltip, Info and the window's proxy icon, never in the title position.
///
/// `file_name` is the document's own file name **with** its extension, or `None`
/// for a document that has never been saved. The unsaved case is named
/// `Untitled`, and a surface states the save state as a SIBLING string — never a
/// suffix on the name (Windows' answer, adopted verbatim). Note that the rule
/// governs the NAME only: mobile web's state word stays `Scratch` (015 · 4,
/// #2627), which this function neither sees nor contradicts.
pub fn display_name(source: &str, file_name: Option<&str>) -> String {
    if let Some(title) = title(source) {
        return title;
    }
    match file_name.map(str::trim).filter(|name| !name.is_empty()) {
        Some(name) => name.to_string(),
        None => UNTITLED.to_string(),
    }
}

/// The trimmed, unquoted frontmatter `title` — `None` when the document has no
/// frontmatter, no `title` key, or a `title` that resolves to nothing.
///
/// The key is matched **case-sensitively**, because a YAML key is: `Title` is a
/// different key, and folding it here would make this resolver disagree with
/// every other reader of the same file.
pub fn title(source: &str) -> Option<String> {
    let block = parse(source)?;
    let entry = block.entries.iter().find(|entry| entry.key == "title")?;
    let resolved = unquote_scalar(entry.value.trim())?;
    let trimmed = resolved.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Unquote one YAML scalar, to the depth a *title* can reach.
///
/// `amicus-markdown`'s `parse_block_mapping` is the authority for this grammar,
/// and this crate does not depend on it, on purpose (#2065): a dependency would
/// drag `regex` + `sha2` + `time` into every `amicus-editor` wasm bundle. So the
/// grammar is re-read here and pinned against the authority by
/// `frontmatter_title_agreement.rs`, a test in `amicus-markdown`, exactly as
/// the wikilink grammar is.
///
/// `None` for a scalar that is not a string at all — an empty value, `null` or
/// `~` — which is how a valueless `title:` falls through to the filename.
fn unquote_scalar(raw: &str) -> Option<String> {
    if raw.is_empty() || raw == "null" || raw == "~" {
        return None;
    }
    if let Some(inner) = raw.strip_prefix('"') {
        let inner = inner.strip_suffix('"')?;
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(ch) = chars.next() {
            if ch != '\\' {
                out.push(ch);
                continue;
            }
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some(escaped) => out.push(escaped),
                None => return None,
            }
        }
        return Some(out);
    }
    if let Some(inner) = raw.strip_prefix('\'') {
        return Some(inner.strip_suffix('\'')?.replace("''", "'"));
    }
    Some(raw.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOC: &str = "---\ntitle: Field notes — week 32\nauthor: Sam Writer\ndate: 2026-08-06\ntags: [research, fieldwork, draft]\nstatus: in-progress\ndraft: false\nempty:\nsources:\n  weather: noaa\n  transect: b-4\n---\n\n# Field notes\n";

    #[test]
    fn keys_come_back_in_file_order_not_sorted() {
        let fm = parse(DOC).expect("frontmatter");
        let keys: Vec<&str> = fm.entries.iter().map(|e| e.key.as_str()).collect();
        assert_eq!(
            keys,
            ["title", "author", "date", "tags", "status", "draft", "empty", "sources"],
            "the inspector must show the document the author wrote, not an alphabetised one"
        );
    }

    #[test]
    fn tier_two_types_only_what_is_unambiguous() {
        let fm = parse(DOC).unwrap();
        let kind = |k: &str| {
            fm.entries
                .iter()
                .find(|e| e.key == k)
                .map(|e| e.kind)
                .unwrap()
        };
        assert_eq!(kind("title"), FrontmatterValueKind::Text);
        assert_eq!(kind("date"), FrontmatterValueKind::Date);
        assert_eq!(kind("tags"), FrontmatterValueKind::Sequence);
        assert_eq!(kind("draft"), FrontmatterValueKind::Boolean);
        assert_eq!(kind("empty"), FrontmatterValueKind::Null);
        // `status: in-progress` is a string, NOT a select — the file declares
        // no vocabulary, so nothing may forbid a value the author may write.
        assert_eq!(kind("status"), FrontmatterValueKind::Text);
    }

    #[test]
    fn a_nested_mapping_is_opaque_and_owns_all_of_its_lines() {
        let fm = parse(DOC).unwrap();
        let sources = fm.entries.iter().find(|e| e.key == "sources").unwrap();
        assert_eq!(sources.kind, FrontmatterValueKind::Opaque);
        let owned: String = DOC
            .chars()
            .skip(sources.lines.start as usize)
            .take((sources.lines.end - sources.lines.start) as usize)
            .collect();
        assert_eq!(owned, "sources:\n  weather: noaa\n  transect: b-4");
    }

    #[test]
    fn the_value_span_is_the_only_thing_an_edit_would_touch() {
        let fm = parse(DOC).unwrap();
        let title = &fm.entries[0];
        let v: String = DOC
            .chars()
            .skip(title.value_range.start as usize)
            .take((title.value_range.end - title.value_range.start) as usize)
            .collect();
        assert_eq!(v, "Field notes — week 32");
    }

    #[test]
    fn sequence_items_keep_the_authors_text() {
        let fm = parse(DOC).unwrap();
        let tags = fm.entries.iter().find(|e| e.key == "tags").unwrap();
        assert_eq!(tags.items, ["research", "fieldwork", "draft"]);
    }

    #[test]
    fn a_rule_in_the_body_is_not_a_fence() {
        // The whole reason the fence rule is anchored to line 1: a document
        // that opens with prose and later draws a thematic break has no
        // frontmatter, however many `---` it contains.
        assert!(parse("# Title\n\ntext\n\n---\n\nmore\n").is_none());
    }

    #[test]
    fn an_unclosed_opening_fence_is_not_frontmatter() {
        assert!(parse("---\ntitle: x\n\n# Heading\n").is_none());
    }

    #[test]
    fn removal_takes_the_blank_line_after_the_closing_fence() {
        let fm = parse(DOC).unwrap();
        let rest: String = DOC.chars().skip(fm.block.end as usize).collect();
        assert_eq!(
            rest, "# Field notes\n",
            "the document should then start on its title"
        );
    }
}

/// Design 029 · session 1 · Rule 4 — the resolver, and the precedence it fixes.
#[cfg(test)]
mod display_name_tests {
    use super::*;

    const FIXTURE: &str =
        "---\ntitle: Harbour field notes\ndate: 2026-08-27\n---\n\n# Harbour field notes\n";

    #[test]
    fn the_frontmatter_title_beats_the_filename() {
        assert_eq!(
            display_name(FIXTURE, Some("harbour-field-notes.md")),
            "Harbour field notes",
            "the author's own name for the document wins — Android's answer (029 · 1 · R4)"
        );
    }

    #[test]
    fn the_filename_keeps_its_extension_when_there_is_no_title() {
        let source = "---\ndate: 2026-08-27\n---\n\n# Notes\n";
        assert_eq!(
            display_name(source, Some("harbour-field-notes.md")),
            "harbour-field-notes.md"
        );
        assert_eq!(
            display_name("# Just a heading\n", Some("notes.md")),
            "notes.md"
        );
    }

    #[test]
    fn an_unsaved_document_is_exactly_untitled() {
        // The state word is a SIBLING string, never a suffix on the name, so the
        // resolver returns the bare word and nothing else.
        assert_eq!(display_name("", None), "Untitled");
        assert_eq!(display_name("# Draft\n", None), UNTITLED);
        assert_eq!(
            display_name("", Some("   ")),
            UNTITLED,
            "a blank name is no name"
        );
    }

    #[test]
    fn a_title_that_resolves_to_nothing_falls_through_to_the_filename() {
        for empty in [
            "title:\n",
            "title: \n",
            "title: ~\n",
            "title: null\n",
            "title: \"\"\n",
        ] {
            let source = format!("---\n{empty}---\n\n# Body\n");
            assert_eq!(
                display_name(&source, Some("notes.md")),
                "notes.md",
                "a valueless `title:` is not a title: {empty:?}"
            );
        }
    }

    #[test]
    fn a_quoted_title_is_unquoted_and_trimmed() {
        let cases = [
            ("title: \"Harbour field notes\"\n", "Harbour field notes"),
            ("title: 'Harbour field notes'\n", "Harbour field notes"),
            ("title: '   padded   '\n", "padded"),
            ("title: 'it''s the tide'\n", "it's the tide"),
            ("title: \"a \\\"quoted\\\" word\"\n", "a \"quoted\" word"),
            ("title: Harbour field notes   \n", "Harbour field notes"),
        ];
        for (line, want) in cases {
            let source = format!("---\n{line}---\n\n# Body\n");
            assert_eq!(
                display_name(&source, Some("notes.md")),
                want,
                "for {line:?}"
            );
        }
    }

    #[test]
    fn the_key_is_case_sensitive_because_yaml_is() {
        let source = "---\nTitle: Not the key\n---\n\n# Body\n";
        assert_eq!(
            display_name(source, Some("notes.md")),
            "notes.md",
            "`Title` is a different key; folding it would disagree with every other reader"
        );
    }

    #[test]
    fn a_title_shaped_like_a_number_is_still_a_name() {
        // The documented divergence from `parse_block_mapping`, which resolves
        // this to a Number. A document called `2026` has a name, so the resolver
        // keeps the source text — see amicus-markdown's frontmatter_title_agreement.rs.
        let source = "---\ntitle: 2026\n---\n\n# Body\n";
        assert_eq!(display_name(source, Some("notes.md")), "2026");
    }

    #[test]
    fn a_body_dash_rule_is_not_frontmatter() {
        // `---` opens frontmatter only as the document's first line, so a
        // thematic break cannot smuggle a title in.
        let source = "# Body\n\n---\ntitle: Not a title\n---\n";
        assert_eq!(display_name(source, Some("notes.md")), "notes.md");
    }
}
