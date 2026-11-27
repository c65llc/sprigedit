//! Unicode property tests for the `rich_projection` offset contract (#1815).
//!
//! The core emits **character** (Unicode-scalar) offsets; the char→UTF-16
//! adaptation is re-implemented independently on the web
//! (`packages/editor/src/offset.ts`) and natively (`AmicusShell`
//! `RichPresentation.swift`), and each of those has its own generated-Unicode
//! suite cross-validating against its platform's native UTF-16 computation.
//! This file pins the *char-unit contract* those adapters assume, over
//! arbitrary Unicode — combining characters, ZWJ emoji sequences, astral-plane
//! codepoints, mixed scripts — using `proptest` (the
//! Markdown crate's property-test precedent):
//!
//!   1. **char units + boundary validity** — `source_len` is the source's
//!      `chars()` count, `rich_len` is `text`'s, and every run offset indexes
//!      the char sequence in bounds (an accidental switch to byte or UTF-16
//!      units fails here immediately).
//!   2. **well-ordered coverage** — runs are contiguous and non-overlapping
//!      over `[0, source_len)` in source space and `[0, rich_len)` in rich
//!      space (concealed runs zero-width), with no empty source runs.
//!   3. **reconstruction** — copied runs copy their source slice verbatim
//!      (equal char width), substituted runs carry their replacement, and the
//!      concatenation rebuilds `text` exactly.
//!   4. **mapping laws** — `source_to_rich` / `rich_to_source` are total,
//!      in-bounds, and monotonic over every offset, and round-trip
//!      (`rich_to_source(source_to_rich(x)) == x`) on every copied-run offset
//!      — the caret-occupiable positions.

use amicus_editor::{
    rich_projection, rich_to_source, source_to_rich, RichOpts, RichProjection, RichRunKind,
};
use proptest::prelude::*;

// ── The invariant suite (shared by every property below) ────────────────────

/// Check invariants 1–4 for one block source; returns an error description
/// (naming the offending string) instead of panicking so proptest can shrink.
fn check(src: &str, opts: &RichOpts) -> Result<(), String> {
    let p: RichProjection = rich_projection(src, opts);
    let chars: Vec<char> = src.chars().collect();
    let rich_chars: Vec<char> = p.text.chars().collect();

    // (1) char units: the totals are CHAR counts, not bytes / UTF-16 units.
    if p.source_len as usize != chars.len() {
        return Err(format!(
            "source_len {} != char count {} for {src:?}",
            p.source_len,
            chars.len()
        ));
    }
    if p.rich_len as usize != rich_chars.len() {
        return Err(format!(
            "rich_len {} != rich char count {} for {src:?} (text {:?})",
            p.rich_len,
            rich_chars.len(),
            p.text
        ));
    }

    // (2) + (3) contiguous, non-overlapping, in-bounds runs that rebuild text.
    let mut spos = 0u32;
    let mut rpos = 0u32;
    let mut rebuilt = String::new();
    for run in &p.runs {
        if run.source.start != spos {
            return Err(format!(
                "source gap/overlap at {} (expected {spos}) for {src:?}",
                run.source.start
            ));
        }
        if run.source.end <= run.source.start {
            return Err(format!("empty/inverted source run for {src:?}"));
        }
        if run.source.end as usize > chars.len() {
            return Err(format!(
                "source run end {} past char count {} for {src:?}",
                run.source.end,
                chars.len()
            ));
        }
        if run.rich.start != rpos {
            return Err(format!(
                "rich gap/overlap at {} (expected {rpos}) for {src:?}",
                run.rich.start
            ));
        }
        if run.rich.end < run.rich.start {
            return Err(format!("inverted rich run for {src:?}"));
        }
        let s_width = run.source.end - run.source.start;
        let r_width = run.rich.end - run.rich.start;
        match run.kind {
            RichRunKind::Copied => {
                if r_width != s_width {
                    return Err(format!(
                        "copied run width mismatch ({s_width} source vs {r_width} rich) for {src:?}"
                    ));
                }
                let slice: String = chars[run.source.start as usize..run.source.end as usize]
                    .iter()
                    .collect();
                let rich_slice: String = rich_chars[run.rich.start as usize..run.rich.end as usize]
                    .iter()
                    .collect();
                if slice != rich_slice {
                    return Err(format!(
                        "copied run not verbatim ({slice:?} vs {rich_slice:?}) for {src:?}"
                    ));
                }
                rebuilt.push_str(&slice);
            }
            RichRunKind::Concealed => {
                if r_width != 0 {
                    return Err(format!("concealed run has rich width for {src:?}"));
                }
            }
            RichRunKind::Substituted => {
                let sub = run.text.clone().unwrap_or_default();
                if sub.chars().count() as u32 != r_width {
                    return Err(format!(
                        "substituted run width {} != text {:?} for {src:?}",
                        r_width, sub
                    ));
                }
                rebuilt.push_str(&sub);
            }
        }
        spos = run.source.end;
        rpos = run.rich.end;
    }
    if spos != p.source_len {
        return Err(format!(
            "runs cover {spos} of {} source chars for {src:?}",
            p.source_len
        ));
    }
    if rpos != p.rich_len {
        return Err(format!(
            "runs cover {rpos} of {} rich chars for {src:?}",
            p.rich_len
        ));
    }
    if rebuilt != p.text {
        return Err(format!(
            "reconstruction {rebuilt:?} != text {:?} for {src:?}",
            p.text
        ));
    }

    // (3b) source_utf16 (#1815): each run's UTF-16 source span equals its char
    // span measured in UTF-16 units — an independent recomputation of the map the
    // core now emits so surfaces don't re-derive it. Also contiguous and covering
    // [0, total UTF-16 length].
    let mut u16_prefix = Vec::with_capacity(chars.len() + 1);
    {
        let mut acc = 0u32;
        u16_prefix.push(0u32);
        for c in &chars {
            acc += c.len_utf16() as u32;
            u16_prefix.push(acc);
        }
    }
    let total_u16 = *u16_prefix.last().unwrap();
    let mut prev_u16 = 0u32;
    for run in &p.runs {
        let want = (
            u16_prefix[run.source.start as usize],
            u16_prefix[run.source.end as usize],
        );
        if (run.source_utf16.start, run.source_utf16.end) != want {
            return Err(format!(
                "source_utf16 {:?} != expected {want:?} for run {:?} in {src:?}",
                (run.source_utf16.start, run.source_utf16.end),
                run.source
            ));
        }
        if run.source_utf16.start != prev_u16 {
            return Err(format!(
                "source_utf16 gap at {} (expected {prev_u16}) for {src:?}",
                run.source_utf16.start
            ));
        }
        prev_u16 = run.source_utf16.end;
    }
    if !p.runs.is_empty() && prev_u16 != total_u16 {
        return Err(format!(
            "source_utf16 runs cover {prev_u16} of {total_u16} UTF-16 units for {src:?}"
        ));
    }

    // (4) mapping totality + monotonicity + bounds, both directions.
    let mut prev = 0u32;
    for off in 0..=p.source_len {
        let r = source_to_rich(&p, off);
        if r > p.rich_len {
            return Err(format!(
                "source_to_rich({off}) = {r} > rich_len {} for {src:?}",
                p.rich_len
            ));
        }
        if r < prev {
            return Err(format!(
                "source_to_rich not monotonic at {off} ({prev} → {r}) for {src:?}"
            ));
        }
        prev = r;
    }
    let mut prev = 0u32;
    for off in 0..=p.rich_len {
        let s = rich_to_source(&p, off);
        if s > p.source_len {
            return Err(format!(
                "rich_to_source({off}) = {s} > source_len {} for {src:?}",
                p.source_len
            ));
        }
        if s < prev {
            return Err(format!(
                "rich_to_source not monotonic at {off} ({prev} → {s}) for {src:?}"
            ));
        }
        prev = s;
    }
    // Round-trip on every caret-occupiable (copied-run) source offset.
    for run in &p.runs {
        if run.kind != RichRunKind::Copied {
            continue;
        }
        for x in run.source.start..run.source.end {
            let r = source_to_rich(&p, x);
            let back = rich_to_source(&p, r);
            if back != x {
                return Err(format!(
                    "round-trip broke at source {x} (rich {r} → source {back}) for {src:?}"
                ));
            }
        }
    }
    Ok(())
}

fn check_both_contexts(src: &str) -> Result<(), String> {
    check(src, &RichOpts::default())?;
    check(
        src,
        &RichOpts {
            task_capture: true,
            ..RichOpts::default()
        },
    )
}

// ── Generators: Unicode atoms × markdown structure ───────────────────────────

/// Unicode atoms the adapters historically under-tested: combining marks (both
/// attached and lone), ZWJ emoji families/flags, skin-tone modifiers, astral
/// letters and symbols, mixed RTL/Indic/CJK scripts — plus ASCII and the
/// markdown-significant punctuation so delimiters land NEXT TO the hard cases.
fn unicode_atom() -> impl Strategy<Value = &'static str> {
    prop_oneof![
        // ASCII / plain
        Just("plain"),
        Just("x"),
        Just(" "),
        // Combining characters (attached and lone/orphaned)
        Just("e\u{301}"),                         // é as e + COMBINING ACUTE
        Just("o\u{308}\u{323}"),                  // o + diaeresis + dot below (stacked)
        Just("\u{301}"),                          // lone combining acute
        Just("\u{0938}\u{094D}\u{0924}\u{0947}"), // Devanagari cluster (ste)
        // ZWJ emoji sequences / variation selectors / skin tones
        Just("\u{1F469}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}"), // 👩‍👩‍👧‍👦
        Just("\u{1F3F3}\u{FE0F}\u{200D}\u{1F308}"),                           // 🏳️‍🌈
        Just("\u{1F44D}\u{1F3FD}"),                                           // 👍🏽
        Just("\u{200D}"),                                                     // lone ZWJ
        // Astral-plane codepoints
        Just("\u{1F4A1}"), // 💡
        Just("\u{1D518}"), // 𝔘 mathematical fraktur
        Just("\u{13000}"), // 𓀀 hieroglyph
        Just("\u{1F004}"), // 🀄
        // Mixed scripts (RTL, CJK, Hangul, Greek)
        Just("\u{0645}\u{0631}\u{062D}\u{0628}\u{0627}"), // مرحبا
        Just("こんにちは"),
        Just("한글"),
        Just("Ωπ"),
        // Markdown-significant punctuation inside content
        Just("*"),
        Just("`"),
        Just("["),
        Just("]"),
        Just("("),
        Just(")"),
        Just("#"),
        Just(">"),
        Just("-"),
        Just("~"),
        Just("!"),
    ]
}

/// A run of atoms — inline content that may or may not be well-formed markdown.
fn inline() -> impl Strategy<Value = String> {
    proptest::collection::vec(unicode_atom(), 0..8).prop_map(|v| v.concat())
}

/// Inline content optionally wrapped in an inline construct, so delimiters sit
/// directly against combining marks / ZWJ joiners / astral chars.
fn styled_inline() -> impl Strategy<Value = String> {
    (inline(), 0..6u8).prop_map(|(s, wrap)| match wrap {
        0 => format!("**{s}**"),
        1 => format!("*{s}*"),
        2 => format!("~~{s}~~"),
        3 => format!("`{s}`"),
        4 => format!("[{s}](https://x.example/{s})"),
        _ => s,
    })
}

/// A whole block: a block-level prefix over styled inline content, or one of
/// the affordance shapes (fence / table / image / rule).
fn block() -> impl Strategy<Value = String> {
    prop_oneof![
        (
            prop_oneof![
                Just(""),
                Just("# "),
                Just("### "),
                Just("> "),
                Just("- "),
                Just("* "),
                Just("12. "),
                Just("- [ ] "),
                Just("- [x] "),
            ],
            proptest::collection::vec(styled_inline(), 0..4)
        )
            .prop_map(|(prefix, parts)| format!("{prefix}{}", parts.join(" "))),
        // Multi-line + affordance shapes.
        inline().prop_map(|s| format!("```rust\n{s}\n```")),
        inline().prop_map(|s| format!("| {s} | b |\n| - | - |\n| {s} | d |")),
        inline().prop_map(|s| format!("![{s}](pic.png)")),
        Just("---".to_string()),
    ]
}

// ── Properties ───────────────────────────────────────────────────────────────

proptest! {
    /// Totality + full invariant suite over arbitrary Unicode scalar sequences
    /// (`\PC*` = any non-control scalars — the amicus-markdown pattern).
    #[test]
    fn invariants_hold_on_arbitrary_unicode(s in r"\PC*") {
        check_both_contexts(&s).map_err(TestCaseError::fail)?;
    }

    /// The same suite over structured markdown whose content is skewed toward
    /// the hard Unicode atoms, so the delimiter-adjacent cases get real budget.
    #[test]
    fn invariants_hold_on_structured_unicode_markdown(s in block()) {
        check_both_contexts(&s).map_err(TestCaseError::fail)?;
    }

    /// Multi-block-ish input: several structured blocks joined by newlines fed
    /// as ONE block source (the projection must stay total on unsegmented text).
    #[test]
    fn invariants_hold_on_joined_blocks(parts in proptest::collection::vec(block(), 1..4)) {
        check_both_contexts(&parts.join("\n")).map_err(TestCaseError::fail)?;
    }
}

// ── Named deterministic anchors (the issue's specific gaps) ──────────────────

/// The exact case families #1815 called out, pinned as named examples so a
/// regression is reported by name even without a proptest shrink.
#[test]
fn named_unicode_cases_hold() {
    for src in [
        // combining characters against delimiters
        "**e\u{301}**",
        "# cafe\u{301}",
        "> o\u{308}\u{323} quote",
        "- [x] fini\u{301}",
        "`\u{301}`", // lone combining mark as the only code content
        // ZWJ emoji sequences
        "**\u{1F469}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}**",
        "# \u{1F3F3}\u{FE0F}\u{200D}\u{1F308} flags",
        "- \u{1F44D}\u{1F3FD} skin tone",
        // astral-plane codepoints
        "# \u{1F4A1} idea",
        "*\u{1D518}\u{13000}*",
        "[\u{1F004}](https://x.example/\u{1F4A1})",
        // mixed scripts
        "**\u{0645}\u{0631}\u{062D}\u{0628}\u{0627}** and こんにちは",
        "> 한글 *Ωπ* text",
        "1. नमस\u{094D}त\u{0947} ordered",
    ] {
        if let Err(e) = check_both_contexts(src) {
            panic!("{e}");
        }
    }
}
