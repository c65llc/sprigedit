//! The `[[id|Title]]` wiki internal-link grammar — THE scanner for this crate.
//!
//! Before #2065 the crate carried one copy of this grammar inside `export.rs`
//! (export-time resolution) and the highlighter carried none at all, which is
//! exactly why `[[wikilink]]` had no span to classify, no way to conceal, and no
//! way for a surface to resolve a tap to a target id. Both consumers — plus the
//! table probe, which must not read a wikilink's `|` as a cell boundary — now
//! share this one scanner.
//!
//! It is the **char-offset** twin of `amicus-markdown`'s `parse_wiki_links`
//! regex `\[\[([^\]|]+)(?:\|([^\]]*))?\]\]` (the shared EXTRACTION authority the
//! wiki's routing/backlinks already trust, #832). `amicus-editor` cannot call
//! that one: it is the crate every wasm bundle and native shell links, so it
//! does not take `regex`, and its offsets are chars (the crate-wide convention),
//! which a byte-offset regex cannot produce. `wikilink_agreement.rs`, a test in
//! `amicus-markdown`, pins the two grammars together so they cannot drift.

/// One parsed wikilink, in char offsets relative to the scanned slice.
pub(crate) struct Wikilink {
    /// The target id — the payload before the `|` (or all of it when bare).
    pub target: (usize, usize),
    /// The splitting `|`, when the link authors a display Title.
    pub pipe: Option<usize>,
    /// The display Title, when authored. May be empty (`[[id|]]`).
    pub label: Option<(usize, usize)>,
    /// The first `]` of the closing `]]`.
    pub close: usize,
    /// One past the closing `]]`.
    pub end: usize,
}

/// Parse a wikilink whose `[[` opens at `chars[i]`, or `None` when what follows
/// is not a well-formed one: the id must be NON-empty and free of `]` and `|`;
/// an optional `|Title` may be empty and may itself contain `|` (the FIRST pipe
/// splits, exactly as the regex's greedy title class does); the link closes on
/// `]]`. A wikilink cannot contain a `]`, so the scan is linear and cannot nest.
pub(crate) fn parse_at(chars: &[char], i: usize) -> Option<Wikilink> {
    if i + 1 >= chars.len() || chars[i] != '[' || chars[i + 1] != '[' {
        return None;
    }
    let target_start = i + 2;
    let mut j = target_start;
    while j < chars.len() && chars[j] != ']' && chars[j] != '|' {
        j += 1;
    }
    if j == target_start || j >= chars.len() {
        return None; // empty id, or ran off the end
    }
    let target = (target_start, j);
    let (pipe, label, close) = if chars[j] == '|' {
        let label_start = j + 1;
        let mut k = label_start;
        while k < chars.len() && chars[k] != ']' {
            k += 1;
        }
        if k >= chars.len() {
            return None;
        }
        (Some(j), Some((label_start, k)), k)
    } else {
        (None, None, j)
    };
    // `chars[close]` is the first `]`; the link must close on `]]`.
    if close + 1 < chars.len() && chars[close + 1] == ']' {
        Some(Wikilink {
            target,
            pipe,
            label,
            close,
            end: close + 2,
        })
    } else {
        None
    }
}
