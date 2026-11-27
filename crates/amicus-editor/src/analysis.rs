//! Whole-document settled analysis.
//!
//! Surfaces need grammar resolution, frontmatter, footnotes, structural blocks,
//! and outline facts at the same settle boundary. Computing each through its
//! historical facade independently repeats full-document decoding and can even
//! mix answers from different revisions. This module returns one value snapshot
//! and derives the outline from the already-built block table.

use crate::{
    Block, BlockKind, DocumentAnalysis, DocumentAnalysisOpts, DocumentGrammar, DocumentOutline,
    Frontmatter, OutlineEntry, OutlineKind, SegmentOpts,
};

pub(crate) fn analyze(source: &str, opts: &DocumentAnalysisOpts) -> DocumentAnalysis {
    let frontmatter = crate::frontmatter::parse(source);
    let grammar = resolve_grammar(frontmatter.as_ref(), opts);
    let footnotes = crate::footnote::index(source);
    let blocks = crate::blocks::segment_with_frontmatter(
        source,
        &SegmentOpts::default(),
        frontmatter.as_ref(),
    );
    let outline = outline(source, &blocks);

    DocumentAnalysis {
        grammar,
        frontmatter,
        blocks,
        footnotes,
        outline,
    }
}

fn resolve_grammar(
    frontmatter: Option<&Frontmatter>,
    opts: &DocumentAnalysisOpts,
) -> DocumentGrammar {
    let value = |key: &str| {
        frontmatter
            .and_then(|frontmatter| frontmatter.entries.iter().find(|entry| entry.key == key))
            .map(|entry| entry.value.as_str())
    };
    DocumentGrammar {
        marks_notation: grammar_override(value("marks"), "notation", None)
            .unwrap_or(opts.marks_notation),
        inline_math: grammar_override(value("math"), "inline", None).unwrap_or(opts.inline_math),
        soft_wrap: grammar_override(value("wrap"), "soft", Some("hard")).unwrap_or(opts.soft_wrap),
    }
}

fn grammar_override(value: Option<&str>, on_name: &str, off_name: Option<&str>) -> Option<bool> {
    let normalized = value?.trim().to_lowercase();
    if off_name.is_some_and(|name| normalized == name) {
        return Some(false);
    }
    match normalized.as_str() {
        "true" | "on" | "yes" => Some(true),
        "false" | "off" | "no" | "none" => Some(false),
        value if value == on_name => Some(true),
        _ => None,
    }
}

fn outline(source: &str, blocks: &[Block]) -> DocumentOutline {
    let chars: Vec<char> = source.chars().collect();
    let mut entries = Vec::new();
    let mut block_count = 0u32;
    let mut heading_count = 0u32;

    for block in blocks {
        let start = (block.source_range.start as usize).min(chars.len());
        let end = (block.source_range.end as usize).min(chars.len());
        if end <= start {
            continue;
        }
        let block_source: String = chars[start..end].iter().collect();
        let entry = match block.kind {
            BlockKind::Heading => heading_entry(&block_source, block),
            BlockKind::Code | BlockKind::PpBlock => fence_entry(&block_source, block),
            BlockKind::Table => Some(table_entry(&block_source, block)),
            BlockKind::Paragraph if is_dollar_math(&block_source) => Some(OutlineEntry {
                kind: OutlineKind::Math,
                level: 0,
                label: "display maths".to_string(),
                source_range: block.source_range,
                source_utf16: block.source_utf16,
            }),
            _ => None,
        };
        if let Some(entry) = entry {
            if entry.kind == OutlineKind::Heading {
                heading_count += 1;
            } else {
                block_count += 1;
            }
            entries.push(entry);
        }
    }

    let mut words = 0u32;
    let mut in_word = false;
    for value in &chars {
        if value.is_whitespace() {
            in_word = false;
        } else if !in_word {
            words += 1;
            in_word = true;
        }
    }

    DocumentOutline {
        entries,
        block_count,
        heading_count,
        words,
        source_len: chars.len() as u32,
        source_utf16_len: chars.iter().map(|value| value.len_utf16() as u32).sum(),
    }
}

fn heading_entry(source: &str, block: &Block) -> Option<OutlineEntry> {
    // Either spelling (036 · R19): `## Sub` or `Sub\n---`, the closing hashes
    // and the underline both stripped by the one reader that knows both.
    let (level, mut label) = crate::heading_style::heading_of(source)?;
    let level = level as usize;
    if label.is_empty() {
        label = "(untitled)".to_string();
    }
    Some(OutlineEntry {
        kind: OutlineKind::Heading,
        level: level as u8,
        label,
        source_range: block.source_range,
        source_utf16: block.source_utf16,
    })
}

fn fence_entry(source: &str, block: &Block) -> Option<OutlineEntry> {
    let fence = crate::fence::parse(source)?;
    let (kind, label) = if fence.language == "math" {
        (OutlineKind::Math, "display maths".to_string())
    } else {
        // The author's own string, VERBATIM (design 030 · 2). This read
        // `fence.language.to_lowercase()`, undocumented — the only transform in
        // this file with no comment beside it, which is what gave it away as
        // incidental rather than ruled.
        //
        // Casing is PRESENTATION and a fence's info string is the DOCUMENT'S
        // OWN DATA; the suite already says so, in the doc comment on the
        // Windows shell's frontmatter door: "the document's own strings are
        // reproduced verbatim", and an English casing convention in shared core
        // data is pushed at every surface with no way to decline. Chrome that
        // wants a case applies its own — the fence BAND upper-cases at its
        // drawing site, and that is where a register belongs.
        //
        // Lower-casing here is also what produced the THIRD casing 030 · 2
        // bans: with ````Rust` in the file the band read `RUST`, the
        // Windows outline `fence · Rust` (it re-derived the label through
        // `EditorFenceChrome.DisplayName` rather than reading this one), and
        // every other outline `fence · rust`.
        let language = if fence.language.is_empty() {
            "plain text".to_string()
        } else {
            fence.language.clone()
        };
        (OutlineKind::Fence, format!("fence · {language}"))
    };
    Some(OutlineEntry {
        kind,
        level: 0,
        label,
        source_range: block.source_range,
        source_utf16: block.source_utf16,
    })
}

fn table_entry(source: &str, block: &Block) -> OutlineEntry {
    let label = crate::table::parse(source).map_or_else(
        || "table".to_string(),
        |table| {
            format!(
                "table · {} × {}",
                table.cells.len().saturating_sub(1),
                table.align.len()
            )
        },
    );
    OutlineEntry {
        kind: OutlineKind::Table,
        level: 0,
        label,
        source_range: block.source_range,
        source_utf16: block.source_utf16,
    }
}

fn is_dollar_math(source: &str) -> bool {
    let mut lines = source.lines();
    if lines.next().is_none_or(|line| line.trim() != "$$") {
        return false;
    }
    let rest: Vec<&str> = lines.collect();
    rest.len() >= 2 && rest.last().is_some_and(|line| line.trim() == "$$")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontmatter_overrides_preferences_in_both_directions() {
        let source = "---\nmarks: notation\nmath: off\nwrap: hard\n---\n\n# Title";
        let analysis = analyze(
            source,
            &DocumentAnalysisOpts {
                marks_notation: false,
                inline_math: true,
                soft_wrap: true,
            },
        );
        assert_eq!(
            analysis.grammar,
            DocumentGrammar {
                marks_notation: true,
                inline_math: false,
                soft_wrap: false,
            }
        );
    }

    #[test]
    fn unknown_overrides_leave_preferences_in_charge() {
        let source = "---\nmarks: maybe\nmath: [inline]\nwrap: sometimes\n---";
        let opts = DocumentAnalysisOpts {
            marks_notation: true,
            inline_math: true,
            soft_wrap: true,
        };
        assert_eq!(
            analyze(source, &opts).grammar,
            DocumentGrammar {
                marks_notation: true,
                inline_math: true,
                soft_wrap: true,
            }
        );
    }

    #[test]
    fn outline_is_derived_from_structural_blocks() {
        let source =
            "# Top ##\n\n💡 prose\n\n````math\nx\n`````\n\n| A | B |\n| - | - |\n| 1 | 2 |";
        let analysis = analyze(source, &DocumentAnalysisOpts::default());
        assert_eq!(analysis.outline.heading_count, 1);
        assert_eq!(analysis.outline.block_count, 2);
        assert_eq!(analysis.outline.entries[0].label, "Top");
        assert_eq!(analysis.outline.entries[1].kind, OutlineKind::Math);
        assert_eq!(analysis.outline.entries[2].label, "table · 1 × 2");
        assert_eq!(analysis.outline.source_len, source.chars().count() as u32);
        assert_eq!(
            analysis.outline.source_utf16_len,
            source.encode_utf16().count() as u32
        );
    }

    /// 036 · R19 (C1/C2): a setext heading is a heading to the outline too —
    /// `Title\n===` at level 1, `Sub\n---` at level 2, the underline stripped
    /// from the label — so "both lines belong in the outline" is finally true.
    #[test]
    fn outline_lists_setext_headings() {
        let source = "Title\n===\n\nSub\n---\n\n# Three ##\n\npara\n\n---";
        let analysis = analyze(source, &DocumentAnalysisOpts::default());
        let rows: Vec<(u8, &str)> = analysis
            .outline
            .entries
            .iter()
            .map(|e| (e.level, e.label.as_str()))
            .collect();
        assert_eq!(rows, vec![(1, "Title"), (2, "Sub"), (1, "Three")]);
        assert_eq!(analysis.outline.heading_count, 3);
        assert_eq!(analysis.outline.entries[1].source_range.start, 11);
    }

    /// Design 030 · 2 — a fence row reproduces the author's info string, and
    /// applies no case transform in either direction.
    ///
    /// This label used to be `to_lowercase()`d here, which is what let the
    /// suite hold three casings of one word at once: the band `RUST`, the
    /// Windows outline `fence · Rust` (re-derived through its own
    /// `EditorFenceChrome.DisplayName`), and every other outline `fence · rust`.
    /// Casing is presentation; a fence's info string is the document's own data.
    #[test]
    fn a_fence_row_keeps_the_authors_casing() {
        for language in ["rust", "Rust", "RUST", "TypeScript", "cs", "nix"] {
            let source = format!("```{language}\nbody\n```\n");
            let analysis = analyze(&source, &DocumentAnalysisOpts::default());
            assert_eq!(
                analysis.outline.entries[0].label,
                format!("fence · {language}"),
                "the outline renamed or recased `{language}`"
            );
            assert_eq!(analysis.outline.entries[0].kind, OutlineKind::Fence);
        }
    }

    /// The absent-language spelling, pinned because two surfaces disagreed
    /// about it: this is lower-case `plain text`, while the fence PICKER's row
    /// is `Plain text`. The picker is a control and speaks in the chrome's
    /// register; an outline row does not.
    #[test]
    fn a_fence_with_no_language_is_lower_case_plain_text() {
        let analysis = analyze("```\nbody\n```\n", &DocumentAnalysisOpts::default());
        assert_eq!(analysis.outline.entries[0].label, "fence · plain text");
    }
}
