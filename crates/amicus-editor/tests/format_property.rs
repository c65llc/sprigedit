//! Property tests for `format_source` (#629) — the formatter's two laws,
//! checked against a reference CommonMark+GFM renderer (pulldown-cmark, dev
//! only) over (a) every golden-vector source, (b) a curated adversarial
//! corpus, and (c) a seeded fuzz corpus (the `archive-fuzz.test.ts` pattern:
//! a dependency-free mulberry32-style PRNG, so failures reproduce from the
//! seed):
//!
//!   1. **render-equivalence** — `render(format(x)) == render(x)`
//!   2. **idempotence**        — `format(format(x)) == format(x)`
//!
//! plus the offset-map invariants: segments partition both the original and
//! the formatted text, visible runs copy characters verbatim, and the
//! original→formatted caret mapping is monotonic.

use amicus_editor::{format_source, map_to_visual, FormatOpts, FormatResult};
use pulldown_cmark::{html, Options, Parser};

fn render(s: &str) -> String {
    let mut opts = Options::empty();
    opts.insert(Options::ENABLE_TABLES);
    opts.insert(Options::ENABLE_STRIKETHROUGH);
    opts.insert(Options::ENABLE_TASKLISTS);
    let mut out = String::new();
    html::push_html(&mut out, Parser::new_ext(s, opts));
    out
}

/// Check both laws + the map invariants for one document; returns an error
/// description instead of panicking so the fuzz loop can report the seed.
fn check(doc: &str) -> Result<(), String> {
    let opts = FormatOpts::default();
    let r: FormatResult = format_source(doc, &opts);

    // render-equivalence. When the formatter's output terminates a last line
    // the input left open, the oracle reads the input terminated too: a line
    // ending at the end of a document is optional to CommonMark, but
    // pulldown-cmark takes a task box only when whitespace follows its `]`,
    // so the bare `- [ ]` that ends the INPUT is a bullet to it while
    // `- [ ]\n` is a checkbox — a property of where the text stops, not of
    // the formatter (D-97). Where the formatter leaves the end open (an
    // unterminated fence), the comparison stays byte-strict.
    let terminated;
    let before_source = if !doc.ends_with('\n') && r.new_source.ends_with('\n') {
        terminated = format!("{doc}\n");
        terminated.as_str()
    } else {
        doc
    };
    let before = render(before_source);
    let after = render(&r.new_source);
    if before != after {
        return Err(format!(
            "render changed\n  input:  {doc:?}\n  output: {:?}\n  before: {before:?}\n  after:  {after:?}",
            r.new_source
        ));
    }

    // idempotence
    let again = format_source(&r.new_source, &opts);
    if again.new_source != r.new_source {
        return Err(format!(
            "not idempotent\n  input: {doc:?}\n  once:  {:?}\n  twice: {:?}",
            r.new_source, again.new_source
        ));
    }

    // map invariants
    let src: Vec<char> = doc.chars().collect();
    let dst: Vec<char> = r.new_source.chars().collect();
    if r.map.source_len as usize != src.len() || r.map.visual_len as usize != dst.len() {
        return Err(format!("map lengths wrong for {doc:?}"));
    }
    let (mut s_pos, mut v_pos) = (0u32, 0u32);
    for seg in &r.map.segments {
        if seg.source.start != s_pos || seg.visual.start != v_pos {
            return Err(format!(
                "non-contiguous map at {:?}/{:?} (expected {s_pos}/{v_pos}) for {doc:?}",
                seg.source, seg.visual
            ));
        }
        if seg.source.end < seg.source.start || seg.visual.end < seg.visual.start {
            return Err(format!("inverted segment for {doc:?}"));
        }
        if seg.visible {
            let (a, b) = (seg.source, seg.visual);
            if b.end - b.start != a.end - a.start {
                return Err(format!("visible segment width mismatch for {doc:?}"));
            }
            let copied = src[a.start as usize..a.end as usize]
                .iter()
                .eq(dst[b.start as usize..b.end as usize].iter());
            if !copied {
                return Err(format!("visible segment not verbatim for {doc:?}"));
            }
        }
        s_pos = seg.source.end;
        v_pos = seg.visual.end;
    }
    if s_pos as usize != src.len() || v_pos as usize != dst.len() {
        return Err(format!(
            "map does not cover the document ({s_pos}/{}, {v_pos}/{}) for {doc:?}",
            src.len(),
            dst.len()
        ));
    }

    // Caret-mapping monotonicity: walking every original offset through the
    // map must never move the formatted caret backwards, and must stay inside
    // the formatted text — the exact property the UI's caret-remap relies on.
    let mut prev = 0u32;
    for off in 0..=r.map.source_len {
        let mapped = map_to_visual(&r.map, off);
        if mapped < prev {
            return Err(format!(
                "caret mapping not monotonic at {off} ({mapped} < {prev}) for {doc:?}"
            ));
        }
        if mapped > r.map.visual_len {
            return Err(format!(
                "caret mapped past the formatted end at {off} for {doc:?}"
            ));
        }
        prev = mapped;
    }
    Ok(())
}

fn check_all<'a>(docs: impl IntoIterator<Item = (String, &'a str)>) {
    let mut failures = Vec::new();
    for (label, doc) in docs {
        if let Err(e) = check(doc) {
            failures.push(format!("[{label}] {e}"));
        }
    }
    assert!(
        failures.is_empty(),
        "{} formatter property failures:\n{}",
        failures.len(),
        failures.join("\n---\n")
    );
}

// ── corpus 1: every golden-vector source ────────────────────────────────────

#[test]
fn golden_vector_sources_hold_the_properties() {
    let raw = include_str!("vectors.json");
    let cases: Vec<serde_json::Value> = serde_json::from_str(raw).expect("vectors.json parses");
    check_all(cases.iter().enumerate().filter_map(|(i, c)| {
        let src = c.get("source")?.as_str()?;
        let name = c.get("name").and_then(|n| n.as_str()).unwrap_or("?");
        Some((format!("vector {i}: {name}"), src))
    }));
}

// ── corpus 2: curated adversarial inputs ────────────────────────────────────

#[test]
fn curated_adversarial_corpus_holds_the_properties() {
    let corpus: &[&str] = &[
        "",
        "\n",
        "\n\n\n",
        "   \n\t\n  ",
        "a",
        "a\n",
        "# h",
        "#",
        "######  deep  ##  \n",
        "#######  not a heading",
        "  ## indented ##",
        "#tag not heading",
        "setext\n===\nmore\n---",
        "foo\n-",
        "- \n- a",
        "-",
        "* * *\n- - -\n___\n***",
        "para  \nbreak",
        "para  \n\nno break",
        "para\\\nhard",
        "para\\  \nhard",
        "one \ntwo\t\nthree  \r\nfour",
        "foo  \n2. lazy ordered",
        "foo  \n1. interrupts",
        "foo  \n- interrupts",
        "foo  \n# h",
        "foo  \n> q",
        "foo  \n```\nx\n```",
        "foo  \n| a |\n| - |",
        "* a\n* b\n* c",
        "+ a\n+ b",
        "- a\n* b",
        "* a\n+ b\n- c",
        "1. a\n2. b",
        "1) a\n2) b",
        "* a\n  * b\n* c",
        "* a\n  + b\n  + c",
        "- [ ] task\n* [x] done",
        "* a\n\n* b",
        "- a\n\n\n- b",
        "- a\n      code?\n- b",
        "- a\n  lazy\ncontinuation",
        "- a\n  ```\n  * not a bullet\n  ```\n- b",
        "* item\n# h",
        "# h\n* item",
        "```\ncode  \n\n  spaced\n```",
        "```rust\nfn main() {}\n```",
        "~~~\ntildes\n~~~",
        "~~~~\n~~~\n~~~~",
        "```\nunterminated  ",
        "```\nunterminated\n\n",
        "```\n```rust\nstill code\n```",
        "```\ncode\n      ```\nstill code\n```",
        "   ```\n   indented fence\n   ```",
        "    not a fence ```\n    code",
        "text\n```\ncode\n```\ntext",
        "`inline  code`",
        "a `code  \n more` b",
        "``a`b``",
        "_em_ __strong__ ___both___",
        "**bold _em_**",
        "*a*_b_",
        "_a_*b*",
        "snake_case and _real em_",
        "_a [link](url) b_",
        "[t](http://x/_y_) _z_",
        "[ref]: http://example.com/_path_\ntext",
        "[a _b](c) d_",
        "|a|b|\n|-|-|\n|1|2|",
        "| a | b |\n| --- | --- |\n| 1 | 2 |",
        "|left|center|right|\n|:-|:-:|-:|\n|1|2|3|",
        "a|b\n-|-\n1|2",
        "| a |\n| - |\n| with \\| pipe |",
        "| `a|b` |\n| - |",
        "| a | b |\n| - | - |\n| 1 |",
        "| a |\n| - |\n| 1 | extra |",
        "| 日本語 | b |\n| - | - |\n| x | ✓ |",
        "para\n| a |\n| - |",
        "| a |\n|-|\nrow\nafter",
        "| a |\n| - |\n- list breaks it",
        "| a | b |\n| - |",
        "  | a |\n  | - |\n  | 1 |",
        "> quote  \n> more",
        "> quote\n\n\n> other",
        "> q\nlazy",
        "> ```\n> code\n> ```",
        "    code\n\n    more",
        "    code\n      \n    more",
        "    code\n\n\n\n    more",
        "para\n    lazy not code",
        "\tcode tab",
        "# h\npara",
        "para\n# h",
        "# a\n## b",
        "x\n\n\n\ny",
        "\n\nleading blanks",
        "trailing blanks\n\n\n",
        "日本語  \nテキスト",
        "emoji 😀_x_😀",
        "a\r\nb\r\n",
        "crlf  \r\nbreak",
        "<div>_x_</div>",
        "<http://auto/_link_>",
        "text with www.site.com/_p_ url",
        "mail_addr_@host.com",
        "\\_not em\\_",
        "\\# not heading",
        "- a | b\n| - | - |",
        "[label]: /url  \ncont",
        "[label]: /url",
        "term\n: def",
    ];
    check_all(
        corpus
            .iter()
            .enumerate()
            .map(|(i, &d)| (format!("curated {i}"), d)),
    );
}

// ── corpus 3: seeded fuzz ───────────────────────────────────────────────────

/// mulberry32 (the same PRNG the TS archive fuzzer uses) — deterministic, so
/// a failure reproduces from its seed. (Development soak: 20 seeds x 40k
/// documents passed all three properties; CI replays one seed.)
struct Rng(u32);

impl Rng {
    fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        t ^ (t >> 14)
    }

    fn pick<'a>(&mut self, xs: &[&'a str]) -> &'a str {
        xs[(self.next() as usize) % xs.len()]
    }
}

const FRAGMENTS: &[&str] = &[
    "# heading",
    "## spaced   heading  ##",
    "   ### indented",
    "#nospace",
    "plain paragraph text",
    "two  trailing spaces  ",
    "one trailing space ",
    "tab trailing\t",
    "backslash break\\",
    "_em_ and __strong__",
    "***mixed*** ___deep___",
    "*a*_b_ glue",
    "snake_case_ident",
    "`code _x_ span`",
    "``double `tick`` _y_",
    "unmatched ` tick _z_",
    "[link](http://x/_a_) text",
    "[ref][lab_el]",
    "[def]: http://ex.com/_p_",
    "<http://auto/_l_>",
    "www.url.com/_q_ token",
    "- bullet",
    "* star",
    "+ plus",
    "- [ ] task",
    "1. ordered",
    "2. two",
    "1) paren",
    "  - nested",
    "    deep indent",
    "      deeper",
    "- ",
    "-",
    "* * *",
    "---",
    "===",
    "> quote",
    "> quote  ",
    "```",
    "```rust",
    "~~~",
    "    indented code",
    "\tcode tab",
    "| a | b |",
    "|-|-|",
    "| - | - |",
    "| 1 | 2 |",
    "|x|",
    "a | b",
    "cell \\| pipe",
    "",
    "",
    "   ",
    "\t",
    "日本語テキスト",
    "emoji 😀 _e_",
    "~~strike~~ _s_",
    "trailing\r",
    "crlf  \r",
];

#[test]
fn seeded_fuzz_corpus_holds_the_properties() {
    let mut rng = Rng(0x0629);
    let mut failures = Vec::new();
    for iter in 0..10_000 {
        let n = (rng.next() as usize) % 14;
        let mut doc = String::new();
        for k in 0..n {
            if k > 0 {
                doc.push('\n');
                if rng.next().is_multiple_of(4) {
                    doc.push('\n');
                }
            }
            doc.push_str(rng.pick(FRAGMENTS));
        }
        if let Err(e) = check(&doc) {
            failures.push(format!("[fuzz iter {iter}] {e}"));
            if failures.len() >= 12 {
                break;
            }
        }
    }
    assert!(
        failures.is_empty(),
        "{} fuzz failures (seed 0x0629):\n{}",
        failures.len(),
        failures.join("\n---\n")
    );
}
