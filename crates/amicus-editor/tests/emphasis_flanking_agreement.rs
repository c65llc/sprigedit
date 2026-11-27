//! The highlighter's `*` and `~~` emphasis must agree with a real CommonMark
//! parser about WHERE emphasis is — spec "typing markdown in Visual mode", B1.
//!
//! Until that spec the crate applied the CommonMark flanking rules to `_` only.
//! `*` and `~~` were paired on proximity alone, so ordinary prose that
//! multiplies — `5 * 4 = 20 and 3 * 2 = 6` — silently went italic in Visual
//! mode, in read mode, and in export. Promoting "type markdown in WYSIWYG" is
//! what made it unignorable: a multiplication sign in prose is not exotic.
//!
//! The same lesson as the wikilink grammar's: one grammar, pinned against an
//! outside authority, so a second implementation cannot drift into the crate.
//! `pulldown-cmark` is a dev-dependency and is the authority here.
//!
//! The comparison is deliberately made on **where the marks are**, not on the
//! rendered HTML: `rich_projection` conceals a marker rather than wrapping a
//! tag, so the shared observable is "which characters survive into the reading
//! text". A run of emphasis that both agree on therefore produces the same
//! visible string.

use amicus_editor::{rich_projection, RichOpts};
use pulldown_cmark::{html, Options, Parser};

/// The visible text `pulldown-cmark` would render for `src` — tags stripped,
/// which is exactly what concealing every delimiter leaves behind.
fn cmark_visible(src: &str) -> String {
    let mut opts = Options::empty();
    opts.insert(Options::ENABLE_STRIKETHROUGH);
    let mut out = String::new();
    html::push_html(&mut out, Parser::new_ext(src, opts));
    let mut text = String::new();
    let mut in_tag = false;
    for c in out.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => text.push(c),
            _ => {}
        }
    }
    // `push_html` escapes; undo the two that our cases can produce.
    text.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .trim()
        .to_string()
}

fn ours(src: &str) -> String {
    rich_projection(src, &RichOpts::default()).text
}

/// The three defects the spec named, plus the case that proves the closing
/// delimiter needs the rule as much as the opening one does.
#[test]
fn the_named_defects_are_fixed() {
    for src in [
        "5 * 4 = 20 and 3 * 2 = 6",
        "2 * 3 * 4",
        "a ** b ** c",
        "a *b * c* d",
        "a ~~ s ~~ b",
    ] {
        assert_eq!(ours(src), cmark_visible(src), "{src:?}");
    }
}

/// …without regressing the emphasis that was always right. Intra-word `*` IS
/// emphasis (unlike `_`), an unmatched run stays visible, and the nested and
/// ragged forms keep their CommonMark reading.
#[test]
fn the_emphasis_that_worked_still_works() {
    for src in [
        "a *i* b",
        "a **b** c",
        "a ***bi*** c",
        "2*3*4",
        "un**frigging**believable",
        "snake_case_name",
        "a * b",
        "a **b c",
        "a *",
        "*start of line*",
        "**a***",
        "***a**",
        "a *b* *c* d",
        "a ~~s~~ b",
        "a ~~s c",
        "*a* and *b* and *c*",
        "**bold with *nested* inside**",
    ] {
        assert_eq!(ours(src), cmark_visible(src), "{src:?}");
    }
}

/// A delimiter inside a code span is a character, not a delimiter — the mask
/// that guarantees it predates this change and must survive it.
#[test]
fn code_spans_still_mask_their_delimiters() {
    for src in ["a `2 * 3 * 4` b", "a `*not em*` b"] {
        assert_eq!(ours(src), cmark_visible(src), "{src:?}");
    }
}
