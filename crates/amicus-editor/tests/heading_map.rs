//! Position-preservation contract for save-time heading conversion.
use amicus_editor::{canonicalise_headings_mapped, map_to_source, map_to_visual, HeadingStyle};

fn check(source: &str, style: HeadingStyle, expected: &str) -> amicus_editor::FormatResult {
    let result = canonicalise_headings_mapped(source, style);
    assert_eq!(result.new_source, expected);
    let original: Vec<char> = source.chars().collect();
    let converted: Vec<char> = result.new_source.chars().collect();
    let mut source_end = 0;
    let mut visual_end = 0;
    for segment in &result.map.segments {
        assert_eq!(segment.source.start, source_end);
        assert_eq!(segment.visual.start, visual_end);
        assert!(segment.source.end >= source_end);
        assert!(segment.visual.end >= visual_end);
        if segment.visible {
            assert_eq!(
                original[segment.source.start as usize..segment.source.end as usize],
                converted[segment.visual.start as usize..segment.visual.end as usize]
            );
            for position in segment.source.start..segment.source.end {
                let mapped = map_to_visual(&result.map, position);
                assert_eq!(
                    mapped,
                    segment.visual.start + position - segment.source.start
                );
                assert_eq!(map_to_source(&result.map, mapped), position);
            }
        } else {
            assert!(
                segment.source.start == segment.source.end
                    || segment.visual.start == segment.visual.end
            );
        }
        source_end = segment.source.end;
        visual_end = segment.visual.end;
    }
    assert_eq!(source_end as usize, original.len());
    assert_eq!(visual_end as usize, converted.len());
    assert_eq!(result.map.source_len, source_end);
    assert_eq!(result.map.visual_len, visual_end);
    assert_eq!(map_to_visual(&result.map, source_end), visual_end);
    result
}

#[test]
fn heading_map_preserves_title_selection_and_later_caret() {
    let source = "# Header\n\nBody changed";
    let result = check(
        source,
        HeadingStyle::Setext,
        "Header\n======\n\nBody changed",
    );
    assert_eq!(map_to_visual(&result.map, 2), 0);
    assert_eq!(map_to_visual(&result.map, 8), 6);
    assert_eq!(map_to_visual(&result.map, 10), 15);
    assert_eq!(map_to_visual(&result.map, 22), 27);
    let reverse = check(&result.new_source, HeadingStyle::Atx, source);
    assert_eq!(map_to_visual(&reverse.map, 0), 2);
    assert_eq!(map_to_visual(&reverse.map, 15), 10);
}

#[test]
fn heading_map_uses_code_points_and_distinguishes_repeated_titles() {
    let result = check(
        "🦀\n\n# A😀B ##\n\n# A😀B\n",
        HeadingStyle::Setext,
        "🦀\n\nA😀B\n===\n\nA😀B\n===\n",
    );
    assert_eq!(map_to_visual(&result.map, 6), 4);
    assert_eq!(map_to_visual(&result.map, 16), 13);
}

#[test]
fn heading_map_joins_multiline_setext_and_keeps_crlf() {
    let result = check(
        "  First  \r\n second 😀 \r\n===\r\n\r\nTail",
        HeadingStyle::Atx,
        "# First second 😀\r\n\r\nTail",
    );
    assert_eq!(map_to_visual(&result.map, 2), 2);
    assert_eq!(map_to_visual(&result.map, 12), 8);
    check(
        "# A\r\n## B\r\n",
        HeadingStyle::Setext,
        "A\r\n===\r\n\r\nB\r\n---\r\n",
    );
}

#[test]
fn heading_map_keeps_protected_content_and_noop_positions() {
    for style in [HeadingStyle::Atx, HeadingStyle::Setext] {
        for source in [
            "",
            "plain 😀 text",
            "### Third\r\n",
            "#\n",
            "---\ntitle: 😀\n---\n\n```\n# Fenced\nTitle\n===\n```\n",
        ] {
            let result = check(source, style, source);
            for position in 0..=source.chars().count() as u32 {
                assert_eq!(map_to_visual(&result.map, position), position);
            }
        }
    }
    check(
        "before\n# After",
        HeadingStyle::Setext,
        "before\n\nAfter\n=====",
    );
    check("Title\n===", HeadingStyle::Atx, "# Title");
}

proptest::proptest! {
    #[test]
    fn heading_map_covers_mixed_unicode_documents(
        lines in proptest::collection::vec(proptest::sample::select(vec![
            "# A😀B", "## Closed ##", "### third", "", "body é", "  title  ",
            "===", "---", "- list", "> quote", "```", "~~~", "| cell |", "| --- |",
        ]), 0..30),
        crlf in proptest::bool::ANY,
    ) {
        let source = lines.join(if crlf { "\r\n" } else { "\n" });
        for style in [HeadingStyle::Atx, HeadingStyle::Setext] {
            let expected = amicus_editor::canonicalise_headings(&source, style);
            check(&source, style, &expected);
        }
    }
}
