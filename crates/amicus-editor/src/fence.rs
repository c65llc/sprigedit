//! Canonical fenced-code parsing and mutation.
//!
//! Every editor surface needs the same answers for block segmentation,
//! source highlighting, rich affordances, typed `pp-block`s, and language
//! changes. Keep the CommonMark-sensitive rules here instead of letting those
//! paths grow subtly different regular expressions.

use crate::{FenceBlock, FenceDelimiter, Range};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FenceOpen<'a> {
    pub(crate) delimiter: FenceDelimiter,
    pub(crate) delimiter_len: usize,
    pub(crate) info: &'a str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FenceOpenChars {
    pub(crate) delimiter: FenceDelimiter,
    pub(crate) delimiter_len: usize,
}

impl FenceDelimiter {
    pub(crate) fn marker(self) -> char {
        match self {
            Self::Backtick => '`',
            Self::Tilde => '~',
        }
    }

    pub(crate) fn from_marker(marker: char) -> Option<Self> {
        match marker {
            '`' => Some(Self::Backtick),
            '~' => Some(Self::Tilde),
            _ => None,
        }
    }
}

/// Parse an opening fence line. CommonMark permits at most three leading
/// spaces, requires a run of at least three matching markers, and forbids a
/// backtick anywhere in a backtick fence's info string.
pub(crate) fn opening(line: &str) -> Option<FenceOpen<'_>> {
    let indent = line.bytes().take_while(|byte| *byte == b' ').count();
    if indent > 3 {
        return None;
    }
    let rest = &line[indent..];
    let marker = rest.chars().next()?;
    let delimiter = FenceDelimiter::from_marker(marker)?;
    let delimiter_len = rest.chars().take_while(|value| *value == marker).count();
    if delimiter_len < 3 {
        return None;
    }

    // Fence markers are ASCII, so their character count is also their byte
    // count. Keeping this parser on `&str` avoids allocating once per line in
    // segmentation.
    let info = rest[delimiter_len..].trim();
    if delimiter == FenceDelimiter::Backtick && info.contains('`') {
        return None;
    }
    Some(FenceOpen {
        delimiter,
        delimiter_len,
        info,
    })
}

/// Allocation-free twin of [`opening`] for the highlighter, which already has
/// the source as characters. The grammar lives in this module even though its
/// two hot callers use different source representations.
pub(crate) fn opening_chars(line: &[char]) -> Option<FenceOpenChars> {
    let indent = line.iter().take_while(|value| **value == ' ').count();
    if indent > 3 {
        return None;
    }
    let marker = *line.get(indent)?;
    let delimiter = FenceDelimiter::from_marker(marker)?;
    let delimiter_len = line[indent..]
        .iter()
        .take_while(|value| **value == marker)
        .count();
    if delimiter_len < 3 {
        return None;
    }
    if delimiter == FenceDelimiter::Backtick && line[indent + delimiter_len..].contains(&'`') {
        return None;
    }
    Some(FenceOpenChars {
        delimiter,
        delimiter_len,
    })
}

pub(crate) fn closes(line: &str, delimiter: FenceDelimiter, min_len: usize) -> bool {
    let indent = line.bytes().take_while(|byte| *byte == b' ').count();
    if indent > 3 {
        return false;
    }
    let rest = &line[indent..];
    let marker = delimiter.marker();
    let run = rest.chars().take_while(|value| *value == marker).count();
    run >= min_len && rest.chars().skip(run).all(char::is_whitespace)
}

pub(crate) fn closes_chars(line: &[char], delimiter: FenceDelimiter, min_len: usize) -> bool {
    let indent = line.iter().take_while(|value| **value == ' ').count();
    if indent > 3 {
        return false;
    }
    let marker = delimiter.marker();
    let run = line[indent..]
        .iter()
        .take_while(|value| **value == marker)
        .count();
    run >= min_len
        && line[indent + run..]
            .iter()
            .all(|value| value.is_whitespace())
}

fn line_ranges(chars: &[char]) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let mut start = 0;
    for (offset, value) in chars.iter().enumerate() {
        if *value == '\n' {
            ranges.push((start, offset));
            start = offset + 1;
        }
    }
    ranges.push((start, chars.len()));
    ranges
}

fn char_slice(chars: &[char], start: usize, end: usize) -> String {
    chars[start..end].iter().collect()
}

fn language_and_suffix(info: &str) -> (&str, &str) {
    let split = info
        .char_indices()
        .find(|(_, value)| value.is_whitespace() || matches!(value, ',' | '{'))
        .map(|(index, _)| index)
        .unwrap_or(info.len());
    (&info[..split], &info[split..])
}

pub(crate) fn parse(block_source: &str) -> Option<FenceBlock> {
    let chars: Vec<char> = block_source.chars().collect();
    let ranges = line_ranges(&chars);
    let &(opening_start, opening_end) = ranges.first()?;
    let opening_line = char_slice(&chars, opening_start, opening_end);
    let open = opening(&opening_line)?;
    let indent_len = opening_line
        .bytes()
        .take_while(|byte| *byte == b' ')
        .count();
    let (language, info_suffix) = language_and_suffix(open.info);

    let closing = ranges.iter().skip(1).find(|(start, end)| {
        closes_chars(&chars[*start..*end], open.delimiter, open.delimiter_len)
    });
    let closing_range = closing.map(|(start, end)| Range::new(*start, *end));
    let body_start = if opening_end < chars.len() {
        opening_end + 1
    } else {
        opening_end
    };
    let body_end = closing.map_or(chars.len(), |(start, _)| *start);

    Some(FenceBlock {
        indent: " ".repeat(indent_len),
        delimiter: open.delimiter,
        delimiter_len: open.delimiter_len as u32,
        info: open.info.to_string(),
        language: language.to_string(),
        info_suffix: info_suffix.to_string(),
        opening_range: Range::new(opening_start, opening_end),
        body_range: Range::new(body_start, body_end),
        closing_range,
    })
}

pub(crate) fn set_language(block_source: &str, language: &str) -> Option<String> {
    let parsed = parse(block_source)?;
    let language = language.trim();
    if language.chars().any(|value| {
        value.is_whitespace()
            || matches!(value, ',' | '{' | '\n' | '\r')
            || (parsed.delimiter == FenceDelimiter::Backtick && value == '`')
    }) {
        return None;
    }

    // Replace the language token in the authored opening line instead of
    // regenerating that line from the normalized public fields. `FenceBlock`
    // deliberately reports a trimmed info string, but mutation must retain
    // every byte around it: spaces/tabs after the marker run, suffix spacing,
    // and CRLF all belong to the author.
    let newline = block_source.find('\n').unwrap_or(block_source.len());
    let line_end = newline
        - usize::from(newline > 0 && block_source.as_bytes().get(newline - 1) == Some(&b'\r'));
    let opening_line = &block_source[..line_end];
    let delimiter_end = parsed.indent.len() + parsed.delimiter_len as usize;
    let raw_info = opening_line.get(delimiter_end..)?;
    let info_start = delimiter_end + (raw_info.len() - raw_info.trim_start().len());
    let language_end = info_start + parsed.language.len();
    if !opening_line.is_char_boundary(info_start) || !opening_line.is_char_boundary(language_end) {
        return None;
    }

    let mut rewritten = String::with_capacity(
        block_source.len() + language.len().saturating_sub(parsed.language.len()),
    );
    rewritten.push_str(&block_source[..info_start]);
    rewritten.push_str(language);
    rewritten.push_str(&block_source[language_end..]);
    Some(rewritten)
}

pub(crate) fn body(block_source: &str) -> Option<String> {
    let parsed = parse(block_source)?;
    let chars: Vec<char> = block_source.chars().collect();
    let start = parsed.body_range.start as usize;
    let mut end = parsed.body_range.end as usize;
    // A closed fence's body range reaches the closing line so source mapping is
    // contiguous. Clipboard content does not include the line ending whose
    // only job is to place that delimiter on its own line.
    if parsed.closing_range.is_some() && end > start && chars[end - 1] == '\n' {
        end -= 1;
        if end > start && chars[end - 1] == '\r' {
            end -= 1;
        }
    }
    Some(chars[start..end].iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commonmark_indentation_and_backtick_info_rules() {
        assert!(opening("   ```rust").is_some());
        assert!(opening("    ```rust").is_none());
        assert!(opening("\t```rust").is_none());
        assert!(opening("```ru`st").is_none());
        assert!(opening("~~~ru`st").is_some());
    }

    #[test]
    fn matching_close_requires_marker_length_and_indent() {
        let open = opening("````math").unwrap();
        assert!(!closes("```", open.delimiter, open.delimiter_len));
        assert!(!closes("    ````", open.delimiter, open.delimiter_len));
        assert!(!closes("~~~~", open.delimiter, open.delimiter_len));
        assert!(closes("  `````", open.delimiter, open.delimiter_len));
    }

    #[test]
    fn typed_parse_reports_ranges_and_attributes() {
        let source = "  ````rust,ignore {#demo}\n💡()\n`````";
        let parsed = parse(source).unwrap();
        assert_eq!(parsed.indent, "  ");
        assert_eq!(parsed.delimiter, FenceDelimiter::Backtick);
        assert_eq!(parsed.delimiter_len, 4);
        assert_eq!(parsed.language, "rust");
        assert_eq!(parsed.info_suffix, ",ignore {#demo}");
        assert_eq!(parsed.opening_range, Range::new(0, 25));
        assert_eq!(parsed.body_range, Range::new(26, 30));
        assert_eq!(parsed.closing_range, Some(Range::new(30, 35)));
    }

    #[test]
    fn language_mutation_preserves_fence_shape_attributes_and_body() {
        let source = "  ````rust,ignore {#demo}\n💡()\n`````";
        assert_eq!(
            set_language(source, "swift").as_deref(),
            Some("  ````swift,ignore {#demo}\n💡()\n`````")
        );
    }

    #[test]
    fn language_mutation_preserves_authored_info_spacing_and_line_endings() {
        assert_eq!(
            set_language("```  rust {#demo}\r\nbody\r\n```", "swift").as_deref(),
            Some("```  swift {#demo}\r\nbody\r\n```")
        );
        assert_eq!(
            set_language("~~~\tpython,linenums\nbody\n~~~", "rust").as_deref(),
            Some("~~~\trust,linenums\nbody\n~~~")
        );
        assert_eq!(set_language("```   ", "ts").as_deref(), Some("```   ts"));
        assert_eq!(
            set_language("```  rust {#demo}", "").as_deref(),
            Some("```   {#demo}")
        );
    }

    #[test]
    fn clipboard_body_excludes_only_the_delimiter_adjacent_line_ending() {
        assert_eq!(
            body("```text\nfirst\nsecond\n```").as_deref(),
            Some("first\nsecond")
        );
        assert_eq!(
            body("```text\r\nfirst\r\n```\r\n").as_deref(),
            Some("first")
        );
        assert_eq!(body("```text\nunfinished").as_deref(), Some("unfinished"));
    }
}
