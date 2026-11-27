//! Golden and property coverage for the canonical cross-binding fence contract.

use amicus_editor::{
    fence_body, highlight_spans, parse_fence_block, segment, set_fence_language, BlockKind,
    FenceDelimiter, HighlightClass, HighlightOpts, SegmentOpts,
};
use proptest::prelude::*;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    source: String,
    delimiter: FenceDelimiter,
    delimiter_len: u32,
    language: String,
    info_suffix: String,
    closed: bool,
    body: String,
    new_language: String,
    mutated: String,
}

#[test]
fn golden_fence_vectors_match() {
    let cases: Vec<Case> =
        serde_json::from_str(include_str!("fence_vectors.json")).expect("vectors parse");
    for case in cases {
        let parsed =
            parse_fence_block(&case.source).unwrap_or_else(|| panic!("{} should parse", case.name));
        assert_eq!(parsed.delimiter, case.delimiter, "{}", case.name);
        assert_eq!(parsed.delimiter_len, case.delimiter_len, "{}", case.name);
        assert_eq!(parsed.language, case.language, "{}", case.name);
        assert_eq!(parsed.info_suffix, case.info_suffix, "{}", case.name);
        assert_eq!(parsed.closing_range.is_some(), case.closed, "{}", case.name);
        assert_eq!(
            fence_body(&case.source).as_deref(),
            Some(case.body.as_str())
        );
        assert_eq!(
            set_fence_language(&case.source, &case.new_language).as_deref(),
            Some(case.mutated.as_str()),
            "{}",
            case.name
        );
    }
}

#[test]
fn segmentation_highlighting_and_affordance_share_long_fence_grammar() {
    let source = "````math\na < b\n`````";
    let blocks = segment(source, &SegmentOpts::default());
    assert_eq!(blocks.len(), 1);
    assert_eq!(blocks[0].kind, BlockKind::Code);

    let spans = highlight_spans(source, &HighlightOpts::default());
    assert_eq!(
        spans
            .iter()
            .filter(|span| span.kind == HighlightClass::CodeFence)
            .count(),
        2
    );

    let projection = amicus_editor::rich_projection(source, &Default::default());
    assert_eq!(
        serde_json::to_value(projection.affordance).unwrap(),
        "mathBlock"
    );
}

#[test]
fn four_space_pseudo_fence_is_prose_everywhere() {
    let source = "    ```rust\ntext\n    ```";
    assert!(parse_fence_block(source).is_none());
    assert_eq!(
        segment(source, &SegmentOpts::default())[0].kind,
        BlockKind::Paragraph
    );
    assert!(!highlight_spans(source, &HighlightOpts::default())
        .iter()
        .any(|span| span.kind == HighlightClass::CodeFence));
}

proptest! {
    #[test]
    fn language_mutation_round_trips_and_preserves_tail(
        marker in prop_oneof![Just('`'), Just('~')],
        length in 3usize..10,
        indent in 0usize..4,
        language in "[A-Za-z][A-Za-z0-9_+-]{0,12}",
        replacement in "[A-Za-z][A-Za-z0-9_+-]{0,12}",
    ) {
        let delimiter: String = std::iter::repeat_n(marker, length).collect();
        let source = format!("{}{}{},ignore {{#x}}\n💡 body\n{}", " ".repeat(indent), delimiter, language, delimiter);
        let changed = set_fence_language(&source, &replacement).expect("generated fence parses");
        let parsed = parse_fence_block(&changed).expect("mutated fence reparses");
        prop_assert_eq!(parsed.language, replacement);
        prop_assert_eq!(parsed.info_suffix, ",ignore {#x}");
        prop_assert_eq!(parsed.delimiter_len, length as u32);
        let expected_tail = format!("\n💡 body\n{}", delimiter);
        prop_assert!(changed.ends_with(&expected_tail));
    }
}
