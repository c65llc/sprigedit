//! Adversarial and property coverage for the settled document-analysis API.

use amicus_editor::{
    analyze_document, footnote_definitions, footnote_labels, footnote_references, segment,
    DocumentAnalysisOpts, OutlineKind, SegmentOpts,
};
use proptest::prelude::*;

fn assert_analysis_invariants(source: &str, opts: DocumentAnalysisOpts) {
    let analysis = analyze_document(source, &opts);
    assert_eq!(
        analysis.blocks,
        segment(source, &SegmentOpts::default()),
        "analysis and compatibility segment facade diverged"
    );
    assert_eq!(analysis.footnotes.labels, footnote_labels(source));
    assert_eq!(analysis.footnotes.references, footnote_references(source));
    assert_eq!(analysis.footnotes.definitions, footnote_definitions(source));
    assert_eq!(analysis.outline.source_len, source.chars().count() as u32);
    assert_eq!(
        analysis.outline.source_utf16_len,
        source.encode_utf16().count() as u32
    );
    assert_eq!(
        analysis.outline.heading_count,
        analysis
            .outline
            .entries
            .iter()
            .filter(|entry| entry.kind == OutlineKind::Heading)
            .count() as u32
    );
    assert_eq!(
        analysis.outline.block_count + analysis.outline.heading_count,
        analysis.outline.entries.len() as u32
    );
    for entry in &analysis.outline.entries {
        assert!(analysis.blocks.iter().any(|block| {
            block.source_range == entry.source_range && block.source_utf16 == entry.source_utf16
        }));
    }
    for reference in &analysis.footnotes.references {
        assert_eq!(
            analysis
                .footnotes
                .labels
                .get(reference.ordinal.saturating_sub(1) as usize),
            Some(&reference.label)
        );
    }
}

#[test]
fn thousands_of_unique_and_duplicate_notes_keep_constant_time_ordinals() {
    let mut source = String::new();
    for index in 0..2_048 {
        source.push_str(&format!("[^note-{index}] "));
    }
    for index in (0..2_048).rev() {
        source.push_str(&format!("\n[^note-{index}]: definition {index}"));
    }
    // Duplicate references should reuse the first ordinal without searching a
    // growing label vector for every token.
    source.push_str("\nagain [^note-0] [^note-2047]");

    let analysis = analyze_document(&source, &DocumentAnalysisOpts::default());
    assert_eq!(analysis.footnotes.labels.len(), 2_048);
    assert_eq!(analysis.footnotes.references.len(), 2_050);
    assert_eq!(analysis.footnotes.references[2_048].ordinal, 1);
    assert_eq!(analysis.footnotes.references[2_049].ordinal, 2_048);
    assert_eq!(analysis.footnotes.definitions[0].ordinal, 2_048);
    assert_eq!(analysis.footnotes.definitions[2_047].ordinal, 1);
}

#[test]
fn fence_content_never_leaks_into_outline_headings() {
    let source = "# Real\n\n````rust\n## Not a heading\n```\nstill fenced\n````\n\n### Also real";
    let analysis = analyze_document(source, &DocumentAnalysisOpts::default());
    let headings: Vec<&str> = analysis
        .outline
        .entries
        .iter()
        .filter(|entry| entry.kind == OutlineKind::Heading)
        .map(|entry| entry.label.as_str())
        .collect();
    assert_eq!(headings, ["Real", "Also real"]);
}

proptest! {
    #[test]
    fn arbitrary_unicode_analysis_matches_compatibility_facades(
        chars in proptest::collection::vec(any::<char>(), 0..512),
        marks_notation in any::<bool>(),
        inline_math in any::<bool>(),
        soft_wrap in any::<bool>(),
    ) {
        let source: String = chars.into_iter().collect();
        assert_analysis_invariants(
            &source,
            DocumentAnalysisOpts { marks_notation, inline_math, soft_wrap },
        );
    }
}
