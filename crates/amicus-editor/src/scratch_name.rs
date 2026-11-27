//! A scratch document's file name, derived from its first line
//! (2026-09-11; spec "first-line title and scratch naming").
//!
//! [`scratch_file_stem`] answers `Some(stem)` only once the reader has EDITED
//! BEYOND the first row — there is text after the first line — so a document
//! that is nothing but a title keeps its default name (`Untitled`,
//! `Untitled 2`, …), and a title still being typed never renames the file
//! under the reader. A surface asks while the document still carries the
//! default name it was minted with, applies the answer ONCE (the Save As
//! default, the created file, or a single rename of the default-named file),
//! and never again: after that the file name is identity (029 · 1 · Rule 4),
//! and the reader's own rename is the only thing that changes it.
//!
//! # The stem
//!
//! The frontmatter `title` when the document has one — the same key
//! [`crate::display_name`] reads — else the first non-blank content line with
//! its markup taken off: a heading's `#`, a list or quote marker, a task box,
//! and a link's brackets and target (its text stays). Then:
//!
//! - letters, digits and combining marks are kept; every other character —
//!   punctuation, symbols, emoji, the path-hostile set — becomes a break;
//! - words are joined with `_` (spaces are not a filename's friend on the
//!   command line, in a URL, or in a sync log);
//! - the result is cut at a WORD boundary to at most [`MAX_STEM_CHARS`], so
//!   a name never ends mid-word;
//! - a name that would be a Windows device (`CON`, `LPT1`) gets a trailing
//!   `_`, as `sanitize_page_segment` does for a wiki page;
//! - an empty result is `None`: a title of nothing but punctuation keeps the
//!   default name rather than becoming `_`.
//!
//! The extension and collision handling belong to the surface: Android's
//! provider uniquifies, the pickers ask the reader, and a silent one-time
//! rename appends `_2`.

use crate::blocks::line_ranges;

/// The longest stem this derives, in characters. Long enough for a sentence
/// of a title, short enough to read whole in a file list.
pub const MAX_STEM_CHARS: usize = 48;

/// See [`crate::scratch_file_stem`].
pub(crate) fn scratch_file_stem(source: &str) -> Option<String> {
    let (first, rest) = first_content_line(source)?;
    if rest.trim().is_empty() {
        return None; // nothing beyond the first row yet
    }
    let title = crate::frontmatter::title(source).unwrap_or_else(|| strip_line_markup(first));
    let stem = slug(&title);
    if stem.is_empty() {
        None
    } else {
        Some(stem)
    }
}

/// The first non-blank line after any frontmatter, and everything after it.
fn first_content_line(source: &str) -> Option<(&str, &str)> {
    let body = match crate::frontmatter::parse(source) {
        Some(fm) => {
            let chars: Vec<(usize, char)> = source.char_indices().collect();
            let end = fm.block.end as usize;
            let byte = chars.get(end).map(|(b, _)| *b).unwrap_or(source.len());
            &source[byte..]
        }
        None => source,
    };
    let lines = line_ranges(body);
    let chars: Vec<char> = body.chars().collect();
    for (ls, le) in lines {
        let line: String = chars[ls..le].iter().collect();
        if line.trim().is_empty() {
            continue;
        }
        // Byte offsets of the line's ends, for the two slices.
        let start_byte = body.char_indices().nth(ls).map(|(b, _)| b)?;
        let end_byte = body
            .char_indices()
            .nth(le)
            .map(|(b, _)| b)
            .unwrap_or(body.len());
        return Some((&body[start_byte..end_byte], &body[end_byte..]));
    }
    None
}

/// A line's text without its block prefix — `#`s, quote and list markers, a
/// task box — and with each `[text](target)` / `![alt](src)` reduced to its
/// text. Inline emphasis needs no handling: its delimiters are punctuation,
/// and punctuation is a break to [`slug`].
fn strip_line_markup(line: &str) -> String {
    let mut s = line.trim();
    loop {
        let before = s;
        s = s.trim_start_matches('>').trim_start();
        if let Some(rest) = s.strip_prefix('#') {
            let rest = rest.trim_start_matches('#');
            if rest.starts_with(' ') || rest.is_empty() {
                s = rest.trim_start();
            }
        }
        if let Some(rest) = s
            .strip_prefix("- ")
            .or_else(|| s.strip_prefix("* "))
            .or_else(|| s.strip_prefix("+ "))
        {
            s = rest.trim_start();
        } else {
            let digits = s.chars().take_while(char::is_ascii_digit).count();
            if digits > 0 {
                let after = &s[digits..];
                if let Some(rest) = after
                    .strip_prefix(". ")
                    .or_else(|| after.strip_prefix(") "))
                {
                    s = rest.trim_start();
                }
            }
        }
        if let Some(rest) = s
            .strip_prefix("[ ] ")
            .or_else(|| s.strip_prefix("[x] "))
            .or_else(|| s.strip_prefix("[X] "))
        {
            s = rest.trim_start();
        }
        if s == before {
            break;
        }
    }
    unlink(s)
}

/// `[text](target)` → `text`, `![alt](src)` → `alt`; anything else copied.
fn unlink(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < chars.len() {
        let bang = chars[i] == '!' && chars.get(i + 1) == Some(&'[');
        let open = if bang { i + 1 } else { i };
        if chars.get(open) == Some(&'[') {
            if let Some(close) = (open + 1..chars.len()).find(|&k| chars[k] == ']') {
                if chars.get(close + 1) == Some(&'(') {
                    if let Some(end) = (close + 2..chars.len()).find(|&k| chars[k] == ')') {
                        out.extend(&chars[open + 1..close]);
                        i = end + 1;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// Whether `c` is a combining mark: a character that shapes the letter before
/// it (a Latin accent, an Indic vowel sign, a Thai tone mark, a variation
/// selector) and must travel with it. `char::is_alphanumeric` is false for
/// these, and dropping them would misspell every title in those scripts. The
/// ranges are the marks of the scripts the suite ships in, not all of Unicode.
fn is_combining_mark(c: char) -> bool {
    matches!(
        c as u32,
        0x0300..=0x036F
            | 0x0483..=0x0489
            | 0x0591..=0x05BD
            | 0x05BF
            | 0x05C1..=0x05C2
            | 0x05C4..=0x05C5
            | 0x05C7
            | 0x0610..=0x061A
            | 0x064B..=0x065F
            | 0x0670
            | 0x06D6..=0x06DC
            | 0x06DF..=0x06E4
            | 0x06E7..=0x06E8
            | 0x06EA..=0x06ED
            | 0x0900..=0x0903
            | 0x093A..=0x094F
            | 0x0951..=0x0957
            | 0x0962..=0x0963
            | 0x0981..=0x0983
            | 0x09BC..=0x09CD
            | 0x0A01..=0x0A03
            | 0x0A3C..=0x0A4D
            | 0x0A81..=0x0A83
            | 0x0ABC..=0x0ACD
            | 0x0B01..=0x0B03
            | 0x0B3C..=0x0B4D
            | 0x0B82
            | 0x0BBE..=0x0BCD
            | 0x0C00..=0x0C04
            | 0x0C3E..=0x0C4D
            | 0x0C81..=0x0C83
            | 0x0CBC..=0x0CCD
            | 0x0D00..=0x0D03
            | 0x0D3B..=0x0D4D
            | 0x0D81..=0x0D83
            | 0x0DCA..=0x0DDF
            | 0x0E31
            | 0x0E34..=0x0E3A
            | 0x0E47..=0x0E4E
            | 0x0EB1
            | 0x0EB4..=0x0EBC
            | 0x0EC8..=0x0ECD
            | 0x0F18..=0x0F19
            | 0x0F35
            | 0x0F37
            | 0x0F39
            | 0x0F3E..=0x0F3F
            | 0x0F71..=0x0F84
            | 0x0F86..=0x0F87
            | 0x0F8D..=0x0FBC
            | 0x102B..=0x103E
            | 0x1056..=0x1059
            | 0x1DC0..=0x1DFF
            | 0x20D0..=0x20FF
            | 0x302A..=0x302F
            | 0x3099..=0x309A
            | 0xFE00..=0xFE0F
            | 0xFE20..=0xFE2F
            | 0x1F3FB..=0x1F3FF
            | 0xE0100..=0xE01EF
    )
}

/// Words of letters, digits and marks, joined with `_`, cut at a word
/// boundary to [`MAX_STEM_CHARS`], with a Windows device name disarmed.
fn slug(title: &str) -> String {
    let mut words: Vec<String> = Vec::new();
    let mut word = String::new();
    for c in title.chars() {
        if c.is_alphanumeric() || (is_combining_mark(c) && !word.is_empty()) {
            word.push(c);
        } else if !word.is_empty() {
            words.push(std::mem::take(&mut word));
        }
    }
    if !word.is_empty() {
        words.push(word);
    }

    let mut stem = String::new();
    let mut len = 0usize;
    for w in words {
        let wl = w.chars().count();
        if stem.is_empty() {
            if wl > MAX_STEM_CHARS {
                // A single word longer than the whole budget: there is no
                // boundary to cut at, so cut the word.
                stem = w.chars().take(MAX_STEM_CHARS).collect();
                len = MAX_STEM_CHARS;
            } else {
                stem = w;
                len = wl;
            }
            continue;
        }
        if len + 1 + wl > MAX_STEM_CHARS {
            break;
        }
        stem.push('_');
        stem.push_str(&w);
        len += 1 + wl;
    }

    if is_reserved_device_name(&stem) {
        stem.push('_');
    }
    stem
}

/// Reserved Windows device names, case-insensitive: `CON`, `PRN`, `AUX`,
/// `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`. The same rule `sanitize_page_segment`
/// keeps for a wiki page.
fn is_reserved_device_name(stem: &str) -> bool {
    let lower = stem.to_ascii_lowercase();
    if matches!(lower.as_str(), "con" | "prn" | "aux" | "nul") {
        return true;
    }
    if let Some(digit) = lower
        .strip_prefix("com")
        .or_else(|| lower.strip_prefix("lpt"))
    {
        return matches!(digit, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9");
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_with_a_body_becomes_a_stem() {
        assert_eq!(
            scratch_file_stem("# Buy milk, eggs & bread\n\nAnd a note."),
            Some("Buy_milk_eggs_bread".into())
        );
    }

    #[test]
    fn nothing_beyond_the_first_row_keeps_the_default_name() {
        assert_eq!(scratch_file_stem("# Title"), None);
        assert_eq!(scratch_file_stem("# Title\n"), None);
        assert_eq!(scratch_file_stem("# Title\n\n  \n"), None);
        assert_eq!(scratch_file_stem(""), None);
        assert_eq!(scratch_file_stem("\n\n"), None);
    }

    #[test]
    fn the_first_row_need_not_be_a_heading() {
        assert_eq!(
            scratch_file_stem("Plain first line\nbody"),
            Some("Plain_first_line".into())
        );
        assert_eq!(
            scratch_file_stem("\n\nLate start\nbody"),
            Some("Late_start".into())
        );
    }

    #[test]
    fn markup_comes_off_and_link_text_stays() {
        assert_eq!(
            scratch_file_stem("- [ ] Todo *now*\nbody"),
            Some("Todo_now".into())
        );
        assert_eq!(
            scratch_file_stem("> ## Quoted **head**\nbody"),
            Some("Quoted_head".into())
        );
        assert_eq!(
            scratch_file_stem("1. First `step`\nbody"),
            Some("First_step".into())
        );
        assert_eq!(
            scratch_file_stem("# See [the docs](https://x.example/a?b=c) today\nbody"),
            Some("See_the_docs_today".into())
        );
        assert_eq!(
            scratch_file_stem("# ![a cat](cat.png) sits\nbody"),
            Some("a_cat_sits".into())
        );
    }

    #[test]
    fn a_frontmatter_title_wins_over_the_first_line() {
        assert_eq!(
            scratch_file_stem("---\ntitle: From Front Matter\n---\n# Heading\nbody"),
            Some("From_Front_Matter".into())
        );
        // …but a body is still required beyond the first content row.
        assert_eq!(scratch_file_stem("---\ntitle: T\n---\n# Heading\n"), None);
    }

    #[test]
    fn the_cut_falls_on_a_word_boundary() {
        let title = "# The quick brown fox jumps over the lazy dog and keeps on running far\nbody";
        let stem = scratch_file_stem(title).unwrap();
        assert!(stem.chars().count() <= MAX_STEM_CHARS, "{stem}");
        assert_eq!(stem, "The_quick_brown_fox_jumps_over_the_lazy_dog_and");
        // One unbroken word longer than the budget is cut, since nothing else can be.
        let long = format!("# {}\nbody", "x".repeat(60));
        assert_eq!(
            scratch_file_stem(&long).unwrap().chars().count(),
            MAX_STEM_CHARS
        );
    }

    #[test]
    fn scripts_with_marks_keep_their_marks() {
        assert_eq!(
            scratch_file_stem("# 日本語のタイトル\n本文"),
            Some("日本語のタイトル".into())
        );
        assert_eq!(
            scratch_file_stem("# हिन्दी शीर्षक\nbody"),
            Some("हिन्दी_शीर्षक".into())
        );
        assert_eq!(
            scratch_file_stem("# Café résumé\nbody"),
            Some("Café_résumé".into())
        );
        // A decomposed accent (e + U+0301) travels with its letter.
        assert_eq!(
            scratch_file_stem("# Cafe\u{0301}\nbody"),
            Some("Cafe\u{0301}".into())
        );
    }

    #[test]
    fn punctuation_only_titles_keep_the_default_name() {
        assert_eq!(scratch_file_stem("# !!! ???\nbody"), None);
        assert_eq!(scratch_file_stem("# 😀\nbody"), None);
    }

    #[test]
    fn a_windows_device_name_is_disarmed() {
        assert_eq!(scratch_file_stem("# con\nbody"), Some("con_".into()));
        assert_eq!(scratch_file_stem("# LPT1\nbody"), Some("LPT1_".into()));
        assert_eq!(scratch_file_stem("# Console\nbody"), Some("Console".into()));
    }
}
