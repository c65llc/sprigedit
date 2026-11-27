//! Inline emphasis-marker normalization for the formatter (`format.rs`):
//! `_em_` → `*em*`, `__strong__` → `**strong**`. Every rewrite is
//! **length-preserving** (a `_` becomes a `*` in place), so caret offsets and
//! the per-line diff in `format.rs` stay trivial.
//!
//! Safety model — the conversion is only applied when it is provably inert:
//!
//! 1. A protective **mask** removes everything a `_` must never be touched
//!    inside: backslash escapes, inline code spans (CommonMark backtick-run
//!    matching), `<…>` autolink/HTML spans, link destinations `](…)` and
//!    reference labels `][…]`, and URL/email-looking tokens (GFM autolinks).
//! 2. The CommonMark **delimiter-run algorithm** (flanking rules + the
//!    rule-of-three + opener/closer pairing) runs over the unmasked `*`/`_`
//!    runs. Only `_` run pairs that fully and exclusively consumed each other
//!    are candidates, and only when the brackets between them are balanced
//!    (emphasis must not straddle a link boundary).
//! 3. After rewriting the candidates, the same algorithm runs again on the
//!    converted text and the **pairing events must be identical** (a converted
//!    run can merge with a neighbouring `*` run and re-pair differently —
//!    `*a*_b_` → `*a**b*` parses as one emphasis, not two). If the structures
//!    differ, the unit is returned unchanged.
//!
//! Anything the pass skips is left byte-identical, so the formatter stays
//! semantics-preserving and idempotent even where it declines to normalize.

/// Character classes for the CommonMark flanking rules. Boundaries (start/end
/// of the unit) count as whitespace.
fn is_ws(c: Option<char>) -> bool {
    c.is_none_or(char::is_whitespace)
}

/// CommonMark 0.31 uses "Unicode punctuation or symbol" here; everything that
/// is neither alphanumeric nor whitespace is a close, conservative stand-in.
fn is_punct(c: Option<char>) -> bool {
    c.is_some_and(|c| !c.is_alphanumeric() && !c.is_whitespace())
}

/// [`inline_mask`] OR-ed with an optional caller-supplied pre-mask.
pub(crate) fn combined_mask(chars: &[char], premask: Option<&[bool]>) -> Vec<bool> {
    let mut mask = inline_mask(chars);
    if let Some(pre) = premask {
        for (m, &p) in mask.iter_mut().zip(pre) {
            *m |= p;
        }
    }
    mask
}

/// Positions excluded from delimiter consideration: escapes, code spans,
/// `<…>` spans, link destinations/labels, and URL-ish tokens. `mask[i]` is
/// `true` when `chars[i]` must not be treated as (or converted into) markup.
/// Exposed to `format.rs` so trailing-whitespace stripping can skip line ends
/// that sit inside an inline code span (code content is untouched).
pub(crate) fn inline_mask(chars: &[char]) -> Vec<bool> {
    let n = chars.len();
    let mut mask = vec![false; n];

    // Backslash escapes (CommonMark escapes ASCII punctuation only).
    let mut i = 0;
    while i < n {
        if chars[i] == '\\' && i + 1 < n && chars[i + 1].is_ascii_punctuation() {
            mask[i] = true;
            mask[i + 1] = true;
            i += 2;
        } else {
            i += 1;
        }
    }

    // Inline code spans: a backtick run is closed by the NEXT run of exactly
    // the same length; unmatched runs are literal text. Escaped backticks are
    // already masked and do not participate.
    let mut runs: Vec<(usize, usize)> = Vec::new(); // (start, len)
    i = 0;
    while i < n {
        if chars[i] == '`' && !mask[i] {
            let start = i;
            while i < n && chars[i] == '`' && !mask[i] {
                i += 1;
            }
            runs.push((start, i - start));
        } else {
            i += 1;
        }
    }
    let mut r = 0;
    while r < runs.len() {
        let (start, len) = runs[r];
        if let Some(close) = (r + 1..runs.len()).find(|&j| runs[j].1 == len) {
            let (cstart, clen) = runs[close];
            for m in &mut mask[start..cstart + clen] {
                *m = true;
            }
            r = close + 1;
        } else {
            r += 1;
        }
    }

    // `<…>` spans (autolinks, raw HTML) — over-masking only skips rewrites.
    i = 0;
    while i < n {
        if chars[i] == '<' && !mask[i] {
            if let Some(end) = (i + 1..n).find(|&j| chars[j] == '>' && !mask[j]) {
                for m in &mut mask[i..=end] {
                    *m = true;
                }
                i = end + 1;
                continue;
            }
        }
        i += 1;
    }

    // Link destinations `](…)` and reference labels `][…]` — a `_` inside a
    // URL or a reference label is content, not emphasis.
    i = 0;
    while i + 1 < n {
        if chars[i] == ']' && !mask[i] && !mask[i + 1] {
            if chars[i + 1] == '(' {
                let mut depth = 1usize;
                let mut j = i + 2;
                while j < n && depth > 0 {
                    if !mask[j] {
                        match chars[j] {
                            '(' => depth += 1,
                            ')' => depth -= 1,
                            _ => {}
                        }
                    }
                    j += 1;
                }
                for m in &mut mask[i + 1..j] {
                    *m = true;
                }
                i = j;
                continue;
            }
            if chars[i + 1] == '[' {
                let mut j = i + 2;
                while j < n && (chars[j] != ']' || mask[j]) {
                    j += 1;
                }
                let end = (j + 1).min(n);
                for m in &mut mask[i + 1..end] {
                    *m = true;
                }
                i = end;
                continue;
            }
        }
        i += 1;
    }

    // URL/email-looking whitespace-delimited tokens (GFM autolinks, linkify).
    let mut start = 0;
    while start < n {
        if chars[start].is_whitespace() {
            start += 1;
            continue;
        }
        let mut end = start;
        while end < n && !chars[end].is_whitespace() {
            end += 1;
        }
        let token: String = chars[start..end].iter().collect();
        if token.contains("://") || token.contains('@') || token.starts_with("www.") {
            for m in &mut mask[start..end] {
                *m = true;
            }
        }
        start = end;
    }

    mask
}

/// One `*`/`_` delimiter run, tracked through the pairing algorithm.
#[derive(Clone, Debug)]
struct Run {
    pos: usize,
    len: usize,
    orig_pos: usize,
    orig_len: usize,
    ch: char,
    can_open: bool,
    can_close: bool,
    active: bool,
}

/// One opener/closer pairing: the exact delimiter characters consumed.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Event {
    open_lo: usize,
    open_hi: usize,
    close_lo: usize,
    close_hi: usize,
    opener: usize,
    closer: usize,
}

/// Collect unmasked `*`/`_` delimiter runs with their CommonMark flanking
/// classification.
fn scan_runs(chars: &[char], mask: &[bool]) -> Vec<Run> {
    let n = chars.len();
    let mut runs = Vec::new();
    let mut i = 0;
    while i < n {
        let ch = chars[i];
        if (ch == '*' || ch == '_') && !mask[i] {
            let start = i;
            while i < n && chars[i] == ch && !mask[i] {
                i += 1;
            }
            let prev = if start == 0 {
                None
            } else {
                Some(chars[start - 1])
            };
            let next = chars.get(i).copied();
            let (left, right) = flanking(prev, next);
            let (can_open, can_close) = if ch == '*' {
                (left, right)
            } else {
                (
                    left && (!right || is_punct(prev)),
                    right && (!left || is_punct(next)),
                )
            };
            runs.push(Run {
                pos: start,
                len: i - start,
                orig_pos: start,
                orig_len: i - start,
                ch,
                can_open,
                can_close,
                active: true,
            });
        } else {
            i += 1;
        }
    }
    runs
}

/// The CommonMark `process_emphasis` pairing over `runs`, returning the
/// pairing events in resolution order. Mutates the runs (consumption state).
fn pair(runs: &mut [Run]) -> Vec<Event> {
    let mut events = Vec::new();
    let mut ci = 0;
    while ci < runs.len() {
        if !(runs[ci].active && runs[ci].len > 0 && runs[ci].can_close) {
            ci += 1;
            continue;
        }
        // Look back for the nearest usable opener of the same character.
        let mut opener = None;
        let mut k = ci;
        while k > 0 {
            k -= 1;
            let o = &runs[k];
            if !(o.active && o.len > 0 && o.can_open && o.ch == runs[ci].ch) {
                continue;
            }
            // The rule of three: when one delimiter can both open and close,
            // lengths summing to a multiple of 3 cannot pair (unless both are).
            let c = &runs[ci];
            if (c.can_open || o.can_close)
                && (o.orig_len + c.orig_len).is_multiple_of(3)
                && !(o.orig_len.is_multiple_of(3) && c.orig_len.is_multiple_of(3))
            {
                continue;
            }
            opener = Some(k);
            break;
        }
        match opener {
            Some(oi) => {
                let use_n = 2.min(runs[oi].len).min(runs[ci].len);
                let open_hi = runs[oi].pos + runs[oi].len;
                events.push(Event {
                    open_lo: open_hi - use_n,
                    open_hi,
                    close_lo: runs[ci].pos,
                    close_hi: runs[ci].pos + use_n,
                    opener: oi,
                    closer: ci,
                });
                runs[oi].len -= use_n;
                runs[ci].len -= use_n;
                runs[ci].pos += use_n;
                for r in &mut runs[oi + 1..ci] {
                    r.active = false;
                }
                if runs[ci].len == 0 {
                    ci += 1;
                }
            }
            None => {
                if !runs[ci].can_open {
                    runs[ci].active = false;
                }
                ci += 1;
            }
        }
    }
    events
}

/// The pairing geometry (consumed character ranges) — what the self-check
/// compares between the original and converted text.
fn geometry(events: &[Event]) -> Vec<(usize, usize, usize, usize)> {
    events
        .iter()
        .map(|e| (e.open_lo, e.open_hi, e.close_lo, e.close_hi))
        .collect()
}

/// `[`/`]` between a candidate opener and closer must be balanced — emphasis
/// converted across a link boundary would change how the link parses.
fn brackets_balanced(chars: &[char], mask: &[bool], lo: usize, hi: usize) -> bool {
    let mut depth = 0i32;
    for i in lo..hi {
        if mask[i] {
            continue;
        }
        match chars[i] {
            '[' => depth += 1,
            ']' => {
                depth -= 1;
                if depth < 0 {
                    return false;
                }
            }
            _ => {}
        }
    }
    depth == 0
}

/// One collapsible inline delimiter pair, as consumed-character ranges:
/// `[open_lo, open_hi)` is the opening delimiter, `[close_lo, close_hi)` the
/// closing one. Used by the Visual-mode offset map (`offset_map.rs`) to decide
/// which `*`/`**`/`~~` runs are *valid* emphasis/strike and may be concealed.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct DelimPair {
    pub open_lo: usize,
    pub open_hi: usize,
    pub close_lo: usize,
    pub close_hi: usize,
}

/// The CommonMark left/right-flanking classification of a delimiter run whose
/// preceding char is `prev` and following char is `next` (both `None` at a
/// unit boundary). `(left_flanking, right_flanking)`.
fn flanking(prev: Option<char>, next: Option<char>) -> (bool, bool) {
    let left = !is_ws(next) && (!is_punct(next) || is_ws(prev) || is_punct(prev));
    let right = !is_ws(prev) && (!is_punct(prev) || is_ws(next) || is_punct(next));
    (left, right)
}

/// Can the `_` run at `[start, end)` open / close emphasis?
///
/// CommonMark treats `_` more strictly than `*`: it may only open when it is
/// left-flanking AND either not right-flanking or preceded by punctuation (and
/// the mirror image for closing). That asymmetry is the whole reason
/// `un__frigging__believable` is NOT emphasis while `un**frigging**believable`
/// is — intra-word underscores are common in identifiers (`snake_case_name`)
/// and would otherwise italicise half of every technical document.
///
/// Exposed so the HIGHLIGHTER can apply the same rule (#2065-era lesson: the
/// crate had `#tag` reading three different ways because three surfaces each
/// owned a copy of the grammar). This is the one underscore rule; the resolver
/// in [`scan_runs`] uses the identical expression.
pub(crate) fn underscore_flanking(chars: &[char], start: usize, end: usize) -> (bool, bool) {
    let prev = if start == 0 {
        None
    } else {
        Some(chars[start - 1])
    };
    let next = chars.get(end).copied();
    let (left, right) = flanking(prev, next);
    (
        left && (!right || is_punct(prev)),
        right && (!left || is_punct(next)),
    )
}

/// [`flanking`] for the run at `[start, end)` within `chars`.
///
/// The `*` counterpart of [`underscore_flanking`], and exposed for the same
/// reason: the HIGHLIGHTER must apply the crate's one CommonMark resolver
/// rather than guess the rule a second time. `*` takes the plain flanking test
/// with none of the underscore's intra-word strictness — `un**frigging**believable`
/// IS emphasis where `un__frigging__believable` is not.
pub(crate) fn run_flanking(chars: &[char], start: usize, end: usize) -> (bool, bool) {
    let prev = if start == 0 {
        None
    } else {
        Some(chars[start - 1])
    };
    flanking(prev, chars.get(end).copied())
}

/// Compute the valid, collapsible inline-delimiter pairs in `chars` for the
/// Visual-mode offset map: CommonMark `*`/`**` emphasis (via the shared
/// `scan_runs` + `pair` machinery, so flanking, the rule-of-three, and
/// opener/closer pairing are all honored) plus GFM `~~` strikethrough (a
/// left-flanking open paired with the next right-flanking close).
///
/// Pairs are returned sorted by opener position and never overlap, so a
/// left-to-right scan can consume them in order. Code spans, escapes, links,
/// and other masked regions are excluded just as in the formatter.
pub(crate) fn delim_pairs(chars: &[char]) -> Vec<DelimPair> {
    let mask = combined_mask(chars, None);
    let mut pairs: Vec<DelimPair> = Vec::new();

    // `*`/`**` emphasis: reuse the CommonMark delimiter-run resolution. Drop any
    // pair that straddles a link boundary (unbalanced `[`/`]` between opener and
    // closer) — CommonMark resolves links before emphasis, so such a `*` pair is
    // not real emphasis and would also wrongly suppress the link's own collapse.
    let mut runs = scan_runs(chars, &mask);
    runs.retain(|r| r.ch == '*');
    for e in pair(&mut runs) {
        if !brackets_balanced(chars, &mask, e.open_hi, e.close_lo) {
            continue;
        }
        pairs.push(DelimPair {
            open_lo: e.open_lo,
            open_hi: e.open_hi,
            close_lo: e.close_lo,
            close_hi: e.close_hi,
        });
    }

    // GFM `~~` strikethrough: scan for length-2 `~` runs and pair a
    // left-flanking opener with the next unused right-flanking closer.
    let n = chars.len();
    let mut tildes: Vec<(usize, bool, bool)> = Vec::new(); // (start, can_open, can_close)
    let mut i = 0;
    while i < n {
        if chars[i] == '~' && !mask[i] {
            let start = i;
            while i < n && chars[i] == '~' && !mask[i] {
                i += 1;
            }
            if i - start == 2 {
                let (left, right) = run_flanking(chars, start, i);
                tildes.push((start, left, right));
            }
        } else {
            i += 1;
        }
    }
    let mut open: Option<usize> = None; // index into `tildes`
    for (idx, &(_, can_open, can_close)) in tildes.iter().enumerate() {
        match open {
            Some(oi) if can_close => {
                let ostart = tildes[oi].0;
                pairs.push(DelimPair {
                    open_lo: ostart,
                    open_hi: ostart + 2,
                    close_lo: tildes[idx].0,
                    close_hi: tildes[idx].0 + 2,
                });
                open = None;
            }
            _ if can_open => open = Some(idx),
            _ => {}
        }
    }

    pairs.sort_by_key(|p| p.open_lo);
    pairs
}

/// Rewrite `_em_` → `*em*` and `__strong__` → `**strong**` wherever it is
/// provably semantics-preserving (see the module docs). Always returns a
/// string of the same character length; returns the input unchanged whenever
/// any check fails.
pub(crate) fn normalize_emphasis(text: &str) -> String {
    normalize_emphasis_masked(text, None)
}

/// [`normalize_emphasis`] with an additional caller-supplied mask of
/// untouchable characters (e.g. verbatim continuation lines inside a
/// paragraph unit). `premask`, when given, must have one entry per char.
pub(crate) fn normalize_emphasis_masked(text: &str, premask: Option<&[bool]>) -> String {
    if !text.contains('_') {
        return text.to_owned();
    }
    let chars: Vec<char> = text.chars().collect();
    let mask = combined_mask(&chars, premask);
    let mut runs = scan_runs(&chars, &mask);
    if runs.iter().all(|r| r.ch != '_') {
        return text.to_owned();
    }
    let snapshot = runs.clone();
    let events = pair(&mut runs);

    // Candidate `_` run pairs: both runs fully consumed, exclusively by each
    // other, with balanced brackets between them.
    let mut partners: Vec<Vec<usize>> = vec![Vec::new(); runs.len()];
    for e in &events {
        partners[e.opener].push(e.closer);
        partners[e.closer].push(e.opener);
    }
    let mut convert: Vec<usize> = Vec::new(); // run indices to rewrite
    for e in &events {
        let (oi, ci) = (e.opener, e.closer);
        if snapshot[oi].ch != '_' || convert.contains(&oi) {
            continue;
        }
        let fully = runs[oi].len == 0 && runs[ci].len == 0;
        let exclusive =
            partners[oi].iter().all(|&p| p == ci) && partners[ci].iter().all(|&p| p == oi);
        let content_lo = snapshot[oi].orig_pos + snapshot[oi].orig_len;
        let content_hi = snapshot[ci].orig_pos;
        if fully && exclusive && brackets_balanced(&chars, &mask, content_lo, content_hi) {
            convert.push(oi);
            convert.push(ci);
        }
    }
    if convert.is_empty() {
        return text.to_owned();
    }

    let mut out = chars.clone();
    for &ri in &convert {
        let r = &snapshot[ri];
        for c in &mut out[r.orig_pos..r.orig_pos + r.orig_len] {
            *c = '*';
        }
    }

    // Self-check: the converted text must produce the identical pairing
    // geometry, or a converted run merged/re-paired with neighbouring `*`s.
    let converted_mask = combined_mask(&out, premask);
    let mut converted_runs = scan_runs(&out, &converted_mask);
    let converted_events = pair(&mut converted_runs);
    if geometry(&converted_events) != geometry(&events) {
        return text.to_owned();
    }

    out.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn norm(s: &str) -> String {
        normalize_emphasis(s)
    }

    #[test]
    fn plain_pairs_convert() {
        assert_eq!(norm("_a_"), "*a*");
        assert_eq!(norm("__a__"), "**a**");
        assert_eq!(norm("___a___"), "***a***");
        assert_eq!(norm("x _a_ y __b__ z"), "x *a* y **b** z");
    }

    #[test]
    fn intraword_underscores_stay() {
        assert_eq!(norm("snake_case_name"), "snake_case_name");
        assert_eq!(norm("a_b _c_ d"), "a_b *c* d");
    }

    #[test]
    fn nested_inside_strong_converts() {
        assert_eq!(norm("**bold _em_**"), "**bold *em***");
        assert_eq!(norm("*em __strong__*"), "*em **strong***");
    }

    #[test]
    fn adjacent_star_run_merge_is_rejected() {
        // `*a*_b_` → `*a**b*` would re-pair as ONE emphasis (probed against
        // pulldown-cmark) — the self-check must reject it.
        assert_eq!(norm("*a*_b_"), "*a*_b_");
        assert_eq!(norm("_a_*b*"), "_a_*b*");
    }

    #[test]
    fn unmatched_and_partial_runs_stay() {
        assert_eq!(norm("_a"), "_a");
        assert_eq!(norm("a_"), "a_");
        assert_eq!(norm("__a_"), "__a_");
        assert_eq!(norm("_ a _"), "_ a _"); // ws-adjacent: never flanking
    }

    #[test]
    fn code_spans_are_inert() {
        assert_eq!(norm("`_a_`"), "`_a_`");
        assert_eq!(norm("``_a_``"), "``_a_``");
        assert_eq!(norm("`` ` `` _a_"), "`` ` `` *a*");
        // unmatched backtick is literal; emphasis still converts around it
        assert_eq!(norm("` _a_"), "` *a*");
    }

    #[test]
    fn escapes_are_inert() {
        assert_eq!(norm("\\_a\\_"), "\\_a\\_");
        assert_eq!(norm("\\__a_"), "\\_*a*")
    }

    #[test]
    fn link_machinery_is_inert() {
        assert_eq!(norm("[x](/a_b_c)"), "[x](/a_b_c)");
        assert_eq!(norm("[x][a_ref_]"), "[x][a_ref_]");
        assert_eq!(norm("<http://x/_a_>"), "<http://x/_a_>");
        assert_eq!(norm("http://x.com/_a_"), "http://x.com/_a_");
        assert_eq!(norm("mail_me_@example.com"), "mail_me_@example.com");
        assert_eq!(norm("www.x.com/_a_"), "www.x.com/_a_");
    }

    #[test]
    fn emphasis_straddling_a_link_is_rejected() {
        assert_eq!(norm("[a _b](c) d_"), "[a _b](c) d_");
        // a complete link INSIDE emphasis is fine
        assert_eq!(norm("_a [b](c) d_"), "*a [b](c) d*");
    }

    #[test]
    fn multiline_units_convert_across_softbreaks() {
        assert_eq!(norm("_a\nb_"), "*a\nb*");
    }

    #[test]
    fn no_underscores_is_a_fast_noop() {
        assert_eq!(norm("plain *text*"), "plain *text*");
        assert_eq!(norm(""), "");
    }

    #[test]
    fn idempotent_on_its_own_output() {
        for s in ["_a_ __b__ ___c___", "*a*_b_", "**bold _em_**", "__a_"] {
            let once = norm(s);
            assert_eq!(norm(&once), once, "idempotence for {s:?}");
        }
    }
}
