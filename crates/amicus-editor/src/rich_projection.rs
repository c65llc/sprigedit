//! Seamless-WYSIWYG ("Visual") per-block presentation (#1032) — the single
//! source of truth for the conceal/substitute policy that web (CM6) and native
//! (TextKit 2) both consume.
//!
//! Previously this policy was **duplicated**: native Swift ran a two-stage
//! transform (`RichPresentation.swift`, the core `offset_map` visual text then a
//! stage-2 conceal walk) and the web hand-rolled its own `DELIMITER_KINDS` set in
//! `rich-mode.ts`. This module folds both into ONE stage over the **block
//! source**, classified by [`crate::highlight_spans`] (so no surface-local
//! markdown rule decides what is a marker), and emits a flat run table both
//! surfaces drive without re-deriving the policy.
//!
//! ## What "seamless" means
//! Markdown markers never become visible while editing, even under the caret —
//! the departure from the old reveal-on-caret Visual mode. That behavior is
//! *surface*-side (the surface stops revealing source under the caret); this
//! module just hands every surface the same concealed presentation + the offset
//! bridge it needs. Mapping across non-copy runs is **atomic** (leading edge →
//! run's leading edge, every interior/trailing position → its trailing edge), so
//! a caret can never land inside a concealed marker — the analogue of CM6's
//! `atomicRanges` and the native stand-in-glyph convention.
//!
//! ## The policy (mirrors the former `RichPresentation.treatment`)
//! - Heading prefixes, `**`/`*`/`~~` delimiters, link brackets, link URLs, and
//!   inline-code backticks **conceal** (zero rich width). Link URLs conceal under
//!   the hybrid policy (#1032) — the surface offers a popover to edit them.
//! - A wikilink `[[id|Title]]` (#2065) shows `Title` and conceals everything
//!   else — brackets, pipe, AND the raw id. A bare `[[id]]` — or one whose Title
//!   trims empty, `[[id|]]`, which `parse_wiki_links` resolves to the id (#1151) —
//!   shows the id, because there the id IS the display text. Tapping/⌘-clicking
//!   one follows the link; the surface reads the target from the run's source
//!   range, so no raw `[[id|Title]]` is ever revealed.
//! - `> ` → `▎ ` (a bare `>` → `▎`), bullet `- `/`* `/`+ ` → `– `, and a
//!   horizontal rule → a drawn rule string **substitute**.
//! - Ordered-list markers (an authored value) and GFM task markers stay copied
//!   (visible), restyled by class.
//! - Tables and standalone images are returned as a single copied run with an
//!   [`RichAffordance`] set — the surface renders its widget / raw escape hatch
//!   instead of concealing.
//! - A paragraph-internal newline **substitutes** to one space when
//!   [`RichOpts::soft_wrap`] is on (design 029 · F2, #2674) — ON by default
//!   since 029 · session 2 · Rule 2. See `soft_break_offsets` for the seam rule.
//! - An HTML comment `<!-- … -->` **conceals** whole, delimiters and content
//!   (#3212): markdown renders a comment as nothing, and other tools mark
//!   model-written spans with `<!-- example:ai … -->` … `<!-- /example:ai -->`
//!   in the KB it shares with the Wiki. A comment alone on its line takes the
//!   line's newline with it, so it leaves no blank line. Only a closed comment
//!   outside inline code counts.
//! - The two FENCES that stay text — a code fence and a pp-block — also carry
//!   an affordance, but their **delimiter lines conceal** and their body stays
//!   live (design 016 · 1; #2590 brought the pp-block onto the same rule). The
//!   surface's head band says what the fence is; the fence does not repeat it
//!   in syntax.

use crate::blocks::line_ranges;
use crate::{
    highlight_spans, segment, BlockKind, HighlightClass, HighlightSpan, Range, RichAffordance,
    RichClass, RichOpts, RichProjection, RichRun, RichRunKind, SegmentOpts,
};
use std::collections::HashMap;

/// The fixed drawn-rule stand-in for a concealed horizontal rule (the web
/// conceals the dashes and draws the rule in CSS; a character run is the honest
/// text-engine analogue, and keeps web ↔ native byte-identical).
fn rule_text() -> String {
    "─".repeat(24)
}

/// The block-relative source ranges of the lines this projection leaves with
/// **no real text** — every run on them concealed or substituted.
///
/// A surface must keep such a line's markers VISIBLE while the caret is on it
/// (2026-09-01; spec
/// "typing markdown in Visual mode"). Two reasons, and
/// the second is the load-bearing one:
///
/// 1. **You cannot see what you are typing.** This is the A1 ruling — a bare `#`
///    concealed itself under the reader's finger — generalized from headings to
///    every marker. `>`, `> `, `- `, `# ` and `---` are all whole-line markers.
/// 2. **It corrupts the document.** A line with no real text has nothing for a
///    browser's native input to anchor to: the whole line is a replace
///    decoration, and the next character is misattributed. Typing `> quoted`
///    into an empty document produced `` ` quoted>` `` — the marker migrated to
///    the end. Deterministic in Chromium, invisible to jsdom, and latent long
///    before this spec: clicking into an existing lone `>` line reaches it too.
///    The web's block table used to hide the state by never projecting
///    freshly-typed text at all, which is the bug this spec set out to fix, so
///    the state had to be removed rather than avoided.
///
/// **A substituted run does not count as text.** `▎`, `– ` and the drawn rule
/// are stand-in glyphs the surface draws, not characters the document holds, so
/// a line of nothing but those is exactly the dangerous case.
///
/// Empty lines are never reported: there is nothing on them to replace.
///
/// The caret is deliberately NOT an input. This is a pure function of the block
/// and its projection, so a surface can memoize it per block source exactly as
/// it memoizes the projection itself, and moving the caret re-uses the answer.
/// Whether the caret is ON one of these lines is the surface's own question.
pub fn fully_replaced_lines(block_source: &str, projection: &RichProjection) -> Vec<Range> {
    line_ranges(block_source)
        .into_iter()
        .filter(|&(from, to)| to > from && !has_real_text(projection, from as u32, to as u32))
        .map(|(from, to)| Range::new(from, to))
        .collect()
}

/// Does `[from, to)` of the block source carry any COPIED character — text the
/// document actually holds, as opposed to a concealed marker or a stand-in glyph?
fn has_real_text(projection: &RichProjection, from: u32, to: u32) -> bool {
    projection.runs.iter().any(|run| {
        run.kind == RichRunKind::Copied
            && run.class != RichClass::SoftBreak
            && run.source.start < to
            && run.source.end > from
    })
}

/// Build the seamless rich presentation of one block's source.
pub fn rich_projection(block_source: &str, opts: &RichOpts) -> RichProjection {
    let chars: Vec<char> = block_source.chars().collect();
    let source_len = chars.len() as u32;

    // Code fences / pp-blocks / tables / standalone images are widget/escape-
    // hatch blocks: the surface renders the affordance rather than a treatment.
    // The two fences conceal their delimiter lines and keep their body live
    // (see `fence_runs`); the rest are one copied run over the whole source.
    //
    // Frontmatter is the exception, and it is the one this enum's own doc
    // comment already promised: "the fences themselves draw nothing at all".
    // Its run is CONCEALED, so a block of metadata occupies its source and no
    // rich width — the reading column shows nothing for it, and the typed
    // fields live in the Document inspector (design 014 · 1, made real on both
    // platforms by 016 · 4). It stays an escape-hatch affordance, so the caret
    // still reveals the raw block on entry exactly as a fence does: concealed
    // is not gone.
    let affordance = detect_affordance(block_source, opts);
    if affordance != RichAffordance::None {
        // Frontmatter is the one affordance whose source is not its
        // presentation. The others are escape hatches — the reader is meant to
        // see the bytes — but a block of YAML read as prose is the mis-render
        // design 014 · 1 opened with. It becomes its LABEL: one substituted run
        // in the metadata voice, and the typed fields live in the inspector.
        //
        // The words come from here rather than from each surface, which is the
        // point of putting it in the core at all: two surfaces inventing the
        // same sentence is how one product ends up saying it two ways.
        // A code fence conceals its DELIMITERS and keeps its body live (design
        // 016 · 1 / #2326). See `fence_runs`.
        //
        // A pp-block takes the SAME treatment (#2590). It is a fence too, and
        // the one the app is supposed to understand — so it was the only fence
        // in the language that drew its own ``` syntax as body text, on every
        // surface reading this projection. The decoration half of #1688 gap 3
        // (an elevated surface, an accent edge) had landed and the concealment
        // half had not, which left a structured widget looking like an inert
        // snippet that had spilled its wrapper. The delimiters carry no
        // information the surface does not already state: a Wiki renders the
        // typed widget in their place, and every other surface bands the block
        // exactly as it bands a code fence.
        if matches!(
            affordance,
            RichAffordance::CodeFence | RichAffordance::PpBlock
        ) {
            if let Some(mut runs) = fence_runs(&chars) {
                fill_source_utf16(&mut runs, &chars);
                let rich_len = runs
                    .iter()
                    .map(|r| r.rich.end.saturating_sub(r.rich.start))
                    .sum::<u32>();
                let text: String = runs
                    .iter()
                    .filter(|r| r.kind == RichRunKind::Copied)
                    .flat_map(|r| chars[r.source.start as usize..r.source.end as usize].iter())
                    .collect();
                return RichProjection {
                    text,
                    runs,
                    source_len,
                    rich_len,
                    affordance,
                };
            }
        }
        // The frontmatter block's substituted run.
        //
        // The block now owns its trailing blank line (see `blocks::segment`),
        // so the substitution has to say what happens to it — and the two
        // answers are the whole of design 018 · S2 · 4:
        //
        //   • **label ON** (web, iOS, anything with no metadata pane): the
        //     label KEEPS the newlines. Storage comes out byte-identical to
        //     what it was before the block owned them — label, blank line,
        //     first heading — so a surface that renders `Metadata · N keys`
        //     does not move by a pixel.
        //   • **label OFF** (Sprig Edit's macOS window, which has the
        //     inspector's Metadata pane and the header's `6 keys`): the block
        //     projects to NOTHING, newlines included, and the document opens
        //     on its title. Projecting only the label away would have left the
        //     blank line it used to sit on.
        //
        // Either way it is still one substituted run over the whole source, so
        // the block stays addressable and its offsets still map.
        //
        // The parse still gates it. A classifier and a parser disagreeing
        // should leave the bytes alone rather than blank them.
        //
        // A block that parses and states NO keys is the third answer, and it is
        // the label-OFF one (design 027 · S4 · 1): a label that names concealed
        // content is the control that opens it, so it is not printed when there
        // is nothing behind it. `Metadata · 0 keys` is a door onto an empty
        // room — 024 · 6 found it printed that way on every label-ON surface
        // since the projection shipped — and the newlines go with it for the
        // reason 018 · S2 · 4 gives: dropping only the label leaves the blank
        // line the label used to sit on. Falling back to the COPIED bytes is
        // not available either; that is the YAML-read-as-prose mis-render
        // design 014 · 1 opened with.
        let label = (affordance == RichAffordance::Frontmatter)
            .then(|| {
                let fm = crate::frontmatter::parse(block_source)?;
                Some(match frontmatter_label(&fm) {
                    Some(label) if opts.frontmatter_label => {
                        format!("{label}{}", trailing_newlines(block_source))
                    }
                    _ => String::new(),
                })
            })
            .flatten();
        let rich_text = label.clone().unwrap_or_else(|| block_source.to_string());
        let rich_len = rich_text.chars().count() as u32;
        let mut runs = if source_len > 0 {
            vec![RichRun {
                source: Range::new(0, source_len as usize),
                source_utf16: Range::new(0, 0), // filled by fill_source_utf16
                rich: Range::new(0, rich_len as usize),
                kind: if label.is_some() {
                    RichRunKind::Substituted
                } else {
                    RichRunKind::Copied
                },
                class: if label.is_some() {
                    RichClass::FrontmatterLabel
                } else {
                    RichClass::Plain
                },
                text: label,
                heading_level: None,
            }]
        } else {
            Vec::new()
        };
        fill_source_utf16(&mut runs, &chars);
        return RichProjection {
            text: rich_text,
            runs,
            source_len,
            rich_len,
            affordance,
        };
    }

    let spans = highlight_spans(block_source, &opts.highlight_opts());
    // The paragraph-internal newlines this block projects as spaces (#2674).
    // Empty unless `opts.soft_wrap` is on, so the default path pays one
    // early-return for it.
    let soft_breaks = soft_break_offsets(block_source, opts);
    let setext_seams = setext_seam_offsets(&chars, &spans);
    let needs_footnote_ordinals = spans.iter().any(|span| {
        matches!(
            span.kind,
            HighlightClass::FootnoteRef | HighlightClass::FootnoteDefMarker
        )
    });
    let mut footnote_ordinals = HashMap::with_capacity(if needs_footnote_ordinals {
        opts.footnote_labels.len()
    } else {
        0
    });
    if needs_footnote_ordinals {
        for (index, label) in opts.footnote_labels.iter().enumerate() {
            footnote_ordinals.entry(label.as_str()).or_insert(index + 1);
        }
    }
    let mut runs: Vec<RichRun> = Vec::with_capacity(spans.len());
    let mut text = String::new();
    let mut rich: usize = 0;

    let hidden = comment_ranges(&chars, &spans);
    for (sp, concealed) in split_hidden(&spans, &hidden) {
        let sp = &sp;
        if concealed {
            runs.push(RichRun {
                source: sp.range,
                source_utf16: Range::new(0, 0), // filled by fill_source_utf16
                rich: Range::new(rich, rich),
                kind: RichRunKind::Concealed,
                class: RichClass::Plain,
                text: None,
                heading_level: None,
            });
            continue;
        }
        let (kind, class, sub) = treatment(
            sp,
            &chars,
            &soft_breaks,
            &setext_seams,
            opts,
            &footnote_ordinals,
        );
        let s = sp.range.start as usize;
        let e = sp.range.end as usize;
        match kind {
            RichRunKind::Copied => {
                // In the task quick-add capture context (#1075), split a plain
                // body run on its facet tokens so `!due`/`>defer`/`~estimate`/
                // `*energy` render as inline accent-tint pills. Everything else
                // (styled content runs, non-capture contexts) copies whole.
                if opts.task_capture && class == RichClass::Plain {
                    rich = push_capture_run(&mut runs, &mut text, &chars, s, e, rich);
                    continue;
                }
                let len = e - s;
                for &c in &chars[s..e] {
                    text.push(c);
                }
                runs.push(RichRun {
                    source: sp.range,
                    source_utf16: Range::new(0, 0), // filled by fill_source_utf16
                    rich: Range::new(rich, rich + len),
                    kind,
                    class,
                    text: None,
                    heading_level: sp.heading_level,
                });
                rich += len;
            }
            RichRunKind::Concealed => {
                runs.push(RichRun {
                    source: sp.range,
                    source_utf16: Range::new(0, 0), // filled by fill_source_utf16
                    rich: Range::new(rich, rich),
                    kind,
                    class,
                    text: None,
                    heading_level: None,
                });
            }
            RichRunKind::Substituted => {
                let replacement = sub.unwrap_or_default();
                let len = replacement.chars().count();
                text.push_str(&replacement);
                runs.push(RichRun {
                    source: sp.range,
                    source_utf16: Range::new(0, 0), // filled by fill_source_utf16
                    rich: Range::new(rich, rich + len),
                    kind,
                    class,
                    text: Some(replacement),
                    heading_level: None,
                });
                rich += len;
            }
        }
    }

    fill_source_utf16(&mut runs, &chars);
    RichProjection {
        text,
        runs,
        source_len,
        rich_len: rich as u32,
        affordance,
    }
}

/// The char ranges of the block's HTML comments (#3212): `<!--` up to the
/// first `-->` after it, never one that opens inside inline code, and never an
/// unclosed one. A comment that is its line's only content also takes that
/// line's newline (the one after it; at the block's end, the one before the
/// comment lines that end it), so the reading column shows no empty line where
/// it was. Sorted and disjoint, found in one pass.
fn comment_ranges(chars: &[char], spans: &[HighlightSpan]) -> Vec<(usize, usize)> {
    let at = |i: usize, pat: &[char]| chars.get(i..i + pat.len()) == Some(pat);
    let (open, shut) = (['<', '!', '-', '-'], ['-', '-', '>']);
    // Which chars are inline code, marked once so the scan stays linear.
    let mut code = vec![false; chars.len()];
    for sp in spans.iter().filter(|sp| {
        matches!(
            sp.kind,
            HighlightClass::CodeContent | HighlightClass::InlineCodeDelimiter
        )
    }) {
        let end = (sp.range.end as usize).min(chars.len());
        for c in code.iter_mut().take(end).skip(sp.range.start as usize) {
            *c = true;
        }
    }
    let mut out: Vec<(usize, usize)> = Vec::new();
    let mut i = 0;
    // Backslashes immediately before `i`, counted as the scan goes (linear).
    let mut slashes = 0usize;
    while i + open.len() <= chars.len() {
        // `\<!--` is literal text: an odd run of backslashes escapes the `<`.
        if !at(i, &open) || code[i] || slashes % 2 == 1 {
            slashes = if chars[i] == '\\' { slashes + 1 } else { 0 };
            i += 1;
            continue;
        }
        let Some(close) = (i + open.len()..chars.len()).find(|&j| at(j, &shut)) else {
            break;
        };
        let (from, mut to) = (i, close + shut.len());
        let line_start = from == 0 || chars[from - 1] == '\n';
        if line_start && chars.get(to) == Some(&'\n') {
            to += 1;
        }
        // Sorted and disjoint: comment lines in a row join into one range.
        match out.last_mut() {
            Some(last) if from <= last.1 => last.1 = last.1.max(to),
            _ => out.push((from, to)),
        }
        i = close + shut.len();
        slashes = 0;
    }
    // Comment lines that end the block take the newline before them, so the
    // last line of text keeps no trailing break.
    if let Some(last) = out.last_mut() {
        if last.1 == chars.len() && last.0 > 0 && chars[last.0 - 1] == '\n' {
            last.0 -= 1;
        }
    }
    out
}

/// `source` with its HTML comments removed by the same rule the projection
/// conceals them by ([`comment_ranges`]): for a surface that shows a block's
/// raw inline markdown rather than its projection (a native read view's
/// paragraph, a home excerpt), so a comment reads as nothing there too.
pub fn strip_html_comments(source: &str) -> String {
    if !source.contains("<!--") {
        return source.to_string();
    }
    let chars: Vec<char> = source.chars().collect();
    let spans = highlight_spans(source, &RichOpts::default().highlight_opts());
    // The ranges are sorted and disjoint: copy the gaps between them.
    let mut out = String::with_capacity(source.len());
    let mut at = 0;
    for (from, to) in comment_ranges(&chars, &spans) {
        out.extend(&chars[at..from]);
        at = to;
    }
    out.extend(&chars[at..]);
    out
}

/// `spans` cut at the `hidden` ranges (sorted, disjoint): each piece paired
/// with whether it lies inside one. A span no range touches comes back whole.
/// Spans arrive in source order, so one cursor walks the ranges.
fn split_hidden(spans: &[HighlightSpan], hidden: &[(usize, usize)]) -> Vec<(HighlightSpan, bool)> {
    let mut out = Vec::with_capacity(spans.len() + 2 * hidden.len());
    let mut k = 0;
    for sp in spans {
        let (s, e) = (sp.range.start as usize, sp.range.end as usize);
        while k < hidden.len() && hidden[k].1 <= s {
            k += 1;
        }
        if s == e || hidden.get(k).is_none_or(|&(a, _)| a >= e) {
            out.push((*sp, false));
            continue;
        }
        let piece = |a: usize, b: usize, inside: bool| {
            let mut p = *sp;
            p.range = Range::new(a, b);
            (p, inside)
        };
        let mut at = s;
        let mut j = k;
        while at < e {
            match hidden.get(j) {
                Some(&(a, b)) if a < e => {
                    if at < a {
                        out.push(piece(at, a, false));
                    }
                    let to = b.min(e);
                    out.push(piece(at.max(a), to, true));
                    at = to;
                    if b <= e {
                        j += 1;
                    }
                }
                _ => {
                    out.push(piece(at, e, false));
                    at = e;
                }
            }
        }
    }
    out
}

/// Fill every run's `source_utf16` from its char-offset `source`, using one
/// prefix table of cumulative UTF-16 code units over `chars` (a char at index `i`
/// contributes `len_utf16()` units — 1 for BMP, 2 for an astral scalar). This is
/// the SINGLE place the char→UTF-16 map is computed; the surfaces (#1815) read
/// the result instead of re-deriving it (`packages/editor/src/offset.ts`,
/// `AmicusShell/RichPresentation.swift`).
fn fill_source_utf16(runs: &mut [RichRun], chars: &[char]) {
    // `prefix[i]` = UTF-16 units in `chars[..i]`; `prefix[chars.len()]` is the
    // total UTF-16 length. Offsets are clamped into the table (run bounds are
    // always in `[0, chars.len()]`, so the lookup is total either way).
    let mut prefix = Vec::with_capacity(chars.len() + 1);
    let mut u16 = 0u32;
    prefix.push(0u32);
    for c in chars {
        u16 += c.len_utf16() as u32;
        prefix.push(u16);
    }
    let at = |char_off: u32| prefix[(char_off as usize).min(prefix.len() - 1)];
    for run in runs.iter_mut() {
        run.source_utf16 = Range {
            start: at(run.source.start),
            end: at(run.source.end),
        };
    }
}

/// Emit the runs for one plain body slice `chars[s..e]` in the task-capture
/// context (#1075): split it on facet tokens so each `!due`/`>defer`/`~estimate`/
/// `*energy` token becomes a copied [`RichClass::FacetPill`] run and the gaps stay
/// [`RichClass::Plain`]. Returns the updated rich cursor.
///
/// The token shape mirrors the capture grammar's scanner (`amicus-records`'s
/// `strip_tokens`): a sigil in `!>~*` at a **word boundary** (slice start or after
/// whitespace) followed by a run of non-whitespace. This is **structural**
/// recognition only — it does not resolve the argument (`!fri` vs `!nope`), so the
/// pill marks "this is a facet token" while the surface's footer/legend (driven by
/// the real `parse_capture`) remain the source of truth for *resolved* values. The
/// pill is a copied run, so the caret edits the token character-for-character.
fn push_capture_run(
    runs: &mut Vec<RichRun>,
    text: &mut String,
    chars: &[char],
    s: usize,
    e: usize,
    mut rich: usize,
) -> usize {
    let emit = |runs: &mut Vec<RichRun>,
                text: &mut String,
                rich: &mut usize,
                a: usize,
                b: usize,
                class: RichClass| {
        if b <= a {
            return;
        }
        let len = b - a;
        for &c in &chars[a..b] {
            text.push(c);
        }
        runs.push(RichRun {
            source: Range::new(a, b),
            source_utf16: Range::new(0, 0), // filled by fill_source_utf16
            rich: Range::new(*rich, *rich + len),
            kind: RichRunKind::Copied,
            class,
            text: None,
            heading_level: None,
        });
        *rich += len;
    };

    let mut plain_start = s;
    let mut i = s;
    while i < e {
        // A facet token opens at a sigil sitting at a word boundary: the slice
        // start, or immediately after whitespace.
        let is_sigil = matches!(chars[i], '!' | '>' | '~' | '*');
        let at_boundary = i == s || chars[i - 1].is_whitespace();
        if is_sigil && at_boundary {
            // The argument is a run of non-whitespace after the sigil.
            let arg_start = i + 1;
            let mut j = arg_start;
            while j < e && !chars[j].is_whitespace() {
                j += 1;
            }
            if j > arg_start {
                // Flush the plain gap before the token, then the pill itself.
                emit(runs, text, &mut rich, plain_start, i, RichClass::Plain);
                emit(runs, text, &mut rich, i, j, RichClass::FacetPill);
                plain_start = j;
                i = j;
                continue;
            }
        }
        i += 1;
    }
    emit(runs, text, &mut rich, plain_start, e, RichClass::Plain);
    rich
}

/// The conceal/substitute treatment for one classified span — the policy mirror
/// of the former Swift `RichPresentation.treatment`, but over the **full**
/// source spans (the delimiter classes the core map used to collapse in stage 1
/// are handled here too). `chars` is the block source for the task/ordered probe.
/// Has an ATX prefix's separating space been typed yet? The gate on concealing
/// a heading marker (see the `C::HeadingMarker` arm below).
///
/// [`crate::blocks::heading_level`] admits a prefix followed by "a space **or
/// end of line**", and those two halves are exactly the committed and the
/// in-flight heading: the second is a heading only because the line has not
/// been finished yet. A tab does not separate here, by the same crate-wide rule.
fn marker_is_committed(chars: &[char], span: &HighlightSpan) -> bool {
    let end = (span.range.end as usize).min(chars.len());
    let start = (span.range.start as usize).min(end);
    chars[start..end].last() == Some(&' ')
}

fn treatment(
    span: &HighlightSpan,
    chars: &[char],
    soft_breaks: &[u32],
    setext_seams: &[u32],
    opts: &RichOpts,
    footnote_ordinals: &HashMap<&str, usize>,
) -> (RichRunKind, RichClass, Option<String>) {
    use HighlightClass as C;
    match span.kind {
        // The newline before a setext underline conceals WITH the underline
        // (036 · R19 · 1), so `Title\n===` projects to `Title` exactly as
        // `# Title` does. A concealed run, never a soft break: the seam's own
        // rules (`soft_break_offsets`) refuse this newline on purpose.
        C::BodyText if is_newline_at(span, setext_seams) => {
            (RichRunKind::Concealed, RichClass::Plain, None)
        }
        // A paragraph-internal newline, when the reader has asked for soft wrap
        // (#2674). `soft_break_offsets` has already decided WHICH newlines
        // qualify — this arm only spends the answer, because the decision needs
        // the block's line structure and a span knows nothing about the line it
        // ends. The list is empty whenever `soft_wrap` is off, so the arm
        // cannot fire by accident.
        C::BodyText if is_soft_break(span, soft_breaks) => (
            RichRunKind::Substituted,
            RichClass::SoftBreak,
            Some(" ".to_string()),
        ),
        // An ATX prefix disappears — but ONLY once its space has been typed.
        //
        // `#` alone is a valid empty ATX heading to CommonMark and to
        // `segment`, so concealing on the sigil alone made the character
        // VANISH the instant the reader pressed it: you could not watch `#`,
        // `##`, `###` accumulate, which is the one thing that made typing
        // markdown in Visual mode feel broken rather than seamless
        // (spec "typing markdown in Visual mode", A1).
        //
        // The space is the author's commit. Before it the marker is still
        // being composed and stays visible — at HEADING scale, so the line
        // announces what it has become; after it, `# `, `## `, `# H` all
        // conceal exactly as they always did. A heading whose text is deleted
        // back to a bare `#` re-reveals its marker, which is honest: it is the
        // only thing left on the line, and a line that shows nothing at all
        // cannot be edited back out of being a heading.
        //
        // A setext underline has no such moment — it is a marker only once the
        // whole line is a pure run, and a pure run is already committed — so
        // it conceals whole, like the ATX prefix it is the twin of.
        C::HeadingMarker if is_setext_underline(chars, span) => {
            (RichRunKind::Concealed, RichClass::Plain, None)
        }
        C::HeadingMarker if !marker_is_committed(chars, span) => {
            (RichRunKind::Copied, RichClass::HeadingText, None)
        }

        // Markers that disappear entirely.
        C::HeadingMarker
        | C::BoldDelimiter
        | C::ItalicDelimiter
        | C::StrikeDelimiter
        | C::LinkBracket
        | C::LinkUrl
        | C::WikilinkBracket
        | C::MarkDelimiter
        | C::MathDelimiter
        | C::InlineCodeDelimiter => (RichRunKind::Concealed, RichClass::Plain, None),

        // A wikilink's target id (#2065): the DISPLAY text of a bare `[[id]]`,
        // but pure apparatus in `[[id|Title]]` — where the Title is the display
        // and the raw id must never surface (the tap/click that follows the link
        // would otherwise reveal `[[id|Title]]` under the caret). It conceals only
        // when a REAL Title stands in for it: an empty or whitespace-only title
        // (`[[id|]]`) falls back to the id, exactly as `parse_wiki_links` does
        // (#1151) — concealing it there would render the link as nothing at all.
        C::WikilinkTarget => {
            if has_display_title(chars, span.range.end as usize) {
                (RichRunKind::Concealed, RichClass::Plain, None)
            } else {
                (RichRunKind::Copied, RichClass::WikilinkText, None)
            }
        }
        C::WikilinkText => (RichRunKind::Copied, RichClass::WikilinkText, None),

        // Content runs copy verbatim, styled by class.
        C::HeadingText => (RichRunKind::Copied, RichClass::HeadingText, None),
        C::BoldContent => (RichRunKind::Copied, RichClass::BoldContent, None),
        C::ItalicContent => (RichRunKind::Copied, RichClass::ItalicContent, None),
        C::StrikeContent => (RichRunKind::Copied, RichClass::StrikeContent, None),
        C::CodeContent => (RichRunKind::Copied, RichClass::CodeContent, None),
        C::LinkText => (RichRunKind::Copied, RichClass::LinkText, None),
        C::QuoteText => (RichRunKind::Copied, RichClass::QuoteText, None),
        // A `#hashtag` stays wholly visible (sigil + word chars), tinted (#2001).
        C::Hashtag => (RichRunKind::Copied, RichClass::Hashtag, None),

        // Marks (design 014 · 4). Content copies; the surface washes, raises or
        // lowers it. The delimiters conceal with the rest above.
        C::HighlightContent => (RichRunKind::Copied, RichClass::HighlightMark, None),
        C::SuperscriptContent => (RichRunKind::Copied, RichClass::Superscript, None),
        C::SubscriptContent => (RichRunKind::Copied, RichClass::Subscript, None),

        // Inline math: the TeX rides in the run and the surface renders OVER it — 014 · 3 wave 3
        // staged a runtime everywhere (KaTeX, SwiftMath, CSharpMath), so this run is not the
        // render but the fallback each surface shows under the caret and when a parse fails.
        //
        // SUBSTITUTED, and the substitution is the TeX ITSELF (029 · session 1 · Rule 3). That
        // reads like a no-op and is not: in this module a copied run maps one-to-one and a
        // non-copy run is ATOMIC (see the header, and `source_to_rich`). Copied, every one of
        // `\Delta = h_{obs} - h_{pred}`'s thirty-odd characters was individually addressable
        // while the reader saw a handful of typeset glyphs — arrowing through the formula
        // stepped through characters that are not on screen. Substituted, the caret snaps to the
        // run's edge and the formula is one object in the text flow, which is what it looks like.
        //
        // Identity substitution is what keeps 014 · 3 wave 3 intact: the run still carries the
        // raw TeX, so the fallback is untouched and nothing about the staged runtimes changes.
        // What changes is traversal, and only traversal. Editing the TeX is then the block's raw
        // reveal — the same answer a fence and inline code already give.
        C::MathContent => (
            RichRunKind::Substituted,
            RichClass::MathInline,
            Some(between(chars, span, 0, 0)),
        ),

        // A footnote reference becomes its ordinal — the whole `[^label]`
        // substituted by one number. The file has no numbers in it; this is the
        // only place they exist.
        C::FootnoteRef if opts.footnote_labels.is_empty() => {
            (RichRunKind::Copied, RichClass::Plain, None)
        }
        C::FootnoteRef => {
            let label = between(chars, span, 2, 1);
            (
                RichRunKind::Substituted,
                RichClass::FootnoteRef,
                Some(ordinal_text(footnote_ordinals, &label)),
            )
        }

        // A definition's `[^label]: ` becomes a hanging ordinal. The rest of
        // the line is prose and projects as prose, which is what ends the
        // half-projected line: no more `[^1]:` sitting raw beside concealed
        // `**bold**` on the same line.
        C::FootnoteDefMarker if opts.footnote_labels.is_empty() => {
            (RichRunKind::Copied, RichClass::Plain, None)
        }
        C::FootnoteDefMarker => {
            let label = between(
                chars,
                span,
                2,
                if trailing_space(chars, span) { 3 } else { 2 },
            );
            (
                RichRunKind::Substituted,
                RichClass::FootnoteMarker,
                Some(ordinal_text(footnote_ordinals, &label)),
            )
        }

        // Frontmatter only reaches here when it is NOT the leading block — i.e.
        // never, since `detect_affordance` claims it. Copied for safety.
        C::FrontmatterFence | C::FrontmatterKey | C::FrontmatterValue => {
            (RichRunKind::Copied, RichClass::Plain, None)
        }

        // `> ` → quote bar (bare `>` keeps just the bar).
        C::QuoteMarker => {
            let has_space = span.range.end - span.range.start >= 2;
            let bar = if has_space { "▎ " } else { "▎" };
            (
                RichRunKind::Substituted,
                RichClass::QuoteBar,
                Some(bar.to_string()),
            )
        }

        // The whole rule line draws as a fixed rule string.
        C::HorizontalRule => (RichRunKind::Substituted, RichClass::Rule, Some(rule_text())),

        // List markers: task / ordered stay visible; bullets become `– `.
        C::ListMarker => {
            let start = span.range.start as usize;
            let end = span.range.end as usize;
            if is_task_marker(chars, end) {
                (RichRunKind::Copied, RichClass::TaskMarker, None)
            } else if start < chars.len() && chars[start].is_ascii_digit() {
                (RichRunKind::Copied, RichClass::OrderedMarker, None)
            } else {
                (
                    RichRunKind::Substituted,
                    RichClass::BulletMarker,
                    Some("– ".to_string()),
                )
            }
        }

        // CodeFence / table classes only occur in affordance blocks (handled
        // before `treatment`); BodyText and anything else copies as plain.
        _ => (RichRunKind::Copied, RichClass::Plain, None),
    }
}

/// Whether this span is exactly one of the newlines `soft_break_offsets`
/// claimed. The scanner emits every line's terminating `\n` as its own 1-char
/// [`HighlightClass::BodyText`] span, so the match is on the offset alone.
fn is_soft_break(span: &HighlightSpan, soft_breaks: &[u32]) -> bool {
    is_newline_at(span, soft_breaks)
}

/// Whether this 1-char span sits at one of `offsets` — the shape both the
/// soft-break and the setext-seam lists share (every line's `\n` is its own
/// 1-char `BodyText` span, so the offset alone identifies it).
fn is_newline_at(span: &HighlightSpan, offsets: &[u32]) -> bool {
    span.range.end == span.range.start + 1 && offsets.contains(&span.range.start)
}

/// Whether a `HeadingMarker` span is a setext underline rather than an ATX
/// prefix: its first non-space character is `=` or `-`, never `#`.
fn is_setext_underline(chars: &[char], span: &HighlightSpan) -> bool {
    span.kind == HighlightClass::HeadingMarker
        && chars[(span.range.start as usize).min(chars.len())
            ..(span.range.end as usize).min(chars.len())]
            .iter()
            .find(|c| **c != ' ')
            .is_some_and(|c| matches!(c, '=' | '-'))
}

/// The offset of every newline that precedes a setext underline (036 · R19),
/// so `treatment` can conceal it with the underline. Read off the spans the
/// highlighter already classified, so this can never disagree with it about
/// which `---` is an underline and which is a rule.
fn setext_seam_offsets(chars: &[char], spans: &[HighlightSpan]) -> Vec<u32> {
    spans
        .iter()
        .filter(|s| is_setext_underline(chars, s))
        .filter_map(|s| {
            let start = s.range.start as usize;
            (start > 0 && chars[start - 1] == '\n').then(|| (start - 1) as u32)
        })
        .collect()
}

/// The character offsets of every newline in `block_source` that is a CommonMark
/// **soft break** — a newline inside one paragraph's inline content — and may
/// therefore project as a space under [`RichOpts::soft_wrap`] (design 029 · F2,
/// #2674). Empty when the option is off, which is the default.
///
/// The seam has to be earned, not assumed, and the reason is that `highlight.rs`
/// emits that same 1-char `BodyText` newline span for EVERY line kind —
/// frontmatter, closing fence, heading, rule, quote, list item, table row,
/// paragraph. A blanket "a lone `\n` becomes a space" would run `- a` into
/// `- b`, run a heading into the prose beneath it, and run two quote lines
/// together. CommonMark is narrower than that: a soft break exists only where
/// the FOLLOWING line continues the same paragraph.
///
/// So three questions, and all three predicates already existed rather than
/// being invented here:
///
///   1. **Did the author write a break?** [`crate::export::has_hard_break`] —
///      two trailing spaces or a trailing backslash. A break in the bytes is
///      not a soft break and survives untouched (#2674's own scope note).
///   2. **Is the line paragraph prose?** [`crate::format::interrupts_lazy_paragraph`]
///      is the repo's answer to "is this line a block opener" (thematic break,
///      ATX heading, fence open, quote line, HTML block, list marker). A line
///      that opens a block is not a paragraph line, so it has no soft break to
///      give.
///   3. **Does the next line continue it?** The same predicate from the other
///      end, plus [`crate::format::rule_or_setext`] so a `===` underline is not
///      swallowed into the line it underlines, plus "not blank" — a blank line
///      ends the paragraph, and blocks are segmented on blank lines anyway.
///   4. **Is either line a table row?** [`crate::highlight::is_table_row`]. The
///      one question the first three do not already cover; see the comment on
///      that clause for why it is asked separately.
///
/// **Scope, deliberately (#2674):** this is PARAGRAPHS only. Lazy continuation
/// inside a blockquote (`> a\n> b`) and inside a list item (`- a\n  b`) is the
/// same reader-facing complaint, but joining those correctly means also
/// deciding what happens to the continuation line's `> ` marker or its indent —
/// characters that are apparatus on one line and would become mid-sentence
/// noise on the joined one. That is a projection change of its own, not a
/// clause here, so question 2 rejects a quote/list line outright and the two
/// stay exactly as they render today.
fn soft_break_offsets(block_source: &str, opts: &RichOpts) -> Vec<u32> {
    if !opts.soft_wrap {
        return Vec::new();
    }
    let chars: Vec<char> = block_source.chars().collect();
    let lines = crate::blocks::line_ranges(block_source);
    let mut out = Vec::new();
    // The last entry of `line_ranges` has no newline after it, so it can never
    // carry a seam — hence `windows(2)` over the pairs rather than the lines.
    for pair in lines.windows(2) {
        let (ls, le) = pair[0];
        let (ns, ne) = pair[1];
        let line: String = chars[ls..le].iter().collect();
        let next: String = chars[ns..ne].iter().collect();
        if is_soft_break_seam(&line, &next, opts.tab_width) {
            out.push(le as u32);
        }
    }
    out
}

/// Whether the newline between `line` and `next` is a paragraph-internal soft
/// break. See `soft_break_offsets` for why each clause is here.
fn is_soft_break_seam(line: &str, next: &str, tab_width: u32) -> bool {
    // A CRLF document is not handled anywhere else in this projection either;
    // leaving the seam alone keeps the stray `\r` out of the middle of a
    // joined sentence, at the cost of a break a CRLF author would rather not
    // have. Conservative on purpose.
    if line.ends_with('\r') {
        return false;
    }
    // 1. A break the author wrote stays a break.
    if crate::export::has_hard_break(line) {
        return false;
    }
    // 1b. Inside a LIST the next item is a new item whatever its number.
    //     `interrupts_lazy_paragraph` below answers CommonMark's question
    //     about a PARAGRAPH — only `1.` may interrupt one — but a seam whose
    //     upper line is itself an item is a seam between two items, and
    //     `2. Second` starts one (036 · finding 18, `03-lists-and-return.md`).
    if crate::format::list_marker(line, tab_width).is_some()
        && crate::format::list_marker(next, tab_width).is_some_and(|m| !m.content_empty)
    {
        return false;
    }
    // 2. This line has to be paragraph prose to have a soft break to give.
    if line.trim().is_empty() || crate::format::interrupts_lazy_paragraph(line, tab_width) {
        return false;
    }
    // 3. …and the next line has to continue the same paragraph.
    if next.trim().is_empty()
        || crate::format::interrupts_lazy_paragraph(next, tab_width)
        || crate::format::rule_or_setext(next)
    {
        return false;
    }
    // 4. Neither may be a table row. `interrupts_lazy_paragraph` says "no" for
    //    one on purpose (renderers diverge, and its callers read "no" as doubt
    //    and preserve) — a seam that joined on doubt would read the same answer
    //    backwards. Segmentation splits a table into its own block, so this is
    //    a guard against a caller projecting an unsegmented span, not a shape
    //    the editor produces on its own.
    if crate::highlight::is_table_row(line) || crate::highlight::is_table_row(next) {
        return false;
    }
    true
}

/// The label inside a bracketed footnote token: the span minus `lead` opening
/// characters (`[^`) and `trail` closing ones (`]` or `]: `).
fn between(chars: &[char], span: &HighlightSpan, lead: usize, trail: usize) -> String {
    let s = (span.range.start as usize + lead).min(chars.len());
    let e = (span.range.end as usize).saturating_sub(trail).max(s);
    chars[s..e.min(chars.len())].iter().collect()
}

/// Does this `[^label]:` marker span include the space after its colon?
fn trailing_space(chars: &[char], span: &HighlightSpan) -> bool {
    let e = span.range.end as usize;
    e > 0 && chars.get(e - 1) == Some(&' ')
}

/// An EMPTY [`RichOpts::footnote_labels`] means the surface has not adopted
/// footnotes at all — it is not the same thing as "this label has no note", and
/// the two must not be conflated. Without an ordinal table there is no honest
/// number to show, so every footnote span copies verbatim and the document
/// reads exactly as it did before the pass: `[^1]` renders `[^1]`.
///
/// The alternative — substituting a dash — would silently replace a reference
/// with a mark that means "nothing points here", on every surface that had not
/// yet wired the table. Raw is the right default; a dash is a claim.
///
/// The text a footnote run is substituted by: its 1-based position in the
/// document's label order, or `–` for a definition nothing references.
///
/// An en-dash rather than a number, and rather than nothing, because the note
/// is still there: the author left it in the file, Edit does not tidy the foot
/// of a document, and a blank gutter would read as a rendering failure.
fn ordinal_text(ordinals: &HashMap<&str, usize>, label: &str) -> String {
    ordinals
        .get(label)
        .map_or_else(|| "–".to_string(), ToString::to_string)
}

/// Does the wikilink whose id ends at `target_end` author a Title that is worth
/// displaying? I.e. a `|` directly after the id, followed by something that does
/// not trim empty before the closing `]`. The structural twin of the highlighter's
/// own rule (which classifies a blank title as apparatus, not text) — so the id
/// conceals exactly when a Title takes its place on screen.
fn has_display_title(chars: &[char], target_end: usize) -> bool {
    if chars.get(target_end) != Some(&'|') {
        return false;
    }
    chars[target_end + 1..]
        .iter()
        .take_while(|&&c| c != ']')
        .any(|c| !c.is_whitespace())
}

/// The GFM task probe (`[ ] ` / `[x] ` / `[X] ` directly after the list marker),
/// matching the former Swift `isTaskMarker` and the web's `/^\[[ xX]\] /`.
fn is_task_marker(chars: &[char], marker_end: usize) -> bool {
    let Some(box_) = chars.get(marker_end..marker_end + 3) else {
        return false;
    };
    if box_[0] != '[' || !matches!(box_[1], ' ' | 'x' | 'X') || box_[2] != ']' {
        return false;
    }
    // `[ ] label`, or the bare `[ ]` that ends its line — an empty task item,
    // as on GitHub (2026-09-11; D-97). `[ ]a` is a bullet's text.
    matches!(chars.get(marker_end + 3), None | Some(' ') | Some('\n'))
}

/// Whether the block is a single standalone image paragraph (`![alt](src)`) —
/// the surface renders an image attachment for it (the native
/// `ImageAttachmentRenderer` intent, made the single source of truth here).
///
/// The image span must cover the ENTIRE trimmed block (#1802): the old
/// starts-with/ends-with probe classified `![alt](pic.png) more prose (aside)`
/// as an image, swallowing the trailing prose into the widget. Alt text is
/// scanned with bracket depth (nested `[…]` allowed), the destination with
/// paren depth (CommonMark allows balanced parens in the URL); `\` escapes the
/// next character in both.
fn is_standalone_image(block_source: &str) -> bool {
    let t = block_source.trim();
    if t.contains('\n') || !t.starts_with("![") {
        return false;
    }
    let chars: Vec<char> = t.chars().collect();
    // Alt text: from after `![` to the bracket-balanced closing `]`.
    let mut i = 2;
    let mut bracket_depth = 1u32;
    while i < chars.len() && bracket_depth > 0 {
        match chars[i] {
            '\\' => i += 1,
            '[' => bracket_depth += 1,
            ']' => bracket_depth -= 1,
            _ => {}
        }
        i += 1;
    }
    if bracket_depth > 0 || i >= chars.len() || chars[i] != '(' {
        return false;
    }
    // Destination: from after `(` to the paren-balanced closing `)`.
    let mut j = i + 1;
    let mut paren_depth = 1u32;
    while j < chars.len() && paren_depth > 0 {
        match chars[j] {
            '\\' => j += 1,
            '(' => paren_depth += 1,
            ')' => paren_depth -= 1,
            _ => {}
        }
        j += 1;
    }
    // Standalone iff the destination closes AND nothing follows it.
    paren_depth == 0 && j == chars.len()
}

/// A fence's runs: the delimiters CONCEALED, the body live (design 016 · 1).
///
/// Used by both fences whose content the reader is meant to see verbatim — a
/// code fence and a pp-block (#2590). The only real syntax in either is the two
/// delimiter lines and the info string, so those conceal — the surface's head
/// band carries the language, or the typed widget stands in for the whole block
/// — and the lines between stay copied, live, editable text. 013 · 2.3 holds:
/// every glyph inside is still text under the caret.
///
/// Only the delimiter TEXT conceals, never its trailing newline. Collapsing the
/// line break would merge the delimiter line into the code and make the block
/// impossible to leave by arrowing — the same rule the web's per-line
/// decorations keep, now stated once, here, for both.
///
/// `None` when the block does not look like a fence after all (an affordance
/// classifier and a line scan disagreeing should leave the bytes alone).
fn fence_runs(chars: &[char]) -> Option<Vec<RichRun>> {
    let lines = line_spans(chars);
    let first = *lines.first()?;
    let indent = chars[first.0..first.1]
        .iter()
        .take_while(|c| **c == ' ')
        .count();
    let (fence_ch, fence_len) = fence_open_run(&chars[first.0 + indent..first.1])?;

    // The closing delimiter, when the author has typed one. A fence still being
    // written has none, and its body simply runs to the end.
    let close = lines.iter().skip(1).rev().find(|(s, e)| {
        let line_indent = chars[*s..*e].iter().take_while(|c| **c == ' ').count();
        fence_closes(&chars[*s + line_indent..*e], fence_ch, fence_len)
    });

    let mut runs = Vec::with_capacity(3);
    let mut rich = 0usize;
    let mut push = |runs: &mut Vec<RichRun>, from: usize, to: usize, copied: bool| {
        if to <= from {
            return;
        }
        let len = if copied { to - from } else { 0 };
        runs.push(RichRun {
            source: Range::new(from, to),
            source_utf16: Range::new(0, 0), // filled by fill_source_utf16
            rich: Range::new(rich, rich + len),
            kind: if copied {
                RichRunKind::Copied
            } else {
                RichRunKind::Concealed
            },
            class: if copied {
                RichClass::CodeContent
            } else {
                RichClass::Plain
            },
            text: None,
            heading_level: None,
        });
        rich += len;
    };

    push(&mut runs, 0, first.1, false); // the opening delimiter line's TEXT
    match close {
        Some(&(close_start, close_end)) => {
            push(&mut runs, first.1, close_start, true); // …the newline, the body, the newline
            push(&mut runs, close_start, close_end, false); // the closing delimiter's TEXT
            push(&mut runs, close_end, chars.len(), true); // any trailing newline
        }
        None => push(&mut runs, first.1, chars.len(), true),
    }
    Some(runs)
}

/// `[start, end)` of each line in `chars`, the newline excluded.
fn line_spans(chars: &[char]) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut start = 0;
    for (i, c) in chars.iter().enumerate() {
        if *c == '\n' {
            spans.push((start, i));
            start = i + 1;
        }
    }
    if start <= chars.len() {
        spans.push((start, chars.len()));
    }
    spans
}

/// The leading ``` / ~~~ run opening a fence, or `None`.
fn fence_open_run(line: &[char]) -> Option<(char, usize)> {
    let ch = *line.first()?;
    if ch != '`' && ch != '~' {
        return None;
    }
    let run = line.iter().take_while(|c| **c == ch).count();
    (run >= 3).then_some((ch, run))
}

/// Whether `line` closes a fence opened with `ch` × `min_len`.
fn fence_closes(line: &[char], ch: char, min_len: usize) -> bool {
    let run = line.iter().take_while(|c| **c == ch).count();
    run >= min_len && line[run..].iter().all(|c| c.is_whitespace())
}

/// The run of `\n` a block ends with, if any.
///
/// Only frontmatter can have one — it is the one block whose range extends past
/// its own last line of text (design 018 · S2 · 4) — and it exists so the
/// substitution can hand them back when it keeps the label.
fn trailing_newlines(block_source: &str) -> String {
    let count = block_source
        .chars()
        .rev()
        .take_while(|c| *c == '\n')
        .count();
    "\n".repeat(count)
}

/// The micro-label a frontmatter block presents as (design 014 · 1 / 016 · 4):
/// the word, then the count of keys the document actually states.
///
/// `None` when it states none. Design 027 · S4 · 1: a label that names or
/// counts concealed content IS the affordance that opens it, so it is never
/// printed when there is nothing behind it — a count of zero names no
/// concealed content and would be a handle on a door with no room behind it.
/// The caller substitutes nothing at all in that case; it does NOT fall back to
/// copying the bytes, which is a different (and older) mis-render.
///
/// Whether the block parses as frontmatter at all is the caller's gate, since
/// the answer to a classifier/parser disagreement is to leave the bytes alone
/// rather than to invent — or withhold — a label for them.
fn frontmatter_label(fm: &crate::frontmatter::Frontmatter) -> Option<String> {
    let keys = fm.entries.len();
    (keys > 0).then(|| {
        format!(
            "Metadata · {keys} {}",
            if keys == 1 { "key" } else { "keys" }
        )
    })
}

/// Classify a block into its [`RichAffordance`]: code fence, table, standalone
/// image, or none.
fn detect_affordance(block_source: &str, opts: &RichOpts) -> RichAffordance {
    if is_standalone_image(block_source) {
        return RichAffordance::Image;
    }
    // Frontmatter, only ever at the document's start (design 014 · 1). Claimed
    // before segmentation, which would otherwise see a `---` and report a
    // thematic break — the exact mis-render this pass set out to fix.
    if opts.doc_start && crate::frontmatter::parse(block_source).is_some() {
        return RichAffordance::Frontmatter;
    }
    // Display math, in either spelling. A `$$` pair is claimed here; a
    // ```` ```math ```` fence segments as Code and is re-claimed below, so the
    // two spellings reach the surface as one affordance while each stays
    // exactly the bytes the author wrote.
    if is_math_block(block_source) {
        return RichAffordance::MathBlock;
    }
    let kind = segment(
        block_source,
        &SegmentOpts {
            tab_width: opts.tab_width,
        },
    )
    .first()
    .map(|b| b.kind)
    .unwrap_or(BlockKind::Paragraph);
    match kind {
        // A ```` ```math ```` fence is a formula, not a listing — same
        // affordance as the `$$` spelling, same TeX head, same bytes back.
        BlockKind::Code if is_math_fence_block(block_source) => RichAffordance::MathBlock,
        BlockKind::Code => RichAffordance::CodeFence,
        BlockKind::Table => RichAffordance::Table,
        // A `pp-block` typed fence (B3 #1627): the Wiki surface renders the
        // WikiBlock widget when inactive / the fenced source when active; every
        // other surface treats the affordance like a code fence, so the fence
        // stays inert there (#1629).
        BlockKind::PpBlock => RichAffordance::PpBlock,
        _ => RichAffordance::None,
    }
}

/// A `$$…$$` display-math block: a `$$` alone on the first line and a `$$`
/// alone on the last, with at least one line between them.
fn is_math_block(block_source: &str) -> bool {
    let mut lines = block_source.lines();
    let Some(first) = lines.next() else {
        return false;
    };
    if first.trim() != "$$" {
        return false;
    }
    let rest: Vec<&str> = lines.collect();
    rest.len() >= 2 && rest.last().is_some_and(|l| l.trim() == "$$")
}

/// A ```` ```math ```` fence — the other spelling of the same thing. The info
/// string's first token is the whole test, exactly as `pp-block` identity works.
fn is_math_fence_block(block_source: &str) -> bool {
    crate::fence::parse(block_source).is_some_and(|fence| fence.language == "math")
}

/// Map a block-**source** offset to its **rich** presentation offset. The source
/// runs are contiguous and cover `[0, source_len)`, so every offset belongs to
/// exactly one run (half-open `[start, end)`); the end-of-block offset maps to
/// `rich_len`. Offsets in copied runs map one-to-one; an offset inside a
/// concealed/substituted run snaps to the run's rich start (when it sits at the
/// run's leading edge) or rich end (interior) — so a caret can never land inside
/// a marker.
pub fn source_to_rich(p: &RichProjection, source_off: u32) -> u32 {
    for run in &p.runs {
        if source_off >= run.source.start && source_off < run.source.end {
            return match run.kind {
                RichRunKind::Copied => run.rich.start + (source_off - run.source.start),
                _ => {
                    if source_off == run.source.start {
                        run.rich.start
                    } else {
                        run.rich.end
                    }
                }
            };
        }
    }
    p.rich_len
}

/// Map a **rich** presentation offset back to its canonical block-**source**
/// offset. Concealed runs have zero rich extent and are skipped; the remaining
/// runs' rich ranges are contiguous and cover `[0, rich_len)`, so every offset
/// belongs to exactly one (half-open) run; the end offset maps to `source_len`.
/// The round-trip `rich_to_source(source_to_rich(x)) == x` holds for every source
/// offset inside a copied run (the positions a caret actually occupies).
pub fn rich_to_source(p: &RichProjection, rich_off: u32) -> u32 {
    for run in &p.runs {
        if run.rich.end == run.rich.start {
            continue; // concealed: zero rich width, boundary belongs to neighbours
        }
        if rich_off >= run.rich.start && rich_off < run.rich.end {
            return match run.kind {
                RichRunKind::Copied => run.source.start + (rich_off - run.rich.start),
                _ => {
                    if rich_off == run.rich.start {
                        run.source.start
                    } else {
                        run.source.end
                    }
                }
            };
        }
    }
    p.source_len
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{RichAffordance as A, RichClass as RC, RichRunKind as K};

    fn proj(src: &str) -> RichProjection {
        rich_projection(src, &RichOpts::default())
    }

    fn proj_capture(src: &str) -> RichProjection {
        rich_projection(
            src,
            &RichOpts {
                task_capture: true,
                ..RichOpts::default()
            },
        )
    }

    /// An ATX prefix conceals only once its separating space has been typed
    /// (A1). Before that the reader must be able to SEE what they are typing —
    /// concealing on the sigil alone made `#` vanish under the finger.
    #[test]
    fn a_heading_marker_stays_visible_until_its_space_is_typed() {
        for src in ["#", "##", "######"] {
            let p = proj(src);
            assert_eq!(p.text, src, "{src:?} must still be readable");
            assert_eq!(p.runs[0].kind, K::Copied, "{src:?}");
            assert_eq!(p.runs[0].class, RC::HeadingText, "{src:?}");
            assert_invariants(&p, src);
        }
    }

    /// …and conceals the moment it is, exactly as it always did.
    #[test]
    fn a_committed_heading_marker_still_conceals() {
        for (src, text) in [("# ", ""), ("## ", ""), ("# H", "H"), ("### H", "H")] {
            let p = proj(src);
            assert_eq!(p.text, text, "{src:?}");
            assert_eq!(p.runs[0].kind, K::Concealed, "{src:?}");
            assert_invariants(&p, src);
        }
    }

    fn replaced(src: &str) -> Vec<(u32, u32)> {
        fully_replaced_lines(src, &proj(src))
            .iter()
            .map(|r| (r.start, r.end))
            .collect()
    }

    /// The lines a surface must keep raw while the caret is on them: every run
    /// concealed or substituted, so there is no real text to see or to type
    /// against. A substituted glyph is NOT text.
    #[test]
    fn a_marker_only_line_is_fully_replaced() {
        assert_eq!(replaced("#"), vec![]); // A1 already keeps this one visible
        assert_eq!(replaced("# "), vec![(0, 2)]);
        assert_eq!(replaced(">"), vec![(0, 1)]);
        assert_eq!(replaced("> "), vec![(0, 2)]);
        assert_eq!(replaced("- "), vec![(0, 2)]);
        assert_eq!(replaced("---"), vec![(0, 3)]);
    }

    /// One real character is enough — that is all native input needs to anchor to.
    #[test]
    fn a_line_with_any_real_text_is_not() {
        for src in ["# H", "> q", "- x", "a **b** c", "1. x", "- [ ] t"] {
            assert_eq!(replaced(src), vec![], "{src:?}");
        }
    }

    /// Reported per LINE, not per block: a marker-only line inside a longer
    /// block is the one the caret has to be able to stand on.
    #[test]
    fn it_answers_per_line_within_a_block() {
        assert_eq!(replaced("> q\n>\n> more"), vec![(4, 5)]);
    }

    /// An empty line has nothing to replace, so it is never reported — the
    /// surface has no decoration to suppress there.
    #[test]
    fn an_empty_line_is_not_fully_replaced() {
        assert_eq!(replaced(""), vec![]);
        assert_eq!(replaced("a\n\nb"), vec![]);
    }

    /// Source ranges of every facet-pill run, paired with the token text.
    fn pills(p: &RichProjection, src: &str) -> Vec<String> {
        let chars: Vec<char> = src.chars().collect();
        p.runs
            .iter()
            .filter(|r| r.class == RC::FacetPill)
            .map(|r| {
                chars[r.source.start as usize..r.source.end as usize]
                    .iter()
                    .collect()
            })
            .collect()
    }

    /// Runs must be contiguous over the source, contiguous over the rich text,
    /// and their copied/substituted slices must reconstruct `text`.
    fn assert_invariants(p: &RichProjection, src: &str) {
        let mut spos = 0u32;
        let mut rpos = 0u32;
        let mut rebuilt = String::new();
        let chars: Vec<char> = src.chars().collect();
        for run in &p.runs {
            assert_eq!(run.source.start, spos, "source gap/overlap in {src:?}");
            assert!(
                run.source.end > run.source.start,
                "empty source run in {src:?}"
            );
            assert_eq!(run.rich.start, rpos, "rich gap/overlap in {src:?}");
            spos = run.source.end;
            rpos = run.rich.end;
            match run.kind {
                K::Copied => {
                    for i in run.source.start..run.source.end {
                        rebuilt.push(chars[i as usize]);
                    }
                }
                K::Concealed => assert_eq!(run.rich.start, run.rich.end, "concealed has width"),
                K::Substituted => rebuilt.push_str(run.text.as_deref().unwrap_or("")),
            }
        }
        assert_eq!(spos, p.source_len, "source coverage of {src:?}");
        assert_eq!(rpos, p.rich_len, "rich coverage of {src:?}");
        assert_eq!(rebuilt, p.text, "reconstructed text for {src:?}");
    }

    /// `rich_to_source(source_to_rich(x)) == x` for every source offset inside a
    /// copied run (the caret-occupiable positions).
    fn assert_roundtrip(p: &RichProjection) {
        for run in &p.runs {
            if run.kind != K::Copied {
                continue;
            }
            for x in run.source.start..run.source.end {
                let r = source_to_rich(p, x);
                assert_eq!(rich_to_source(p, r), x, "roundtrip at source {x}");
            }
        }
    }

    fn kinds(p: &RichProjection) -> Vec<K> {
        p.runs.iter().map(|r| r.kind).collect()
    }

    #[test]
    fn bold_conceals_delimiters_keeps_content() {
        let p = proj("a **b** c");
        assert_invariants(&p, "a **b** c");
        assert_roundtrip(&p);
        assert_eq!(p.text, "a b c");
        assert_eq!(
            kinds(&p),
            vec![K::Copied, K::Concealed, K::Copied, K::Concealed, K::Copied]
        );
        // The bold content run carries the bold class.
        assert!(p
            .runs
            .iter()
            .any(|r| r.class == RC::BoldContent && r.kind == K::Copied));
    }

    #[test]
    fn underscore_emphasis_conceals_like_its_asterisk_twin() {
        // The reader's test: `_x_` and `*x*` are the same emphasis, so they
        // must present the same. They did not — `*` concealed, `_` showed its
        // marks — and no reader can be expected to account for that.
        for (src, want) in [
            ("a _b_ c", "a b c"),
            ("a __b__ c", "a b c"),
            ("a ___b___ c", "a b c"),
        ] {
            let p = proj(src);
            assert_invariants(&p, src);
            assert_roundtrip(&p);
            assert_eq!(p.text, want, "for {src}");
        }
        // …and an identifier is not emphasis, so it survives whole.
        let p = proj("call snake_case_name now");
        assert_eq!(p.text, "call snake_case_name now");
    }

    #[test]
    fn nested_emphasis_conceals_at_every_depth() {
        // Only the OUTER pair used to conceal, so `~~**x**~~` rendered
        // struck-through around a literal `**x**` — the deeper the emphasis,
        // the more markup surfaced.
        let p = proj("~~**x**~~");
        assert_invariants(&p, "~~**x**~~");
        assert_roundtrip(&p);
        assert_eq!(p.text, "x");

        let src = "**bold *and italic* here**";
        let p = proj(src);
        assert_invariants(&p, src);
        assert_eq!(p.text, "bold and italic here");
    }

    /// #3212: an HTML comment renders as nothing — another tool's `example:ai`
    /// markers in the shared KB, and any other — and a comment alone on its
    /// line leaves no empty line behind.
    #[test]
    fn strip_html_comments_matches_the_projection() {
        for src in [
            "before <!-- note --> after",
            "<!-- example:ai model=x -->\nThis span was written by a model.\n<!-- /example:ai -->",
            "Intro line.\n<!-- hidden -->\nOutro line.",
            "a <!-- open",
            "`<!-- x -->` y",
            "no comment at all",
        ] {
            let stripped = strip_html_comments(src);
            assert!(
                !stripped.contains("<!-- note") && !stripped.contains("example:ai"),
                "{src}"
            );
            // Nothing else is removed: the projection of the stripped source
            // reads as the projection of the original (a newline may soft
            // wrap once the comment line between two lines is gone).
            let flat = |p: RichProjection| p.text.replace('\n', " ");
            assert_eq!(flat(proj(&stripped)), flat(proj(src)), "{src}");
        }
        assert_eq!(strip_html_comments("`<!-- x -->` y"), "`<!-- x -->` y");
    }

    #[test]
    fn html_comments_conceal_whole() {
        let p = proj("before <!-- note --> after");
        assert_eq!(p.text, "before  after");
        let span =
            "<!-- example:ai model=x -->\nThis span was written by a model.\n<!-- /example:ai -->";
        assert_eq!(proj(span).text, "This span was written by a model.");
        let mid = "Intro line.\n<!-- hidden -->\nOutro line.";
        assert_eq!(proj(mid).text, "Intro line.\nOutro line.");
        // Two comments in one plain span, and a comment-only last line that
        // reaches back to the line before it.
        assert_eq!(proj("a <!-- x --> b <!-- y --> c").text, "a  b  c");
        assert_eq!(proj("<!-- a -->\n<!-- b -->").text, "");
        assert_eq!(strip_html_comments("x\n<!-- a -->\n<!-- b -->"), "x");
        // Linear: many openers inside code, and many comments, stay fast.
        let many = "`<!--` ".repeat(20_000) + &"<!-- c --> ".repeat(20_000);
        assert!(!strip_html_comments(&many).contains("<!-- c"));
        // Multi-line, and the markdown inside it is not styled either.
        assert_eq!(proj("a <!-- **b**\n[[c]] --> d").text, "a  d");
        // Every concealed run is zero-width and the source stays covered.
        let p = proj(span);
        assert_eq!(p.runs.first().unwrap().source.start, 0);
        assert_eq!(p.runs.last().unwrap().source.end, p.source_len);
        assert!(p
            .runs
            .iter()
            .filter(|r| r.kind == RichRunKind::Concealed)
            .all(|r| r.rich.start == r.rich.end));
        // Not a comment: escaped (`\<`), though `\\<` escapes the backslash.
        assert!(proj("Show \\<!-- visible --> here")
            .text
            .contains("<!-- visible -->"));
        assert_eq!(strip_html_comments("a \\<!-- v -->"), "a \\<!-- v -->");
        assert!(!proj("a \\\\<!-- x --> b").text.contains("<!--"));
        // A long backslash run stays linear.
        let run = "\\".repeat(100_000) + "<!-- x -->";
        assert!(!strip_html_comments(&run).ends_with("<!-- x -->"));
        // Not a comment: unclosed, or inside inline code.
        assert_eq!(proj("a <!-- open").text, "a <!-- open");
        assert_eq!(proj("`<!-- x -->` y").text, "<!-- x --> y");
        // A line of nothing but a comment is a fully replaced line, so the
        // surface reveals it under the caret like any other marker line.
        let lines = fully_replaced_lines(mid, &proj(mid));
        assert!(lines.iter().any(|r| r.start == 12), "{lines:?}");
    }

    #[test]
    fn reference_collapsed_and_autolinks_conceal() {
        // How people write link-heavy documents. The core projected the inline
        // form only, so a reference link sat raw beside a clean inline one.
        let p = proj("see [the spec][spec] now");
        assert_invariants(&p, "see [the spec][spec] now");
        assert_roundtrip(&p);
        assert_eq!(p.text, "see the spec now");

        let p = proj("see [GFM][] now");
        assert_eq!(p.text, "see GFM now");

        // An autolink's URL IS its display text; only the angle brackets go.
        let p = proj("at <https://example.com/x> today");
        assert_invariants(&p, "at <https://example.com/x> today");
        assert_eq!(p.text, "at https://example.com/x today");

        // An HTML tag is not an autolink and must survive untouched.
        let p = proj("a <strong>tag</strong> here");
        assert_eq!(p.text, "a <strong>tag</strong> here");
    }

    #[test]
    fn an_image_inside_a_link_conceals_instead_of_showing_its_target() {
        // The clickable thumbnail. The outer link used to swallow the inner
        // image's `](`, so it parsed as a link with text `![thumb` and URL
        // `t.png` — and `](target)` fell out of the construct onto the page.
        let src = "[![thumb](t.png)](https://example.com/target)";
        let p = proj(src);
        assert_invariants(&p, src);
        assert_roundtrip(&p);
        assert_eq!(p.text, "thumb");
    }

    #[test]
    fn an_inline_image_keeps_its_bang_out_of_the_prose() {
        // `![alt](src)` mid-sentence rendered as a stray `!` and its alt text,
        // because the link rule matched `[alt](src)` and could not see the bang.
        let src = "this contains ![a badge](b.svg) mid-line";
        let p = proj(src);
        assert_invariants(&p, src);
        assert_roundtrip(&p);
        assert_eq!(p.text, "this contains a badge mid-line");
    }

    #[test]
    fn a_url_may_contain_parentheses() {
        // Taking the first `)` ended the link early and leaked its own last
        // character into the sentence — `Wikipedia)`.
        let src = "see [Wikipedia](https://en.wikipedia.org/wiki/Markdown_(disambiguation)) now";
        let p = proj(src);
        assert_invariants(&p, src);
        assert_roundtrip(&p);
        assert_eq!(p.text, "see Wikipedia now");
    }

    #[test]
    fn heading_conceals_marker_and_carries_level() {
        let p = proj("## Hello");
        assert_invariants(&p, "## Hello");
        assert_roundtrip(&p);
        assert_eq!(p.text, "Hello");
        let text_run = p.runs.iter().find(|r| r.class == RC::HeadingText).unwrap();
        assert_eq!(text_run.heading_level, Some(2));
    }

    #[test]
    fn quote_substitutes_a_bar() {
        let p = proj("> hi");
        assert_invariants(&p, "> hi");
        assert_eq!(p.text, "▎ hi");
        let bar = p.runs.iter().find(|r| r.class == RC::QuoteBar).unwrap();
        assert_eq!(bar.kind, K::Substituted);
        assert_eq!(bar.text.as_deref(), Some("▎ "));
        // A bare `>` keeps just the bar.
        assert_eq!(proj(">").text, "▎");
    }

    #[test]
    fn bullet_becomes_en_dash_ordered_and_task_stay() {
        let b = proj("- item");
        assert_invariants(&b, "- item");
        assert_eq!(b.text, "– item");
        assert!(b
            .runs
            .iter()
            .any(|r| r.class == RC::BulletMarker && r.kind == K::Substituted));

        let o = proj("1. item");
        assert_eq!(o.text, "1. item"); // ordered marker stays
        assert!(o
            .runs
            .iter()
            .any(|r| r.class == RC::OrderedMarker && r.kind == K::Copied));

        let t = proj("- [ ] todo");
        assert_eq!(t.text, "- [ ] todo"); // task marker + box stay visible (LP-6)
        assert!(t
            .runs
            .iter()
            .any(|r| r.class == RC::TaskMarker && r.kind == K::Copied));

        // 036 · finding 19: a nested task is a task, and a nested bullet is a
        // bullet — the marker is read at its own column, not at column 0.
        let nested = proj("- [ ] top\n  - [ ] nested");
        assert_eq!(
            nested
                .runs
                .iter()
                .filter(|r| r.class == RC::TaskMarker)
                .count(),
            2,
            "{nested:?}"
        );
        let bullets = proj("- a\n  - b");
        assert_eq!(bullets.text, "– a\n  – b");
    }

    #[test]
    fn a_setext_underline_is_concealed_and_the_line_reads_as_a_heading() {
        // 036 · R19 · 1: the underline and the newline before it conceal, so
        // `Title\n===` projects to `Title` exactly as `# Title` does.
        for (src, level) in [("Title\n===", 1), ("Sub\n---", 2)] {
            let p = proj(src);
            assert_invariants(&p, src);
            assert_eq!(p.text, src.split('\n').next().unwrap(), "{p:?}");
            let text_run = p.runs.iter().find(|r| r.class == RC::HeadingText).unwrap();
            assert_eq!(text_run.heading_level, Some(level));
        }
        // The ATX twin projects to the same text.
        assert_eq!(proj("# Title").text, proj("Title\n===").text);
    }

    #[test]
    fn horizontal_rule_draws_a_rule() {
        let p = proj("---");
        assert_invariants(&p, "---");
        assert_eq!(p.text, rule_text());
        assert_eq!(p.runs[0].class, RC::Rule);
    }

    #[test]
    fn inline_code_conceals_backticks() {
        let p = proj("use `x` now");
        assert_invariants(&p, "use `x` now");
        assert_roundtrip(&p);
        assert_eq!(p.text, "use x now");
        assert!(p
            .runs
            .iter()
            .any(|r| r.class == RC::CodeContent && r.kind == K::Copied));
    }

    #[test]
    fn link_conceals_brackets_and_url_under_hybrid() {
        let p = proj("see [docs](https://x) ok");
        assert_invariants(&p, "see [docs](https://x) ok");
        assert_roundtrip(&p);
        assert_eq!(p.text, "see docs ok");
        assert_eq!(p.affordance, A::None);
        assert!(p
            .runs
            .iter()
            .any(|r| r.class == RC::LinkText && r.kind == K::Copied));
    }

    #[test]
    fn wikilink_conceals_inside_a_block_quote() {
        // #2224: the highlighter now descends into quote bodies, so the rich
        // projection (which consumes those spans) conceals a wikilink there too
        // — the brackets vanish, the id shows, and the quote bar still stands.
        let src = "> see [[home]]";
        let p = proj(src);
        assert_invariants(&p, src);
        assert_roundtrip(&p);
        assert_eq!(p.text, "▎ see home");
        assert!(!p.text.contains("[["));
        // The brackets conceal (zero rich width); the id shows as the display run.
        assert!(p.runs.iter().any(|r| r.kind == K::Concealed));
        assert!(p
            .runs
            .iter()
            .any(|r| r.class == RC::WikilinkText && r.kind == K::Copied));
    }

    #[test]
    fn wikilink_shows_its_title_and_never_its_raw_id() {
        // #2065: the defining wiki gesture. `[[id|Title]]` presents as `Title` —
        // the brackets, the pipe AND the raw id conceal, so a tap that lands in
        // the link can never reveal `[[shells|the shells]]`.
        let src = "see [[shells|the shells]] ok";
        let p = proj(src);
        assert_invariants(&p, src);
        assert_roundtrip(&p);
        assert_eq!(p.text, "see the shells ok");
        assert!(!p.text.contains("[["));
        assert!(!p.text.contains("shells|"));
        assert!(p
            .runs
            .iter()
            .any(|r| r.class == RC::WikilinkText && r.kind == K::Copied));
        // The concealed target run still carries its SOURCE range — the surface
        // reads the id from there (never by re-parsing the block source).
        let target = p
            .runs
            .iter()
            .find(|r| r.kind == K::Concealed && r.source.start == 6)
            .expect("the concealed id run");
        assert_eq!(&src[6..12], "shells");
        assert_eq!(target.source.end, 12);
    }

    #[test]
    fn wikilink_with_a_blank_title_falls_back_to_its_id() {
        // `parse_wiki_links` resolves an empty/whitespace title to the id (#1151);
        // the presentation must agree, or the link would render as NOTHING.
        for src in ["[[home|]] page", "[[home|   ]] page"] {
            let p = proj(src);
            assert_invariants(&p, src);
            assert_roundtrip(&p);
            assert_eq!(
                p.text, "home page",
                "blank title should fall back to the id"
            );
            assert!(p
                .runs
                .iter()
                .any(|r| r.class == RC::WikilinkText && r.kind == K::Copied));
        }
    }

    #[test]
    fn wikilink_conceal_never_rewrites_the_source() {
        // The presentation conceals; the SOURCE is untouched — every run's source
        // slice, concatenated in order, is the block byte-for-byte. This is what
        // guarantees a concealed `[[id|Title]]` still serializes to disk exactly
        // as authored (the disk mirror writes the source, not the projection).
        let src = "See [[shells|the shells]] and [[home]].";
        let p = proj(src);
        let chars: Vec<char> = src.chars().collect();
        let mut rebuilt = String::new();
        for r in &p.runs {
            for &c in &chars[r.source.start as usize..r.source.end as usize] {
                rebuilt.push(c);
            }
        }
        assert_eq!(rebuilt, src);
        assert_eq!(p.text, "See the shells and home.");
    }

    #[test]
    fn bare_wikilink_displays_its_id() {
        let src = "[[home]] page";
        let p = proj(src);
        assert_invariants(&p, src);
        assert_roundtrip(&p);
        assert_eq!(p.text, "home page");
        assert!(p
            .runs
            .iter()
            .any(|r| r.class == RC::WikilinkText && r.kind == K::Copied));
    }

    #[test]
    fn code_fence_table_image_are_affordances() {
        let c = proj("```rust\nlet x = 1;\n```");
        assert_eq!(c.affordance, A::CodeFence);
        // Design 016 · 1: the delimiters conceal, the body stays live. See
        // `a_fence_conceals_its_delimiters_and_keeps_its_body_live` below.
        assert_eq!(c.text, "\nlet x = 1;\n");

        let t = proj("| a | b |\n| - | - |\n| 1 | 2 |");
        assert_eq!(t.affordance, A::Table);

        let i = proj("![alt](pic.png)");
        assert_eq!(i.affordance, A::Image);
    }

    #[test]
    fn image_with_trailing_prose_is_not_standalone() {
        // #1802: the old starts-with/ends-with probe swallowed trailing prose
        // into the image widget whenever the block happened to end with `)`.
        for src in [
            "![alt](pic.png) more prose (aside)",
            "![alt](pic.png) trailing prose",
            "![alt](pic.png) (aside)",
            "![a](b.png)![c](d.png)", // two images — not a SINGLE standalone image
        ] {
            let p = proj(src);
            assert_eq!(p.affordance, A::None, "not standalone: {src:?}");
            assert_invariants(&p, src);
            assert_roundtrip(&p);
        }
    }

    #[test]
    fn standalone_image_detection_edge_cases() {
        // Still standalone: whitespace padding, a title, balanced parens in the
        // destination, nested brackets / escapes in the alt text.
        for src in [
            "  ![alt](pic.png)  ",
            "![alt](pic.png \"title\")",
            "![alt](path/to(1).png)",
            "![a [nested] alt](pic.png)",
            "![a \\] escaped](pic.png)",
            "![](pic.png)",
        ] {
            assert_eq!(proj(src).affordance, A::Image, "standalone: {src:?}");
        }
        // Not standalone: unbalanced / unterminated spans, a leading prefix, a
        // stray close, multi-line blocks.
        for src in [
            "![alt](pic.png))",
            "![alt](pic.png",
            "![alt] (pic.png)",
            "![alt(pic.png)",
            "see ![alt](pic.png)",
            "![alt](pic.png)\nmore",
        ] {
            assert_eq!(proj(src).affordance, A::None, "not standalone: {src:?}");
        }
    }

    #[test]
    fn pp_block_fence_is_a_widget_affordance() {
        // B3 #1627: the typed fence takes the widget escape hatch, so the
        // surface renders its widget rather than a treatment. A malformed
        // pp-block still reports the affordance (identity is the info string;
        // the surface's parse decides degrade).
        let src = "```pp-block type=callout variant=warning\nHeads up.\n```";
        let p = proj(src);
        assert_eq!(p.affordance, A::PpBlock);
        assert_eq!(proj("```pp-block type=nope\nx\n```").affordance, A::PpBlock);
        // Plain fences keep the CodeFence affordance.
        assert_eq!(proj("```rust\nx\n```").affordance, A::CodeFence);
    }

    #[test]
    fn a_pp_block_conceals_its_delimiters_like_any_other_fence() {
        // #2590. `fence_runs` ran for a CodeFence alone, so a pp-block fell
        // through to the generic branch and got ONE copied run over the whole
        // source — which made the typed fence, the one the app is supposed to
        // understand, the only fence in the language that drew its own ```
        // syntax as body text. On every surface reading this projection.
        let src = "```pp-block type=callout variant=warning\nHeads up.\n```";
        let p = proj(src);
        assert_eq!(p.affordance, A::PpBlock);
        assert_eq!(p.text, "\nHeads up.\n", "the payload, and neither fence");

        let kinds: Vec<_> = p.runs.iter().map(|r| r.kind).collect();
        assert_eq!(kinds, vec![K::Concealed, K::Copied, K::Concealed]);
        assert_eq!(p.runs[1].class, RC::CodeContent);
        // Same rule as a code fence: the delimiter TEXT goes, never its
        // newline, or the block cannot be left by arrowing.
        assert!(p.text.starts_with('\n') && p.text.ends_with('\n'));

        // The offset map is unchanged — every source position still answers,
        // and the runs still cover all of the source contiguously. This is the
        // half of the fix the Windows-local workaround (#2589) had to hand-hold
        // by collapsing a font size rather than moving an offset.
        let chars = src.chars().count() as u32;
        assert_eq!(p.source_len, chars);
        assert_eq!(p.runs[0].source.start, 0);
        assert_eq!(p.runs.last().unwrap().source.end, chars);
        for pair in p.runs.windows(2) {
            assert_eq!(pair[0].source.end, pair[1].source.start, "no gap");
        }
        // A caret in the concealed opener snaps to the run's edge rather than
        // landing inside the marker, exactly as it does for a code fence.
        assert_eq!(source_to_rich(&p, 3), 0);
        assert_eq!(rich_to_source(&p, 0), p.runs[1].source.start);
    }

    #[test]
    fn a_pp_block_still_being_typed_has_no_closing_delimiter_to_conceal() {
        // The author has opened the typed fence and not closed it: the payload
        // runs to the end, and no line of what they are writing goes invisible.
        let p = proj("```pp-block type=card\nLabel: Value");
        assert_eq!(p.affordance, A::PpBlock);
        assert_eq!(p.text, "\nLabel: Value");
        let kinds: Vec<_> = p.runs.iter().map(|r| r.kind).collect();
        assert_eq!(kinds, vec![K::Concealed, K::Copied]);
    }

    #[test]
    fn caret_cannot_land_inside_a_concealed_marker() {
        // "**b**" → both delimiters concealed; offsets inside `**` snap to its
        // rich start, so source→rich→source never lands a caret mid-marker.
        let p = proj("**b**");
        assert_eq!(p.text, "b");
        // source offset 1 (between the two opening '*') snaps to rich 0.
        assert_eq!(source_to_rich(&p, 1), 0);
        // the content 'b' (source 2) maps to rich 0 and back.
        assert_eq!(source_to_rich(&p, 2), 0);
        assert_eq!(rich_to_source(&p, 0), 2);
    }

    #[test]
    fn empty_and_plain_blocks() {
        let e = proj("");
        assert_eq!(e.text, "");
        assert!(e.runs.is_empty());
        assert_eq!(e.rich_len, 0);

        let p = proj("just text");
        assert_invariants(&p, "just text");
        assert_roundtrip(&p);
        assert_eq!(p.text, "just text");
        assert_eq!(kinds(&p), vec![K::Copied]);
    }

    // ── task-capture facet pills (#1075) ────────────────────────────────────

    #[test]
    fn facet_pills_only_in_task_capture_context() {
        // Without the capture flag, facet tokens are ordinary prose.
        let plain = proj("Draft the Q3 update !fri *low");
        assert!(plain.runs.iter().all(|r| r.class != RC::FacetPill));
        // With it, the tokens become inline pills; the prose stays plain.
        let cap = proj_capture("Draft the Q3 update !fri *low");
        assert_invariants(&cap, "Draft the Q3 update !fri *low");
        assert_roundtrip(&cap);
        // The pill is a copied run: the projection text equals the source (the
        // tokens are still editable characters, just styled).
        assert_eq!(cap.text, "Draft the Q3 update !fri *low");
        assert_eq!(
            pills(&cap, "Draft the Q3 update !fri *low"),
            vec!["!fri", "*low"]
        );
    }

    #[test]
    fn facet_pills_cover_all_four_sigils() {
        let src = "ship it !today >mon ~2h *high";
        let cap = proj_capture(src);
        assert_invariants(&cap, src);
        assert_roundtrip(&cap);
        assert_eq!(pills(&cap, src), vec!["!today", ">mon", "~2h", "*high"]);
    }

    #[test]
    fn facet_pill_at_line_start_and_a_bare_sigil_is_not_a_pill() {
        // A leading token (boundary = slice start) is a pill.
        let lead = proj_capture("!today plan");
        assert_eq!(pills(&lead, "!today plan"), vec!["!today"]);
        // A sigil with no argument (followed by whitespace / end) is not a token.
        let bare = proj_capture("a ! b");
        assert!(bare.runs.iter().all(|r| r.class != RC::FacetPill));
        let trailing = proj_capture("done *");
        assert!(trailing.runs.iter().all(|r| r.class != RC::FacetPill));
    }

    #[test]
    fn mid_word_sigil_is_not_a_facet_pill() {
        // `a!today` has no leading boundary, so it stays prose (matches the
        // capture grammar's `(^|\s)` rule).
        let cap = proj_capture("a!today");
        assert_invariants(&cap, "a!today");
        assert!(cap.runs.iter().all(|r| r.class != RC::FacetPill));
    }

    #[test]
    fn facet_pills_do_not_disturb_markdown_styling() {
        // Bold content is not a plain run, so it is never re-scanned for facets;
        // a facet after it still pills.
        let src = "**bold** !fri";
        let cap = proj_capture(src);
        assert_invariants(&cap, src);
        assert_roundtrip(&cap);
        assert!(cap
            .runs
            .iter()
            .any(|r| r.class == RC::BoldContent && r.kind == K::Copied));
        assert_eq!(pills(&cap, src), vec!["!fri"]);
    }

    #[test]
    fn note_mode_tags_stay_prose_not_pills() {
        // `#tag` / `@who` are not facet sigils, so they never pill (note mode is
        // simply task_capture = false anyway, but the grammar excludes them too).
        let cap = proj_capture("meeting notes #q3 @dana");
        assert!(cap.runs.iter().all(|r| r.class != RC::FacetPill));
        assert_eq!(cap.text, "meeting notes #q3 @dana");
    }

    #[test]
    fn astral_chars_count_as_single_offsets() {
        let p = proj("# 💡 idea");
        assert_invariants(&p, "# 💡 idea");
        assert_roundtrip(&p);
        assert_eq!(p.text, "💡 idea");
    }

    // --- design 014 ---------------------------------------------------------

    fn proj_with(src: &str, opts: RichOpts) -> RichProjection {
        let p = rich_projection(src, &opts);
        assert_invariants(&p, src);
        assert_roundtrip(&p);
        p
    }

    fn notation(src: &str) -> RichProjection {
        proj_with(
            src,
            RichOpts {
                marks_notation: true,
                ..RichOpts::default()
            },
        )
    }

    fn with_notes(src: &str, labels: &[&str]) -> RichProjection {
        proj_with(
            src,
            RichOpts {
                footnote_labels: labels.iter().map(|s| (*s).to_string()).collect(),
                ..RichOpts::default()
            },
        )
    }

    #[test]
    fn a_highlight_needs_no_permission_and_keeps_the_prose_inside_it() {
        // `==` is not a sequence prose produces by accident, so unlike the
        // notation marks it is on with default opts.
        let p = proj("the ==**method** section== is thin");
        assert_eq!(p.text, "the method section is thin");
        assert!(p.runs.iter().any(|r| r.class == RC::HighlightMark));
        // A highlight is a wash over prose, so the bold inside it survives.
        assert!(p.runs.iter().any(|r| r.class == RC::BoldContent));
    }

    #[test]
    fn a_lone_tilde_is_still_about_when_notation_is_on() {
        // The failure this switch exists to prevent, in the one sentence the
        // design drew it with. Enabling notation elsewhere in a document must
        // not turn a duration into a subscript.
        let p = notation("The walk takes ~5 min from the gate.");
        assert_eq!(p.text, "The walk takes ~5 min from the gate.");
        assert!(p.runs.iter().all(|r| r.class != RC::Subscript));
    }

    #[test]
    fn strikethrough_is_matched_first_and_never_re_parsed() {
        // Resolved AGAINST strike, not placed beside it: an existing document
        // cannot change meaning by switching notation on.
        let off = proj("The ~~appendix B~~ correction stands.");
        let on = notation("The ~~appendix B~~ correction stands.");
        assert_eq!(off.text, on.text);
        assert!(on.runs.iter().any(|r| r.class == RC::StrikeContent));
        assert!(on.runs.iter().all(|r| r.class != RC::Subscript));
    }

    #[test]
    fn a_closed_pair_with_no_inner_space_is_notation() {
        let p = notation("Load is H~2~O-equivalent per m^2^.");
        assert_eq!(p.text, "Load is H2O-equivalent per m2.");
        assert!(p.runs.iter().any(|r| r.class == RC::Subscript));
        assert!(p.runs.iter().any(|r| r.class == RC::Superscript));
    }

    #[test]
    fn notation_is_inert_until_asked_for() {
        let p = proj("Load is H~2~O-equivalent per m^2^.");
        assert_eq!(p.text, "Load is H~2~O-equivalent per m^2^.");
    }

    #[test]
    fn a_dollar_sign_is_money_even_with_inline_math_switched_on() {
        // Off by default, and the delimiters must hug their content, so the
        // sentence the design drew survives BOTH ways.
        let src = "Two mornings cost $40 in fuel and $18 in coffee.";
        assert_eq!(proj(src).text, src);
        let on = proj_with(
            src,
            RichOpts {
                inline_math: true,
                ..RichOpts::default()
            },
        );
        assert_eq!(on.text, src, "the closing candidate is preceded by a space");
    }

    #[test]
    fn inline_math_renders_when_the_delimiters_hug_their_tex() {
        let p = proj_with(
            "the term is $p_i = e^{-d}$ rather than a constant",
            RichOpts {
                inline_math: true,
                ..RichOpts::default()
            },
        );
        assert_eq!(p.text, "the term is p_i = e^{-d} rather than a constant");
        assert!(p.runs.iter().any(|r| r.class == RC::MathInline));
    }

    #[test]
    fn a_formula_is_one_object_in_the_flow_and_still_carries_its_tex() {
        // 029 · session 1 · Rule 3's second half. Two claims, and the first is
        // the whole reason for the second.
        let src = "the term is $p_i = e^{-d}$ rather than a constant";
        let p = proj_with(
            src,
            RichOpts {
                inline_math: true,
                ..RichOpts::default()
            },
        );
        assert_invariants(&p, src);
        assert_roundtrip(&p);

        let math = p
            .runs
            .iter()
            .find(|r| r.class == RC::MathInline)
            .expect("the hugging pair projects a maths run");

        // 1 · It carries the TeX verbatim. Identity substitution, so 014 · 3
        // wave 3's fallback — what every surface shows under the caret and when
        // its typesetter fails to parse — is exactly what it was when this run
        // was copied.
        assert_eq!(math.kind, K::Substituted);
        assert_eq!(math.text.as_deref(), Some("p_i = e^{-d}"));

        // 2 · And it is ATOMIC, which is what substituting bought. Copied, every
        // interior offset was addressable one-to-one and the caret walked
        // characters the reader cannot see; now every interior offset snaps to
        // the run's edge.
        let start = math.source.start;
        let end = math.source.end;
        assert!(end - start > 2, "need an interior to test");
        for off in (start + 1)..end {
            let rich = source_to_rich(&p, off);
            assert!(
                rich == math.rich.start || rich == math.rich.end,
                "source offset {off} landed at rich {rich}, inside the formula — a caret can \
                 stand between two glyphs of a typeset run only if this run is still copied"
            );
        }

        // The delimiters remain concealed, so no `$` reaches the reader.
        assert!(!p.text.contains('$'));
    }

    #[test]
    fn footnotes_are_untouched_on_a_surface_that_has_not_adopted_them() {
        // No ordinal table means no honest number, so the document reads
        // exactly as it did before the pass. Substituting a dash here would
        // tell every un-migrated surface that nothing points at the note.
        let src = "text[^1].\n\n[^1]: The note.";
        assert_eq!(proj(src).text, src);
    }

    #[test]
    fn a_footnote_reference_becomes_its_ordinal() {
        let p = with_notes(
            "Counts are from the north transect only[^north].",
            &["north", "method"],
        );
        assert_eq!(p.text, "Counts are from the north transect only1.");
    }

    #[test]
    fn the_ordinal_follows_document_order_not_the_authors_label() {
        // `[^method]` is the second label a reader meets, so it reads `2` —
        // and the bytes still say `method`.
        let p = with_notes("unchanged since 2019[^method].", &["north", "method"]);
        assert_eq!(p.text, "unchanged since 20192.");
    }

    #[test]
    fn a_definition_line_projects_whole_no_half_projected_line() {
        // The specific defect the 014 audit named: `**bold**` concealed while
        // the `[^1]:` beside it did not, so half the line was projected.
        let p = with_notes(
            "[^north]: The south transect was closed. **Both** are single-observer.",
            &["north"],
        );
        assert_eq!(
            p.text, "1The south transect was closed. Both are single-observer.",
            "the marker is a hanging ordinal and the prose is prose"
        );
        assert!(p.runs.iter().any(|r| r.class == RC::FootnoteMarker));
    }

    #[test]
    fn a_note_nobody_references_takes_a_dash_and_stays_put() {
        let p = with_notes("[^stale]: An older note, left in the file.", &["north"]);
        assert_eq!(p.text, "–An older note, left in the file.");
    }

    #[test]
    fn frontmatter_is_a_tool_not_a_pair_of_rules() {
        // The mis-render the whole pass leads with: both fences drew a thematic
        // rule, so a document with metadata opened with a horizontal line, six
        // lines of what read as prose, and another horizontal line.
        let src = "---\ntitle: Field notes\ntags: [research, draft]\n---\n";
        let p = proj_with(
            src,
            RichOpts {
                doc_start: true,
                ..RichOpts::default()
            },
        );
        assert_eq!(p.affordance, A::Frontmatter);
        assert!(
            p.runs.iter().all(|r| r.class != RC::Rule),
            "the label carries the boundary; nothing here draws a rule"
        );
    }

    #[test]
    fn frontmatter_presents_as_its_label_not_as_prose() {
        // Design 014 · 1's mis-render, finally fixed at the layer both
        // platforms read from: the block used to project COPIED, so every
        // surface that did not special-case it drew six lines of YAML above the
        // title. It presents as one substituted label now, and the words come
        // from here so the two apps cannot word it differently.
        let src = "---\ntitle: Field notes\ntags: [research, draft]\n---\n";
        let p = proj_with(
            src,
            RichOpts {
                doc_start: true,
                ..RichOpts::default()
            },
        );
        assert_eq!(p.affordance, A::Frontmatter);
        // The label KEEPS the block's trailing newline (design 018 · S2 · 4).
        // The block owns it now — `segment` gives frontmatter its trailing
        // blank line — so handing it back is what makes storage come out
        // byte-identical to when the gap owned it. A surface that renders the
        // label does not move by a pixel.
        assert_eq!(p.text, "Metadata · 2 keys\n");
        assert_eq!(p.rich_len, "Metadata · 2 keys\n".chars().count() as u32);
        assert_eq!(p.source_len, src.chars().count() as u32);
        // ONE run over the WHOLE source: the block stays addressable, so the
        // caret still reveals the raw bytes on entry exactly as a fence does.
        assert_eq!(p.runs.len(), 1);
        assert_eq!(p.runs[0].kind, RichRunKind::Substituted);
        assert_eq!(p.runs[0].class, RC::FrontmatterLabel);
        assert_eq!(p.runs[0].source, Range::new(0, src.chars().count()));
    }

    #[test]
    fn the_frontmatter_label_counts_one_key_in_the_singular() {
        let p = proj_with(
            "---\ntitle: Only\n---\n",
            RichOpts {
                doc_start: true,
                ..RichOpts::default()
            },
        );
        assert_eq!(p.text, "Metadata · 1 key\n");
    }

    #[test]
    fn a_frontmatter_block_with_no_keys_prints_no_label_at_all() {
        // Design 027 · S4 · 1: the label is the DOOR to the concealed keys, so
        // it is never printed when there is nothing behind it. `Metadata · 0
        // keys` is a handle on an empty room, and 024 · 6 found it printed that
        // way on every label-ON surface since the projection shipped — the
        // count is computed here, so all five platforms read it from this line.
        let src = "---\n---\n\n";
        let p = proj_with(
            src,
            RichOpts {
                doc_start: true,
                ..RichOpts::default()
            },
        );
        assert_eq!(p.affordance, A::Frontmatter);
        // NOTHING, and the newlines go with it — the label-OFF answer (design
        // 018 · S2 · 4), because dropping only the label would leave the blank
        // line the label used to sit on.
        assert_eq!(p.text, "");
        assert_eq!(p.rich_len, 0);
        // Still ONE substituted run over the WHOLE source. The block stays
        // addressable, so the caret still reveals the raw fences on entry and
        // the author can type their first key between them. Copying the bytes
        // instead — the other way to have no label — is the YAML-read-as-prose
        // mis-render design 014 · 1 opened with.
        assert_eq!(p.source_len, src.chars().count() as u32);
        assert_eq!(p.runs.len(), 1);
        assert_eq!(p.runs[0].kind, RichRunKind::Substituted);
        assert_eq!(p.runs[0].class, RC::FrontmatterLabel);
        assert_eq!(p.runs[0].source, Range::new(0, src.chars().count()));

        // And Sprig Edit's macOS window — where 018 · S2 · 4 turns the label
        // off because the sticky header already carries the count AND the door
        // to the pane — reads the same nothing. That is the safety property of
        // this ruling: it can only ever print LESS than before, never more, so
        // no surface can grow a second entrance out of it.
        let off = proj_with(
            src,
            RichOpts {
                doc_start: true,
                frontmatter_label: false,
                ..RichOpts::default()
            },
        );
        assert_eq!(off.text, "");
        assert_eq!(off.runs.len(), 1);
        assert_eq!(off.runs[0].class, RC::FrontmatterLabel);
    }

    #[test]
    fn a_frontmatter_block_of_only_comments_states_no_keys_either() {
        // The way an emptied block actually looks in a file: the author deleted
        // the keys and left the note about them. A comment is not a key, so
        // there is still nothing behind the label.
        let p = proj_with(
            "---\n# filled in by the importer\n---\n",
            RichOpts {
                doc_start: true,
                ..RichOpts::default()
            },
        );
        assert_eq!(p.affordance, A::Frontmatter);
        assert_eq!(p.text, "");
    }

    #[test]
    fn frontmatter_label_off_projects_the_block_to_nothing() {
        // Design 018 · S2 · 4: a surface with a Metadata pane and a header
        // state line carries the count twice already, so its reading column
        // shows no trace of the block at all.
        //
        // The block is STILL claimed and still one substituted run over the
        // whole source — only the substitution is empty. That is what keeps the
        // caret's reveal-on-entry and the offset map working: a block that
        // vanished from the projection would take its offsets with it.
        // The block as `segment` now hands it over: fences, newline, and the
        // blank line it owns (design 018 · S2 · 4).
        let src = "---\ntitle: A\ndate: 2026-08-09\n---\n\n";
        let p = proj_with(
            src,
            RichOpts {
                doc_start: true,
                frontmatter_label: false,
                ..RichOpts::default()
            },
        );
        assert_eq!(p.affordance, A::Frontmatter);
        // NOTHING — the newlines go with it. Projecting only the label away
        // would have left the blank line the label used to sit on, which is
        // the whole defect this ruling was reopened to fix.
        assert_eq!(p.text, "");
        assert_eq!(p.rich_len, 0);
        assert_eq!(p.source_len, src.chars().count() as u32);
        assert_eq!(p.runs.len(), 1);
        assert_eq!(p.runs[0].kind, RichRunKind::Substituted);
        assert_eq!(p.runs[0].class, RC::FrontmatterLabel);
        assert_eq!(p.runs[0].source, Range::new(0, src.chars().count()));
    }

    #[test]
    fn frontmatter_label_defaults_on_so_no_caller_loses_it_silently() {
        // The flag is additive: every surface that predates 018 keeps the
        // label by saying nothing, which is the whole reason it defaults true.
        assert!(RichOpts::default().frontmatter_label);
    }

    #[test]
    fn frontmatter_label_off_still_leaves_a_block_that_does_not_parse_alone() {
        // The classifier claimed it; the parser disagrees. Blanking the bytes
        // on a disagreement would be worse than showing them, in both settings.
        let src = "---\nnot: [valid\n---\n";
        let off = proj_with(
            src,
            RichOpts {
                doc_start: true,
                frontmatter_label: false,
                ..RichOpts::default()
            },
        );
        if off.affordance == A::Frontmatter {
            // It parsed after all — then the ruling applies and it is empty.
            assert_eq!(off.text, "");
        } else {
            // It did not — the bytes are copied verbatim, exactly as before.
            assert_eq!(off.text, src);
        }
    }

    #[test]
    fn a_fence_conceals_its_delimiters_and_keeps_its_body_live() {
        // Design 016 · 1. A code fence is the one "widget" whose content the
        // reader is meant to see verbatim: the only real syntax in it is the
        // two delimiter lines and the info string. So those conceal — the
        // surface's head band carries the language instead — and the code stays
        // copied, live, editable text (013 · 2.3).
        let p = proj("```swift\nlet x = 1\n```");
        assert_eq!(p.affordance, A::CodeFence);
        assert_eq!(p.text, "\nlet x = 1\n");

        let kinds: Vec<_> = p.runs.iter().map(|r| r.kind).collect();
        assert_eq!(kinds, vec![K::Concealed, K::Copied, K::Concealed]);
        // The runs still cover ALL of the source, contiguously — that is what
        // keeps every offset question answerable in both directions.
        assert_eq!(p.runs[0].source.start, 0);
        assert_eq!(
            p.runs.last().unwrap().source.end,
            "```swift\nlet x = 1\n```".chars().count() as u32
        );
        assert_eq!(p.runs[1].class, RC::CodeContent);
    }

    #[test]
    fn a_fence_conceals_the_delimiter_text_but_never_its_newline() {
        // Collapsing the line break would merge the delimiter line into the
        // code and make the block impossible to leave by arrowing — the rule
        // the web's per-line decorations have always kept, now stated once for
        // both platforms.
        let p = proj("```\nplain\n```");
        assert!(p.text.starts_with('\n'), "the opener's newline survives");
        assert!(p.text.ends_with('\n'), "the closer's newline survives");
        assert_eq!(p.text, "\nplain\n");
    }

    #[test]
    fn a_fence_still_being_typed_has_no_closing_delimiter_to_conceal() {
        // The author has opened a fence and not closed it. Its body simply runs
        // to the end; nothing at the bottom is claimed as a delimiter, so no
        // line of the code they are writing goes invisible.
        let p = proj("```swift\nlet x = 1");
        assert_eq!(p.affordance, A::CodeFence);
        assert_eq!(p.text, "\nlet x = 1");
        let kinds: Vec<_> = p.runs.iter().map(|r| r.kind).collect();
        assert_eq!(kinds, vec![K::Concealed, K::Copied]);
    }

    #[test]
    fn a_longer_run_closes_a_fence_and_a_shorter_one_does_not() {
        // ````md holding ``` examples: the inner fences are CODE, and only the
        // four-backtick line ends the block.
        let p = proj("````md\n```\ninner\n```\n````");
        assert_eq!(p.text, "\n```\ninner\n```\n");
    }

    #[test]
    fn an_indented_fence_still_conceals() {
        let p = proj("   ```swift\n   let x = 1\n   ```");
        assert_eq!(p.affordance, A::CodeFence);
        assert_eq!(p.text, "\n   let x = 1\n");
    }

    #[test]
    fn a_rule_in_the_body_keeps_its_full_measure_rule() {
        // One glyph, two meanings. A `---` is a fence only when it opens the
        // document and closes a mapping — everywhere else it is what it has
        // always been.
        let p = proj_with(
            "---",
            RichOpts {
                doc_start: true,
                ..RichOpts::default()
            },
        );
        assert_eq!(p.affordance, A::None);
        assert!(p.runs.iter().any(|r| r.class == RC::Rule));
    }

    #[test]
    fn both_math_spellings_reach_the_surface_as_one_affordance() {
        let dollars = proj("$$\np = 1 - x\n$$");
        let fence = proj("```math\np = 1 - x\n```");
        assert_eq!(dollars.affordance, A::MathBlock);
        assert_eq!(fence.affordance, A::MathBlock);
        // …and each is preserved exactly as written. A `$$` pair stays a `$$`
        // pair; a fence stays a fence.
        assert_eq!(dollars.text, "$$\np = 1 - x\n$$");
        assert_eq!(fence.text, "```math\np = 1 - x\n```");
    }

    #[test]
    fn an_ordinary_code_fence_is_still_a_code_fence() {
        assert_eq!(proj("```rust\nlet x = 1;\n```").affordance, A::CodeFence);
    }

    // --- design 029 · F2: the soft break (#2674) -----------------------------
    //
    // Nothing in any language asserted what a paragraph-internal newline
    // projects to before these: every multi-line `proj(…)` case above is a
    // fence, a table, frontmatter or a math block, all of which are claimed by
    // `detect_affordance` and never reach `treatment` at all. So the FIRST of
    // these tests pins the behaviour the option defaults to, not just the one
    // it changes.

    fn wrapped(src: &str) -> RichProjection {
        proj_with(
            src,
            RichOpts {
                soft_wrap: true,
                ..RichOpts::default()
            },
        )
    }

    #[test]
    fn a_paragraph_newline_is_a_space_unless_the_reader_asks_for_the_line() {
        // 029 · session 1 · Rule 2 INVERTED this default. Visual mode’s promise is
        // that source apparatus is concealed, and a hard wrap at 80 columns is
        // apparatus — the same category as a heading marker, and honouring it in
        // the reading face is the same error as printing the `#`. The author’s
        // wrap is not lost: it is in the file, Source shows it byte for byte, and
        // export still hardens per `SoftBreakPolicy`.
        let src = "one line
two line";
        let p = proj(src);
        assert_invariants(&p, src);
        assert_roundtrip(&p);
        assert_eq!(p.text, "one line two line");
        assert!(p.runs.iter().any(|r| r.class == RC::SoftBreak));
    }

    #[test]
    fn the_line_break_survives_when_soft_wrap_is_switched_off() {
        // The option did not go away, and decision 13’s `breaks: true` behaviour
        // is still reachable — it is simply no longer what a surface gets by
        // saying nothing.
        let src = "one line
two line";
        let p = proj_with(
            src,
            RichOpts {
                soft_wrap: false,
                ..RichOpts::default()
            },
        );
        assert_invariants(&p, src);
        assert_roundtrip(&p);
        assert_eq!(
            p.text,
            "one line
two line"
        );
        assert!(!p.runs.iter().any(|r| r.class == RC::SoftBreak));
    }

    #[test]
    fn soft_wrap_projects_a_paragraph_newline_as_one_space() {
        let p = wrapped("one line\ntwo line");
        assert_eq!(p.text, "one line two line");
        // One source character in, one rich character out — the seam stays
        // navigable and both offset maps stay clean.
        let seam = p
            .runs
            .iter()
            .find(|r| r.class == RC::SoftBreak)
            .expect("the newline projects as a soft break");
        assert_eq!(seam.kind, K::Substituted);
        assert_eq!(seam.text.as_deref(), Some(" "));
        assert_eq!(seam.source.end - seam.source.start, 1);
        assert_eq!(seam.rich.end - seam.rich.start, 1);
    }

    #[test]
    fn soft_wrap_leaves_a_two_space_hard_break_alone() {
        // The author asked for a break in the bytes. Two trailing spaces is
        // CommonMark's way of asking, and #2674's scope says it must survive.
        let p = wrapped("one line  \ntwo line");
        assert_eq!(p.text, "one line  \ntwo line");
        assert!(!p.runs.iter().any(|r| r.class == RC::SoftBreak));
    }

    #[test]
    fn soft_wrap_leaves_a_backslash_hard_break_alone() {
        let p = wrapped("one line\\\ntwo line");
        assert_eq!(p.text, "one line\\\ntwo line");
        assert!(!p.runs.iter().any(|r| r.class == RC::SoftBreak));
    }

    #[test]
    fn soft_wrap_never_runs_two_list_items_together() {
        // The newline after `- a` is the same 1-char BodyText span the
        // paragraph case has. Joining on the span alone would render `– a – b`
        // on one line, which is the reason the seam is earned per line kind.
        let p = wrapped("- a\n- b");
        assert_eq!(p.text, "– a\n– b");
        assert!(!p.runs.iter().any(|r| r.class == RC::SoftBreak));
    }

    #[test]
    fn soft_wrap_never_runs_ordered_items_together_whatever_their_number() {
        // 036 · finding 18. `interrupts_lazy_paragraph` answers CommonMark's
        // PARAGRAPH question — only `1.` may interrupt one — but a seam INSIDE
        // a list is between two items, and `2.` starts one whatever
        // `ordered_one` says. The fixture is `03-lists-and-return.md:23-25`.
        let p = wrapped("1. First\n2. Second\n3. Third");
        assert_eq!(p.text, "1. First\n2. Second\n3. Third");
        assert!(!p.runs.iter().any(|r| r.class == RC::SoftBreak));
        // A lazy continuation of an ITEM is still out of scope (#2674, see
        // `soft_break_offsets`): joining it means deciding what happens to the
        // continuation line's indent, which is a projection change of its own.
        // Pinned here so the clause above is seen to change only the seam
        // BETWEEN items, not the seam inside one.
        let lazy = wrapped("1. First line\nof the first item");
        assert_eq!(lazy.text, "1. First line\nof the first item");
        assert!(!lazy.runs.iter().any(|r| r.class == RC::SoftBreak));
    }

    #[test]
    fn soft_wrap_never_pulls_prose_up_into_a_heading() {
        let p = wrapped("# Title\nProse under it.");
        assert_eq!(p.text, "Title\nProse under it.");
        assert!(!p.runs.iter().any(|r| r.class == RC::SoftBreak));
        // …and the mirror: a heading may not swallow the line above it either.
        let up = wrapped("Prose above it.\n# Title");
        assert_eq!(up.text, "Prose above it.\nTitle");
        assert!(!up.runs.iter().any(|r| r.class == RC::SoftBreak));
    }

    #[test]
    fn soft_wrap_leaves_a_blockquote_exactly_where_it_was() {
        // Deliberately out of scope (see `soft_break_offsets`): joining these
        // means deciding what happens to the continuation line's `> `, which is
        // a projection change of its own.
        let p = wrapped("> a\n> b");
        assert_eq!(p.text, "▎ a\n▎ b");
        assert!(!p.runs.iter().any(|r| r.class == RC::SoftBreak));
    }

    #[test]
    fn soft_wrap_does_not_swallow_a_setext_underline() {
        // The line break survives; what the underline itself projects to is a
        // separate (older) question — `=====` also reads as a `==…==` highlight
        // pair, which is why this asserts the SEAM rather than the text.
        let p = wrapped("Title\n=====");
        assert!(!p.runs.iter().any(|r| r.class == RC::SoftBreak));
        // Since 036 · R19 the underline is a heading's apparatus and conceals
        // with the newline before it — but as a CONCEALED run, never as a soft
        // break, which is the seam this test guards.
        assert_eq!(p.text, "Title");
    }

    #[test]
    fn soft_wrap_stops_at_a_blank_line() {
        let p = wrapped("one line\n\ntwo line");
        assert_eq!(p.text, "one line\n\ntwo line");
        assert!(!p.runs.iter().any(|r| r.class == RC::SoftBreak));
    }

    #[test]
    fn soft_wrap_joins_every_seam_of_a_hard_wrapped_paragraph() {
        // Three source lines, two seams, one visual line.
        let p = wrapped("alpha\nbeta\ngamma");
        assert_eq!(p.text, "alpha beta gamma");
        assert_eq!(
            p.runs.iter().filter(|r| r.class == RC::SoftBreak).count(),
            2
        );
    }

    #[test]
    fn the_029_fixture_paragraph_becomes_one_line() {
        // Verbatim from the one fixture design 029 rendered on all six
        // surfaces (`fixture-field-notes.md`). This is the paragraph in the
        // `02-visual-*` shots that breaks after "also the" on every one of
        // them — the finding, in the bytes that produced it.
        let src = "The spring range is the number everything else is derived from. It is also the\none we have never measured twice the same way.";
        let p = wrapped(src);
        assert_eq!(
            p.text,
            "The spring range is the number everything else is derived from. It is also the one we have never measured twice the same way."
        );
        assert!(!p.text.contains('\n'));
    }

    #[test]
    fn soft_wrap_never_runs_prose_into_a_table_row() {
        // Segmentation puts a table in its own block, so this shape reaches the
        // projection only from a caller handing it an unsegmented span — which
        // is exactly when a join would be hardest to explain.
        let p = wrapped("prose here\n| a | b |\n| --- | --- |");
        assert!(p.text.starts_with("prose here\n"));
        assert!(!p.runs.iter().any(|r| r.class == RC::SoftBreak));
    }

    #[test]
    fn soft_wrap_is_inert_in_source_mode() {
        // The scanner's span boundaries are what source mode tints from, and 27
        // golden `highlightSpans` vectors pin them. The switch may not move one.
        let src = "one line\ntwo line";
        let off = crate::highlight_spans(src, &crate::HighlightOpts::default());
        let on = crate::highlight_spans(
            src,
            &crate::HighlightOpts {
                soft_wrap: true,
                ..crate::HighlightOpts::default()
            },
        );
        assert_eq!(off, on);
    }
}
