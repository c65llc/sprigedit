//! Setext ↔ ATX (036 · R19). One module for the decision, and every reader
//! that has to agree with it: `blocks::segment`, `highlight`,
//! `rich_projection`, the outline (`analysis`), HTML export, and the block
//! toggle. The one WRITER, `canonicalise_headings`, lives here too.
//!
//! CommonMark §4.3: a paragraph followed by a line that is a pure run of `=`
//! (level 1) or `-` (level 2), at most three spaces in, is a setext heading.
//! Before this module the suite recognised the spelling NOWHERE — the
//! segmenter called `Title\n===` a paragraph, the highlighter drew `---`
//! under prose as a rule, and the outline skipped both — while two comments
//! claimed the formatter canonicalised it away (it never did; C1).

use crate::HeadingStyle;

/// `Some(1)` for a pure `=` run, `Some(2)` for a pure `-` run, up to three
/// leading spaces, trailing whitespace allowed — CommonMark §4.3's underline.
pub(crate) fn setext_underline_level(line: &str) -> Option<u32> {
    let indent = line.chars().take_while(|&c| c == ' ').count();
    if indent > 3 {
        return None;
    }
    let body = line[indent..].trim_end();
    let mut chars = body.chars();
    let first = chars.next()?;
    let level = match first {
        '=' => 1,
        '-' => 2,
        _ => return None,
    };
    chars.all(|c| c == first).then_some(level)
}

/// Whether `line` is prose that an underline beneath it can turn into a
/// heading: non-blank, and not itself a block opener (an ATX heading, a list
/// item, a quote line, a fence) nor rule-or-setext-shaped — `---\n---` is two
/// rules, not a heading made of one, and `===\n===` is left alone by the
/// same rule.
pub(crate) fn setext_text_line(line: &str) -> bool {
    !line.trim().is_empty()
        && crate::blocks::heading_level(line).is_none()
        && !crate::blocks::is_list_item(line)
        && !crate::blocks::is_quote_line(line)
        && !crate::blocks::is_fence(line)
        && !crate::format::rule_or_setext(line)
}

/// The setext level line `i` carries, over `line_ranges`-shaped `lines`: the
/// line below it is an underline and this line is prose that can hold one.
/// The one probe the highlighter and the block toggle share, so they cannot
/// disagree about which `---` is an underline and which is a rule.
pub(crate) fn setext_pair(chars: &[char], lines: &[(usize, usize)], i: usize) -> Option<u32> {
    let &(ns, ne) = lines.get(i + 1)?;
    let next: String = chars[ns..ne].iter().collect();
    let level = setext_underline_level(&next)?;
    let (ls, le) = lines[i];
    let line: String = chars[ls..le].iter().collect();
    setext_text_line(&line).then_some(level)
}

/// The underline for `text` at `level` (1 → `=`, 2 → `-`): as long as the
/// text, never shorter than three so it cannot be mistaken for a list marker
/// or an empty line.
pub(crate) fn setext_underline(text: &str, level: usize) -> String {
    let ch = if level == 1 { '=' } else { '-' };
    ch.to_string().repeat(text.trim().chars().count().max(3))
}

/// See [crate::canonicalise_headings].
pub(crate) fn canonicalise_headings(source: &str, style: HeadingStyle) -> String {
    convert(source, style, false).new_source
}

/// The same conversion with provenance for copied text and rewritten syntax.
pub(crate) fn canonicalise_headings_mapped(
    source: &str,
    style: HeadingStyle,
) -> crate::FormatResult {
    convert(source, style, true)
}

fn convert(source: &str, style: HeadingStyle, mapped: bool) -> crate::FormatResult {
    let fm_chars = crate::frontmatter::parse(source).map_or(0, |fm| fm.block.end as usize);
    let fm_bytes = source
        .char_indices()
        .nth(fm_chars)
        .map_or(source.len(), |(b, _)| b);
    let rest = &source[fm_bytes..];
    let mut out = HeadingOutput::new(source, mapped);
    out.copy(0, fm_bytes);
    let doc_term = if rest.contains("\r\n") { "\r\n" } else { "\n" };
    let mut fence: Option<(char, usize)> = None;
    let mut pending: Vec<(&str, &str, usize)> = Vec::new();
    let mut pending_is_lazy = false;
    let mut last: Option<&str> = None;
    let mut offset = fm_bytes;
    for raw in rest.split_inclusive('\n') {
        let start = offset;
        offset += raw.len();
        let (body, term) = split_terminator(raw);
        if let Some((ch, len)) = fence {
            out.copy(start, offset);
            last = Some(body);
            if crate::blocks::fence_closes(body, ch, len) {
                fence = None;
            }
            continue;
        }
        if let Some(open) = crate::blocks::fence_open(body) {
            flush(&mut pending, &mut out);
            out.copy(start, offset);
            last = Some(body);
            fence = Some(open);
            continue;
        }
        match style {
            HeadingStyle::Atx => {
                if let Some(level) = setext_underline_level(body) {
                    let heads = pending.last().is_some_and(|&(text, _, _)| {
                        setext_text_line(text)
                            && !pending_is_lazy
                            && !(pending.len() == 1
                                && text.contains('|')
                                && crate::blocks::is_delimiter_row(body))
                    });
                    if heads {
                        out.insert(&"#".repeat(level as usize));
                        out.insert(" ");
                        for (index, (line, _, line_start)) in pending.drain(..).enumerate() {
                            let trimmed = line.trim();
                            let text_start = line_start + line.len() - line.trim_start().len();
                            out.skip(text_start);
                            if index > 0 {
                                out.insert(" ");
                            }
                            out.copy(text_start, text_start + trimmed.len());
                        }
                        // The old paragraph line breaks and underline disappear;
                        // the underline's terminator remains the heading's end.
                        out.copy(start + body.len(), offset);
                        last = Some("#");
                        continue;
                    }
                }
                if setext_text_line(body) {
                    if pending.is_empty() {
                        pending_is_lazy = last.is_some_and(|l| {
                            crate::blocks::is_quote_line(l) || crate::blocks::is_list_item(l)
                        });
                    }
                    pending.push((body, term, start));
                    last = Some(body);
                } else {
                    flush(&mut pending, &mut out);
                    out.copy(start, offset);
                    last = Some(body);
                }
            }
            HeadingStyle::Setext => {
                if let Some(level @ (1 | 2)) = crate::blocks::heading_level(body) {
                    let text = strip_closing_sequence(body.trim_start_matches('#').trim());
                    if !text.is_empty() {
                        if last.is_some_and(|l| !l.trim().is_empty()) {
                            out.insert(doc_term);
                        }
                        let text_start =
                            start + body.len() - body.trim_start_matches('#').trim_start().len();
                        out.copy(text_start, text_start + text.len());
                        // Copy the original newline BEFORE inserting the underline,
                        // retaining the caret at the end of the heading's text.
                        out.skip(start + body.len());
                        if term.is_empty() {
                            out.insert(doc_term);
                        } else {
                            out.copy(start + body.len(), offset);
                        }
                        out.insert(&setext_underline(&text, level as usize));
                        out.insert(term);
                        last = Some("=");
                        continue;
                    }
                }
                out.copy(start, offset);
                last = Some(body);
            }
        }
    }
    flush(&mut pending, &mut out);
    out.finish()
}

fn flush(pending: &mut Vec<(&str, &str, usize)>, out: &mut HeadingOutput<'_>) {
    for (body, term, start) in pending.drain(..) {
        out.copy(start, start + body.len() + term.len());
    }
}

/// Emit the conversion and an optional linear provenance map in code points.
/// All source ranges are monotonically consumed byte ranges on UTF-8 boundaries.
struct HeadingOutput<'a> {
    source: &'a str,
    text: String,
    segments: Option<Vec<crate::Segment>>,
    byte: usize,
    source_chars: usize,
    output_chars: usize,
}

impl<'a> HeadingOutput<'a> {
    fn new(source: &'a str, mapped: bool) -> Self {
        Self {
            source,
            text: String::with_capacity(source.len() + 16),
            segments: mapped.then(Vec::new),
            byte: 0,
            source_chars: 0,
            output_chars: 0,
        }
    }

    fn segment(&mut self, consumed: usize, emitted: usize, visible: bool) {
        if let Some(segments) = self.segments.as_mut() {
            if consumed > 0 || emitted > 0 {
                segments.push(crate::Segment {
                    source: crate::Range::new(self.source_chars, self.source_chars + consumed),
                    visual: crate::Range::new(self.output_chars, self.output_chars + emitted),
                    visible,
                });
            }
        }
        self.source_chars += consumed;
        self.output_chars += emitted;
    }

    fn skip(&mut self, end: usize) {
        debug_assert!(end >= self.byte);
        self.segment(self.source[self.byte..end].chars().count(), 0, false);
        self.byte = end;
    }

    fn copy(&mut self, start: usize, end: usize) {
        self.skip(start);
        let text = &self.source[start..end];
        let count = text.chars().count();
        self.text.push_str(text);
        self.segment(count, count, true);
        self.byte = end;
    }

    fn insert(&mut self, text: &str) {
        self.text.push_str(text);
        self.segment(0, text.chars().count(), false);
    }

    fn finish(mut self) -> crate::FormatResult {
        self.skip(self.source.len());
        crate::FormatResult {
            new_source: self.text,
            map: crate::OffsetMap {
                segments: self.segments.unwrap_or_default(),
                source_len: self.source_chars as u32,
                visual_len: self.output_chars as u32,
            },
        }
    }
}

/// A `split_inclusive('\n')` line as (body, terminator) — the terminator is
/// `\r\n`, `\n`, or empty on the last line of a document that has none.
fn split_terminator(raw: &str) -> (&str, &str) {
    if let Some(body) = raw.strip_suffix("\r\n") {
        (body, "\r\n")
    } else if let Some(body) = raw.strip_suffix('\n') {
        (body, "\n")
    } else {
        (raw, "")
    }
}

/// A heading block's level and text, whichever way it is spelled: `## Sub`
/// (marker, closing hashes and surrounding whitespace stripped) or `Sub\n---`
/// (the lines above the underline, trimmed and joined by a space — the soft
/// break CommonMark reads them through). `None` when the block is a heading
/// in neither spelling.
pub(crate) fn heading_of(block_source: &str) -> Option<(u32, String)> {
    let lines: Vec<&str> = block_source.split('\n').collect();
    let first = lines.first()?;
    if let Some(level) = crate::blocks::heading_level(first) {
        let rest = first.trim_start_matches('#');
        return Some((level, strip_closing_sequence(rest.trim())));
    }
    let (last, text) = lines.split_last()?;
    let level = setext_underline_level(last)?;
    if !text.last().is_some_and(|l| setext_text_line(l)) {
        return None;
    }
    let content = text.iter().map(|l| l.trim()).collect::<Vec<_>>().join(" ");
    Some((level, content))
}

/// An ATX heading's optional closing sequence — a trailing run of `#`
/// preceded by whitespace, or the whole text — is decoration, not content.
fn strip_closing_sequence(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let closing_start = chars
        .iter()
        .rposition(|c| *c != '#')
        .map_or(0, |index| index + 1);
    if closing_start < chars.len()
        && (closing_start == 0 || chars[closing_start - 1].is_whitespace())
    {
        chars[..closing_start]
            .iter()
            .collect::<String>()
            .trim_end()
            .to_string()
    } else {
        text.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_underline_is_a_pure_run_at_most_three_spaces_in() {
        assert_eq!(setext_underline_level("==="), Some(1));
        assert_eq!(setext_underline_level("="), Some(1));
        assert_eq!(setext_underline_level("   ---   "), Some(2));
        assert_eq!(
            setext_underline_level("    ---"),
            None,
            "four spaces is code"
        );
        assert_eq!(
            setext_underline_level("- - -"),
            None,
            "that is a thematic break"
        );
        assert_eq!(setext_underline_level("==-"), None);
        assert_eq!(setext_underline_level(""), None);
        assert_eq!(setext_underline_level("***"), None);
    }

    #[test]
    fn canonicalise_to_atx_rewrites_setext_and_leaves_atx() {
        assert_eq!(
            canonicalise_headings("Title\n===\n\nSub\n---\n", HeadingStyle::Atx),
            "# Title\n\n## Sub\n"
        );
        assert_eq!(
            canonicalise_headings("# A\n### C\n", HeadingStyle::Atx),
            "# A\n### C\n"
        );
        // A multi-line setext paragraph is ONE heading, joined by its soft breaks.
        assert_eq!(
            canonicalise_headings("two\nlines\n===", HeadingStyle::Atx),
            "# two lines"
        );
        // A rule after a blank line, under a list item, or under a rule stays.
        assert_eq!(
            canonicalise_headings("para\n\n---\n- a\n---\n---\n---\n", HeadingStyle::Atx),
            "para\n\n---\n- a\n---\n---\n---\n"
        );
    }

    #[test]
    fn canonicalise_to_setext_rewrites_h1_and_h2_only() {
        assert_eq!(
            canonicalise_headings("# Title\n\n## Sub\n\n### Three\n", HeadingStyle::Setext),
            "Title\n=====\n\nSub\n---\n\n### Three\n"
        );
        // The underline is as long as the content, never shorter than three.
        assert_eq!(
            canonicalise_headings("## Ab", HeadingStyle::Setext),
            "Ab\n---"
        );
        // A closing hash run is decoration and does not survive into the text.
        assert_eq!(
            canonicalise_headings("# Closed ##\n", HeadingStyle::Setext),
            "Closed\n======\n"
        );
        // An empty ATX heading has no paragraph to underline; it stays.
        assert_eq!(canonicalise_headings("#\n", HeadingStyle::Setext), "#\n");
        // A heading directly under prose gets the blank line that keeps its
        // text from becoming the paragraph's lazy tail.
        assert_eq!(
            canonicalise_headings("para\n# Title\n", HeadingStyle::Setext),
            "para\n\nTitle\n=====\n"
        );
    }

    #[test]
    fn canonicalise_is_idempotent_and_leaves_fences_and_frontmatter_alone() {
        let s = "---\ntitle: A\n---\n\n```\n# not a heading\nnor\n---\n```\n\nTitle\n===\n";
        let once = canonicalise_headings(s, HeadingStyle::Atx);
        assert_eq!(canonicalise_headings(&once, HeadingStyle::Atx), once);
        assert!(once.starts_with("---\ntitle: A\n---\n"), "{once:?}");
        assert!(
            once.contains("```\n# not a heading\nnor\n---\n```"),
            "{once:?}"
        );
        assert!(once.ends_with("# Title\n"), "{once:?}");
        let back = canonicalise_headings(&once, HeadingStyle::Setext);
        assert_eq!(canonicalise_headings(&back, HeadingStyle::Setext), back);
        assert!(back.ends_with("Title\n=====\n"), "{back:?}");
        // CRLF terminators survive, line for line.
        assert_eq!(
            canonicalise_headings("Title\r\n===\r\n", HeadingStyle::Atx),
            "# Title\r\n"
        );
        assert_eq!(
            canonicalise_headings("# Title\r\n", HeadingStyle::Setext),
            "Title\r\n=====\r\n"
        );
    }

    #[test]
    fn heading_of_reads_both_spellings_and_nothing_else() {
        assert_eq!(heading_of("# Title"), Some((1, "Title".into())));
        assert_eq!(heading_of("## Sub ##"), Some((2, "Sub".into())));
        assert_eq!(heading_of("Title\n==="), Some((1, "Title".into())));
        assert_eq!(heading_of("Sub\n---"), Some((2, "Sub".into())));
        assert_eq!(heading_of("two\nlines\n==="), Some((1, "two lines".into())));
        assert_eq!(heading_of("prose"), None);
        assert_eq!(heading_of("---\n---"), None);
        assert_eq!(heading_of("- item\n---"), None);
    }
}
