//! The canonical markdown source formatter (#629): `format_source` rewrites a
//! document into the house style while provably preserving its rendered
//! output, and returns an original→formatted [`OffsetMap`] so a surface can
//! keep the caret stable (`map_to_visual(result.map, caret)`).
//!
//! ## Canonical style
//! - `-` bullets (uniform `*`/`+` lists rewritten)
//! - ATX headings at column 0, a single space after the hashes, no closing
//!   hash run
//! - exactly one blank line between blocks (runs collapsed; a blank inserted
//!   at heading and fence boundaries)
//! - GFM table pipes padded and aligned (char-count widths)
//! - `*` for emphasis, `**` for strong (`_`/`__` converted, see `emphasis.rs`)
//! - trailing whitespace stripped per line (real hard breaks become `\`)
//! - a single trailing newline (none for an empty/whitespace-only document)
//!
//! ## The safety rule
//! Like the rest of the crate the formatter is line-based, not a full
//! CommonMark parser — so every normalization is applied only where the
//! line-based reading is provably the CommonMark reading, and **anything
//! ambiguous is preserved byte-for-byte**. Preserving can never change the
//! render; only a rewrite can, and every rewrite class here is pinned by the
//! golden vectors and property-tested against a reference renderer
//! (`tests/format_property.rs`: `render(format(x)) == render(x)` and
//! `format(format(x)) == format(x)` over the corpus).
//!
//! Deliberately preserved (not normalized — see the README for the list):
//! setext headings, ordered-marker style (`1)` stays), list indentation and
//! nesting, mixed-marker bullet runs (rewriting would merge adjacent lists),
//! blockquote interiors, fenced/indented code (bytes verbatim), list regions
//! containing fences, anything ≥4 columns of indent (indented-code
//! ambiguity), and tables that would have to interrupt a paragraph.

use crate::{blocks, emphasis, FormatOpts, FormatResult, OffsetMap, Range, Segment};

// ─── Line model ──────────────────────────────────────────────────────────────

/// One source line: half-open char range (newline excluded) plus its text.
struct Line {
    start: usize,
    end: usize,
    text: String,
}

fn lines_of(chars: &[char], source: &str) -> Vec<Line> {
    blocks::line_ranges(source)
        .into_iter()
        .map(|(start, end)| Line {
            start,
            end,
            text: chars[start..end].iter().collect(),
        })
        .collect()
}

// ─── Line shapes (classification helpers) ────────────────────────────────────

fn is_blank(t: &str) -> bool {
    t.trim().is_empty()
}

/// Leading-whitespace width in columns (a tab advances to the next multiple
/// of `tab_width`) and in characters.
fn leading_cols(t: &str, tab_width: u32) -> (usize, usize) {
    let tw = tab_width.max(1) as usize;
    let mut cols = 0;
    let mut n = 0;
    for c in t.chars() {
        match c {
            ' ' => cols += 1,
            '\t' => cols = (cols / tw + 1) * tw,
            _ => break,
        }
        n += 1;
    }
    (cols, n)
}

/// Strip up to 3 leading spaces; `None` when more indentation (or a leading
/// tab) follows — that line is column-ambiguous and never a strict match.
fn strip_le3_spaces(t: &str) -> Option<&str> {
    let mut s = t;
    for _ in 0..3 {
        match s.strip_prefix(' ') {
            Some(rest) => s = rest,
            None => break,
        }
    }
    if s.starts_with(' ') || s.starts_with('\t') {
        None
    } else {
        Some(s)
    }
}

/// A strict CommonMark fence-open line at top level: ≤3 spaces of indent, a
/// run of ≥3 backticks or tildes, and (for backticks) no backtick in the info
/// string. Returns the fence character and run length.
fn strict_fence_open(t: &str) -> Option<(char, usize)> {
    let stripped = strip_le3_spaces(t)?;
    let ch = stripped.chars().next()?;
    if ch != '`' && ch != '~' {
        return None;
    }
    let run = stripped.chars().take_while(|&c| c == ch).count();
    if run < 3 {
        return None;
    }
    let info: String = stripped.chars().skip(run).collect();
    if ch == '`' && info.contains('`') {
        return None;
    }
    Some((ch, run))
}

/// A CommonMark fence-close for an open fence of `ch` × `min_len`: ≤3 spaces
/// of indent, a run of the same character at least as long, only whitespace
/// after. (An indented or info-carrying line stays *inside* the fence.)
fn is_fence_close(t: &str, ch: char, min_len: usize) -> bool {
    let Some(stripped) = strip_le3_spaces(t) else {
        return false;
    };
    let run = stripped.chars().take_while(|&c| c == ch).count();
    run >= min_len && stripped.chars().skip(run).all(char::is_whitespace)
}

/// Any line that *looks* like a fence delimiter (the loose `blocks.rs` rule).
/// Inside a list region this taints the whole region as preserve-only.
fn fence_ish(t: &str) -> bool {
    blocks::is_fence(t)
}

/// A strict ATX heading: ≤3 spaces of indent, then the `blocks.rs` rule
/// (1–6 hashes followed by a space or end of line). Returns (indent chars,
/// level).
fn atx_heading(t: &str) -> Option<(usize, usize)> {
    let stripped = strip_le3_spaces(t)?;
    let n = t.chars().count() - stripped.chars().count();
    blocks::heading_level(stripped.trim_end()).map(|lvl| (n, lvl as usize))
}

/// A thematic break: ≤3 indent, ≥3 of the same `*`/`_`/`-` mark, nothing but
/// the mark and spaces/tabs.
pub(crate) fn thematic_break(t: &str) -> bool {
    let Some(stripped) = strip_le3_spaces(t) else {
        return false;
    };
    let body: Vec<char> = stripped.trim_end().chars().collect();
    let Some(&ch) = body.first() else {
        return false;
    };
    if !matches!(ch, '*' | '_' | '-') {
        return false;
    }
    let marks = body.iter().filter(|&&c| c == ch).count();
    marks >= 3 && body.iter().all(|&c| c == ch || c == ' ' || c == '\t')
}

/// A thematic break or a setext-underline-shaped line (a pure `=`/`-` run).
/// Both are preserved verbatim apart from a trailing-whitespace strip, so one
/// top-level class covers them.
pub(crate) fn rule_or_setext(t: &str) -> bool {
    if thematic_break(t) {
        return true;
    }
    let Some(stripped) = strip_le3_spaces(t) else {
        return false;
    };
    let body: Vec<char> = stripped.trim_end().chars().collect();
    match body.first() {
        Some(&ch @ ('-' | '=')) => body.iter().all(|&c| c == ch),
        _ => false,
    }
}

/// A blockquote line: ≤3 spaces of indent then `>`.
fn quote_line(t: &str) -> bool {
    strip_le3_spaces(t).is_some_and(|s| s.starts_with('>'))
}

/// How an HTML block that starts on this line ends. CommonMark's seven start
/// conditions all begin with `<` at ≤3 indent; the closers differ.
enum HtmlEnd {
    /// Raw until a line containing this marker (inclusive) — types 1–5.
    Marker(&'static str),
    /// Raw until a blank line — type 6 (a known block-level tag name).
    Blank,
    /// A tag-complete line with an unknown name (type-7-shaped): raw until a
    /// blank line under one reading, an ordinary paragraph under the other —
    /// the classifier keeps it verbatim until BOTH readings have terminated.
    Ambiguous,
}

/// The CommonMark type-6 block-level tag names.
const BLOCK_TAGS: &[&str] = &[
    "address",
    "article",
    "aside",
    "base",
    "basefont",
    "blockquote",
    "body",
    "caption",
    "center",
    "col",
    "colgroup",
    "dd",
    "details",
    "dialog",
    "dir",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "frame",
    "frameset",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "head",
    "header",
    "hr",
    "html",
    "iframe",
    "legend",
    "li",
    "link",
    "main",
    "menu",
    "menuitem",
    "nav",
    "noframes",
    "ol",
    "optgroup",
    "option",
    "p",
    "param",
    "search",
    "section",
    "summary",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "title",
    "tr",
    "track",
    "ul",
];

/// Detect an HTML-block start at ≤3 indent. HTML-block content is raw, so the
/// classifier preserves the whole region verbatim. A `<` followed by anything
/// that is not a valid tag/declaration opener (`<http://…>`, `<3`) is NOT an
/// HTML block — it is ordinary paragraph text.
fn html_block_start(t: &str) -> Option<HtmlEnd> {
    let s = strip_le3_spaces(t)?;
    if !s.starts_with('<') {
        return None;
    }
    let lower = s.to_lowercase();
    // types 1–5: raw until an end marker (possibly many lines later)
    for (open, close) in [
        ("<pre", "</pre>"),
        ("<script", "</script>"),
        ("<style", "</style>"),
        ("<textarea", "</textarea>"),
        ("<!--", "-->"),
        ("<?", "?>"),
        ("<![cdata[", "]]>"),
    ] {
        if lower.starts_with(open) {
            return Some(HtmlEnd::Marker(close));
        }
    }
    if lower.starts_with("<!")
        && lower
            .chars()
            .nth(2)
            .is_some_and(|c| c.is_ascii_alphabetic())
    {
        return Some(HtmlEnd::Marker(">"));
    }
    // `<name` / `</name` with a valid boundary after the name
    let body = lower.strip_prefix('<').unwrap_or(&lower);
    let body = body.strip_prefix('/').unwrap_or(body);
    if !body.starts_with(|c: char| c.is_ascii_alphabetic()) {
        return None;
    }
    let name: String = body
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    let boundary = body.chars().nth(name.chars().count());
    if !matches!(
        boundary,
        None | Some(' ') | Some('\t') | Some('>') | Some('/')
    ) {
        return None;
    }
    if BLOCK_TAGS.contains(&name.as_str()) {
        return Some(HtmlEnd::Blank);
    }
    // unknown tag name: only a (type 7) block when the line is tag-complete
    if lower.trim_end().ends_with('>') {
        return Some(HtmlEnd::Ambiguous);
    }
    None
}

/// A link-reference-definition-shaped line: `[label]: …` at ≤3 indent.
fn link_def_ish(t: &str) -> bool {
    strip_le3_spaces(t).is_some_and(|s| s.starts_with('[') && s.contains("]:"))
}

/// The marker of a bullet or ordered list item, at any indent.
///
/// `pub(crate)` since 036 · finding 18: `rich_projection`'s soft-wrap seam
/// reads it directly, because "is this line an item" is a different question
/// from "does this line interrupt a paragraph" (`interrupts_lazy_paragraph`),
/// and the seam between two items needs the first answer.
pub(crate) struct Marker {
    /// Characters of leading whitespace before the marker.
    indent_chars: usize,
    /// Columns of leading whitespace (tab-expanded).
    indent_cols: usize,
    /// The indent uses spaces only (a tab makes the pool key ambiguous).
    indent_spaces_only: bool,
    /// Bullet character (`-`/`*`/`+`); `None` for an ordered item.
    bullet: Option<char>,
    /// An ordered marker whose number is exactly 1 (`1.` / `1)`).
    ordered_one: bool,
    /// Char index where the item's content starts (after marker + separator).
    content_at: usize,
    /// The content after the marker is empty/whitespace.
    pub(crate) content_empty: bool,
}

pub(crate) fn list_marker(t: &str, tab_width: u32) -> Option<Marker> {
    let (indent_cols, indent_chars) = leading_cols(t, tab_width);
    let rest: Vec<char> = t.chars().skip(indent_chars).collect();
    let indent_spaces_only = t.chars().take(indent_chars).all(|c| c == ' ');
    let first = *rest.first()?;
    if matches!(first, '-' | '*' | '+') {
        // marker + separator + content, or a bare marker (empty item)
        let bare = rest[1..].iter().all(|c| c.is_whitespace());
        if !bare && !matches!(rest.get(1), Some(' ') | Some('\t')) {
            return None;
        }
        let content_at = indent_chars + 2;
        let content_empty = bare || rest[2..].iter().all(|c| c.is_whitespace());
        return Some(Marker {
            indent_chars,
            indent_cols,
            indent_spaces_only,
            bullet: Some(first),
            ordered_one: false,
            content_at,
            content_empty,
        });
    }
    let digits = rest.iter().take_while(|c| c.is_ascii_digit()).count();
    if digits == 0 || digits > 9 {
        return None;
    }
    if !matches!(rest.get(digits), Some('.') | Some(')')) {
        return None;
    }
    let bare = rest[digits + 1..].iter().all(|c| c.is_whitespace());
    if !bare && !matches!(rest.get(digits + 1), Some(' ') | Some('\t')) {
        return None;
    }
    let number: String = rest[..digits].iter().collect();
    let content_at = indent_chars + digits + 2;
    let content_empty = bare || rest[digits + 2..].iter().all(|c| c.is_whitespace());
    Some(Marker {
        indent_chars,
        indent_cols,
        indent_spaces_only,
        bullet: None,
        ordered_one: number.trim_start_matches('0') == "1",
        content_at,
        content_empty,
    })
}

/// Whether the line contains an unescaped `|` (the GFM cell delimiter).
fn has_unescaped_pipe(t: &str) -> bool {
    let mut escaped = false;
    for c in t.chars() {
        match c {
            _ if escaped => escaped = false,
            '\\' => escaped = true,
            '|' => return true,
            _ => {}
        }
    }
    false
}

/// Split a table row into its (untrimmed) cells on unescaped pipes, dropping
/// the leading/trailing delimiters GFM allows.
fn split_cells(t: &str) -> Vec<String> {
    let trimmed = t.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    let mut cells = Vec::new();
    let mut cur = String::new();
    let mut escaped = false;
    let mut i = 0;
    // skip a single unescaped leading pipe
    if chars.first() == Some(&'|') {
        i = 1;
    }
    let mut ended_with_pipe = false;
    while i < chars.len() {
        let c = chars[i];
        if escaped {
            cur.push(c);
            escaped = false;
        } else if c == '\\' {
            cur.push(c);
            escaped = true;
        } else if c == '|' {
            cells.push(std::mem::take(&mut cur));
            ended_with_pipe = i == chars.len() - 1;
        } else {
            cur.push(c);
        }
        i += 1;
    }
    if !ended_with_pipe {
        cells.push(cur);
    }
    cells
}

/// Column alignment parsed from a delimiter-row cell.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Align {
    None,
    Left,
    Center,
    Right,
}

/// Parse a strict GFM delimiter row (`| --- | :-: |`): every cell must be
/// `:?-+:?`, and the row must carry at least one pipe (pipe-less delimiter
/// rows double as setext underlines — renderer-divergent, so not tables).
fn delim_row(t: &str) -> Option<Vec<Align>> {
    if strip_le3_spaces(t).is_none() || !t.contains('-') || !has_unescaped_pipe(t) {
        return None;
    }
    let cells = split_cells(t);
    if cells.is_empty() {
        return None;
    }
    let mut aligns = Vec::with_capacity(cells.len());
    for cell in &cells {
        let c = cell.trim();
        let left = c.starts_with(':');
        let right = c.ends_with(':') && c.len() > 1;
        let dashes = c.trim_start_matches(':').trim_end_matches(':');
        if dashes.is_empty() || !dashes.chars().all(|ch| ch == '-') {
            return None;
        }
        aligns.push(match (left, right) {
            (true, true) => Align::Center,
            (true, false) => Align::Left,
            (false, true) => Align::Right,
            (false, false) => Align::None,
        });
    }
    Some(aligns)
}

// ─── Classification ──────────────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Cls {
    Blank,
    FenceOpen,
    FenceContent,
    FenceClose,
    /// ≥4 columns of leading whitespace at top level — potential indented
    /// code, preserved verbatim.
    Opaque,
    Heading,
    /// Thematic break or setext-underline-shaped — strip-only.
    Rule,
    Quote,
    LinkDef,
    TableHeader,
    TableDelim,
    TableRow,
    /// A list-item line in an untainted list region.
    Item,
    /// A continuation line in a list region (strip-only, or verbatim at ≥4
    /// columns of indent).
    ItemCont,
    /// Any line of a fence-tainted list region — preserved verbatim.
    RegionVerbatim,
    /// An HTML-block line — raw content, preserved verbatim.
    Html,
    Text,
}

/// Everything stage 1 needs per line, produced by one classification pass.
struct Classified {
    cls: Vec<Cls>,
    /// For `Item` lines: rewrite the bullet char at this char index to `-`.
    bullet_rewrite: Vec<Option<usize>>,
    /// For `Item` lines: the item's content stays on this single line, so
    /// inline emphasis normalization is safe.
    single_line_item: Vec<bool>,
    /// Verbatim-blank guard: the line is opaque-ish (Opaque, or a ≥4-column
    /// region continuation) — blank runs between two such lines are content.
    opaque_ish: Vec<bool>,
    /// The line's END sits inside an inline code span that continues on the
    /// next line (computed per item paragraph) — its trailing bytes are code
    /// content and must stay verbatim.
    nl_in_code: Vec<bool>,
    /// The paragraph state just BEFORE each line (see [`ParaState`]).
    state_before: Vec<ParaState>,
}

/// Whether (and how) a paragraph is open going INTO a line — drives the
/// setext-vs-empty-item and can-this-marker-interrupt decisions, and the
/// trailing-whitespace context of paragraph units.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum ParaState {
    /// No open paragraph: markers start blocks, `-` is an empty item.
    Closed,
    /// An open top-level paragraph: `-` is its setext underline; markers
    /// that cannot interrupt are paragraph text.
    OpenTop,
    /// An open paragraph whose structure is renderer-divergent: quote-lazy
    /// text, or text in a table's row shadow. Markers get the
    /// (preserve-leaning) list-region treatment.
    OpenLazy,
}

fn classify(lines: &[Line], tab_width: u32) -> Classified {
    let n = lines.len();
    let mut cls = vec![Cls::Text; n];
    let mut bullet_rewrite = vec![None; n];
    let mut single_line_item = vec![false; n];
    let mut opaque_ish = vec![false; n];
    let mut nl_in_code = vec![false; n];
    let mut state_before = vec![ParaState::Closed; n];

    // The paragraph state going into the current line (see [`ParaState`]);
    // every branch below settles the state its lines leave behind.
    let mut pstate = ParaState::Closed;

    let mut i = 0;
    while i < n {
        let t = &lines[i].text;
        state_before[i] = pstate;

        if is_blank(t) {
            cls[i] = Cls::Blank;
            pstate = ParaState::Closed;
            i += 1;
            continue;
        }

        // Strict fenced code: delimiters normalized (trailing strip only),
        // content byte-for-byte verbatim, through the close or EOF.
        if let Some((ch, len)) = strict_fence_open(t) {
            cls[i] = Cls::FenceOpen;
            i += 1;
            while i < n && !is_fence_close(&lines[i].text, ch, len) {
                cls[i] = Cls::FenceContent;
                i += 1;
            }
            if i < n {
                cls[i] = Cls::FenceClose;
                i += 1;
            }
            pstate = ParaState::Closed;
            continue;
        }

        if let Some((_, _)) = atx_heading(t) {
            cls[i] = Cls::Heading;
            pstate = ParaState::Closed;
            i += 1;
            continue;
        }

        // A lone `-` is a setext underline after an open top-level
        // paragraph, but an empty list item anywhere else — only the former
        // is Rule-class (quote-lazy paragraphs diverge across renderers, so
        // their markers get the preserve-leaning list treatment instead).
        let prev_top_text = pstate == ParaState::OpenTop;
        let bare_dash = t.trim() == "-";
        if rule_or_setext(t) && (!bare_dash || prev_top_text) {
            cls[i] = Cls::Rule;
            // a thematic break is a block; a setext shape underlines an open
            // top paragraph (closing it), lazily continues a quote-lazy one,
            // and is itself paragraph TEXT when nothing is open
            pstate = if thematic_break(t) {
                ParaState::Closed
            } else {
                match pstate {
                    ParaState::Closed => ParaState::OpenTop,
                    ParaState::OpenTop => ParaState::Closed,
                    ParaState::OpenLazy => ParaState::OpenLazy,
                }
            };
            i += 1;
            continue;
        }

        // HTML block: raw region — types 1–5 run to their end marker
        // (inclusive), type 6 to the next blank line. Inserting or rewriting
        // anything inside would change the raw output. An Ambiguous start
        // (type-7-shaped, unknown tag) is raw under one renderer reading and
        // a paragraph under the other, so the region stays verbatim until
        // BOTH readings have terminated (incl. a fence the paragraph reading
        // could have opened — otherwise fence state would diverge).
        if let Some(end) = html_block_start(t) {
            cls[i] = Cls::Html;
            opaque_ish[i] = true;
            match end {
                HtmlEnd::Marker(m) => {
                    if !lines[i].text.to_lowercase().contains(m) {
                        i += 1;
                        while i < n {
                            cls[i] = Cls::Html;
                            opaque_ish[i] = true;
                            if lines[i].text.to_lowercase().contains(m) {
                                break;
                            }
                            i += 1;
                        }
                    }
                }
                HtmlEnd::Blank => {
                    while i + 1 < n && !is_blank(&lines[i + 1].text) {
                        i += 1;
                        cls[i] = Cls::Html;
                        opaque_ish[i] = true;
                    }
                }
                HtmlEnd::Ambiguous => {
                    let mut fence_sim: Option<(char, usize)> = None;
                    while i + 1 < n {
                        let lt = &lines[i + 1].text;
                        match fence_sim {
                            None => {
                                if is_blank(lt) {
                                    break;
                                }
                                fence_sim = strict_fence_open(lt);
                            }
                            Some((ch, len)) => {
                                if is_fence_close(lt, ch, len) {
                                    fence_sim = None;
                                }
                            }
                        }
                        i += 1;
                        cls[i] = Cls::Html;
                        opaque_ish[i] = true;
                    }
                }
            }
            pstate = ParaState::Closed;
            i += 1;
            continue;
        }

        if quote_line(t) {
            cls[i] = Cls::Quote;
            pstate = ParaState::OpenLazy;
            i += 1;
            continue;
        }

        // List region: a list item at ≤3 columns starts one; it absorbs
        // items (any indent), indented continuations, lazy col-0 text, and
        // blank runs followed by more region content. Directly after a
        // paragraph line, an EMPTY item or an ordered item not numbered 1
        // cannot interrupt it (they are paragraph text), so no region starts.
        if let Some(m) = list_marker(t, tab_width) {
            let cannot_interrupt = m.content_empty || (m.bullet.is_none() && !m.ordered_one);
            if m.indent_cols <= 3 && !(cannot_interrupt && prev_top_text) {
                let start = i;
                let mut j = i + 1;
                // whether an item paragraph is open for lazy continuation
                // (an empty item, a blank line, or an in-item block —
                // heading/fence/rule/quote/code — closes it)
                let mut para_open = !m.content_empty;
                // the most recent item's content column: indentation ≥4
                // columns past it is indented code (when no paragraph is
                // open to continue)
                let mut content_col = m.indent_cols + (m.content_at - m.indent_chars);
                loop {
                    if j >= n {
                        break;
                    }
                    let lt = &lines[j].text;
                    if is_blank(lt) {
                        // absorb the blank run only if the region continues
                        let mut k = j;
                        while k < n && is_blank(&lines[k].text) {
                            k += 1;
                        }
                        let continues = k < n && {
                            let nt = &lines[k].text;
                            let (cols, _) = leading_cols(nt, tab_width);
                            list_marker(nt, tab_width).is_some() || cols >= 1
                        };
                        if continues {
                            j = k;
                            para_open = false;
                            continue;
                        }
                        break;
                    }
                    // a thematic break splits the list — region ends there
                    // (a setext-SHAPED run like `===` cannot start a block
                    // here, so it lazily continues the item instead)
                    if thematic_break(lt) {
                        break;
                    }
                    let (cols, _) = leading_cols(lt, tab_width);
                    if let Some(mk) = list_marker(lt, tab_width) {
                        para_open = !mk.content_empty;
                        content_col = mk.indent_cols + (mk.content_at - mk.indent_chars);
                        j += 1;
                        continue;
                    }
                    if cols >= 1 {
                        // does this indented line leave an item paragraph
                        // open for lazy continuation? In-item blocks
                        // (heading/fence/rule/quote at a valid relative
                        // indent, or indented code) close it; paragraph
                        // text opens/continues it.
                        let trimmed = lt.trim_start();
                        let blockish = blocks::heading_level(trimmed).is_some()
                            || thematic_break(trimmed)
                            || trimmed.starts_with('>')
                            || fence_ish(lt);
                        para_open = if para_open {
                            // an open paragraph absorbs anything except a
                            // validly-indented interrupting block
                            !(blockish && cols < content_col + 4)
                        } else {
                            // at a block start: code (≥ content+4) and
                            // block shapes close it, text opens one
                            !blockish && cols < content_col + 4
                        };
                        j += 1;
                        continue;
                    }
                    // lazy continuation: col-0 plain text that is not a
                    // block starter — only an OPEN item paragraph can be
                    // lazily continued (after an empty item or a blank, a
                    // col-0 line is a new top-level block)
                    if para_open
                        && strict_fence_open(lt).is_none()
                        && atx_heading(lt).is_none()
                        && !quote_line(lt)
                        && html_block_start(lt).is_none()
                    {
                        j += 1;
                        continue;
                    }
                    break;
                }

                let tainted = (start..j).any(|k| fence_ish(&lines[k].text));
                // Bullet markers must be uniform across the WHOLE region to
                // be rewritten: a marker change splits a list (even across
                // indents), so rewriting any mixed-marker region could merge
                // lists. Uniform non-`-` regions rewrite their ≤3-column,
                // space-indented items; deeper markers stay (≥4 columns is
                // indented-code-ambiguous inside items).
                let mut bullets: Vec<(usize, char)> = Vec::new(); // any indent
                let mut rewritable: Vec<(usize, usize)> = Vec::new(); // (line, idx)
                for k in start..j {
                    if is_blank(&lines[k].text) {
                        cls[k] = if tainted {
                            Cls::RegionVerbatim
                        } else {
                            Cls::Blank
                        };
                        continue;
                    }
                    if tainted {
                        cls[k] = Cls::RegionVerbatim;
                        continue;
                    }
                    match list_marker(&lines[k].text, tab_width) {
                        Some(mk) => {
                            cls[k] = Cls::Item;
                            if let Some(b) = mk.bullet {
                                bullets.push((k, b));
                                if mk.indent_cols <= 3 && mk.indent_spaces_only {
                                    rewritable.push((k, mk.indent_chars));
                                }
                            }
                        }
                        None => {
                            cls[k] = Cls::ItemCont;
                            let (cols, _) = leading_cols(&lines[k].text, tab_width);
                            // ≥4 columns could be code inside the item; a
                            // `<`-opener could be raw HTML inside the item
                            opaque_ish[k] =
                                cols >= 4 || lines[k].text.trim_start().starts_with('<');
                        }
                    }
                }
                if !tainted {
                    // A bare `-` line directly above the region (even across
                    // blanks) may be an EMPTY `-` list item under one reading
                    // — rewriting this region's bullets to `-` could merge
                    // with it, so skip the rewrite in that shadow.
                    let dash_above = (0..start)
                        .rev()
                        .map(|k| lines[k].text.trim())
                        .find(|t| !t.is_empty())
                        .is_some_and(|t| t == "-");
                    let uniform_non_dash = !dash_above
                        && bullets
                            .first()
                            .map(|&(_, first)| {
                                first != '-' && bullets.iter().all(|&(_, c)| c == first)
                            })
                            .unwrap_or(false);
                    if uniform_non_dash {
                        for (k, idx) in rewritable {
                            bullet_rewrite[k] = Some(idx);
                        }
                    }
                    for k in start..j {
                        if cls[k] == Cls::Item {
                            single_line_item[k] = k + 1 >= j || cls[k + 1] != Cls::ItemCont;
                        }
                    }
                    // An inline code span can cross from an item line into
                    // its continuation lines; a line end inside one is code
                    // content, so trailing rewrites there must not happen.
                    let mut g = start;
                    while g < j {
                        if cls[g] != Cls::Item {
                            g += 1;
                            continue;
                        }
                        let mut h = g + 1;
                        while h < j && cls[h] == Cls::ItemCont {
                            h += 1;
                        }
                        if h > g + 1 {
                            let joined = lines[g..h]
                                .iter()
                                .map(|l| l.text.as_str())
                                .collect::<Vec<_>>()
                                .join("\n");
                            let jc: Vec<char> = joined.chars().collect();
                            let mask = emphasis::inline_mask(&jc);
                            let mut off = 0usize;
                            for k in g..h - 1 {
                                let nl = off + lines[k].text.chars().count();
                                if mask[nl] {
                                    nl_in_code[k] = true;
                                }
                                off = nl + 1;
                            }
                        }
                        g = h;
                    }
                }
                pstate = ParaState::Closed;
                i = j;
                continue;
            }
        }

        // GFM table: header + strict delimiter row with matching cell count,
        // at a block boundary (conservative: tables interrupting a paragraph
        // are renderer-divergent, so those are preserved). A Rule line only
        // counts as a boundary when it really is a block (a thematic break,
        // or a setext underline that underlined a paragraph) — a stray `===`
        // at a block start is paragraph TEXT, which a table cannot interrupt.
        let prev_ok = i == 0
            || matches!(cls[i - 1], Cls::Blank | Cls::Heading | Cls::FenceClose)
            || (cls[i - 1] == Cls::Rule
                && (thematic_break(&lines[i - 1].text) || (i >= 2 && cls[i - 2] == Cls::Text)));
        let (cols, _) = leading_cols(t, tab_width);
        if prev_ok && cols <= 3 && has_unescaped_pipe(t) && i + 1 < n {
            if let Some(aligns) = delim_row(&lines[i + 1].text) {
                if split_cells(t).len() == aligns.len() {
                    cls[i] = Cls::TableHeader;
                    cls[i + 1] = Cls::TableDelim;
                    let mut j = i + 2;
                    while j < n {
                        let rt = &lines[j].text;
                        let (rcols, _) = leading_cols(rt, tab_width);
                        if is_blank(rt)
                            || !has_unescaped_pipe(rt)
                            || rcols >= 4
                            || strict_fence_open(rt).is_some()
                            || atx_heading(rt).is_some()
                            || rule_or_setext(rt)
                            || quote_line(rt)
                            || list_marker(rt, tab_width).is_some()
                        {
                            break;
                        }
                        cls[j] = Cls::TableRow;
                        j += 1;
                    }
                    // pipe-less lines after a table are renderer-divergent
                    // (rows vs paragraph) — the shadow is an open-lazy state
                    pstate = ParaState::OpenLazy;
                    i = j;
                    continue;
                }
            }
        }

        if link_def_ish(t) {
            cls[i] = Cls::LinkDef;
            i += 1;
            // Renderer quirk: a whitespace-only line with ≥4 columns of
            // indent directly after a definition can render as a phantom
            // paragraph — keep such a line verbatim rather than blank it.
            if i < n && is_blank(&lines[i].text) && !lines[i].text.is_empty() {
                let (bcols, _) = leading_cols(&lines[i].text, tab_width);
                if bcols >= 4 {
                    cls[i] = Cls::Opaque;
                    opaque_ish[i] = true;
                    i += 1;
                }
            }
            continue;
        }

        if cols >= 4 {
            cls[i] = Cls::Opaque;
            opaque_ish[i] = true;
            i += 1;
            continue;
        }

        cls[i] = Cls::Text;
        let table_shadow = i + 1 < n
            && has_unescaped_pipe(t)
            && delim_row(&lines[i + 1].text).is_some_and(|a| a.len() == split_cells(t).len());
        if table_shadow {
            pstate = ParaState::OpenLazy;
        } else if pstate != ParaState::OpenLazy {
            pstate = ParaState::OpenTop;
        }
        i += 1;
    }

    Classified {
        cls,
        bullet_rewrite,
        single_line_item,
        opaque_ish,
        nl_in_code,
        state_before,
    }
}

// ─── Trailing-whitespace policy ──────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum WsAction {
    /// Trailing whitespace is inert — strip it.
    Strip,
    /// A real hard break — strip the spaces, end the line with `\`.
    Backslash,
    /// Ambiguous — keep the line's trailing bytes verbatim.
    Preserve,
}

/// The trailing run of spaces/tabs/CRs at the end of `t`, as (clean, run).
fn split_trailing_ws(t: &str) -> (String, String) {
    let clean = t.trim_end_matches([' ', '\t', '\r']);
    (clean.to_owned(), t[clean.len()..].to_owned())
}

/// Whether the trailing run is a CommonMark hard break (≥2 spaces, with an
/// optional final CR).
fn is_hard_break_run(run: &str) -> bool {
    let spaces = run.strip_suffix('\r').unwrap_or(run);
    spaces.len() >= 2 && spaces.chars().all(|c| c == ' ')
}

/// Whether `nt` interrupts a lazily-continuable paragraph (quote / list-item
/// content). Setext-shaped runs, ordered items not numbered 1, empty items,
/// and table-looking lines do NOT (or renderers diverge — callers treat
/// "false" as doubt and preserve).
///
/// Shared with `rich_projection`'s soft-wrap seam (#2674): "does the next line
/// continue this paragraph" is the same question this asks, and the projection
/// must not invent a second answer to it.
pub(crate) fn interrupts_lazy_paragraph(nt: &str, tab_width: u32) -> bool {
    if thematic_break(nt)
        || atx_heading(nt).is_some()
        || strict_fence_open(nt).is_some()
        || quote_line(nt)
    {
        return true;
    }
    if matches!(
        html_block_start(nt),
        Some(HtmlEnd::Marker(_)) | Some(HtmlEnd::Blank)
    ) {
        return true;
    }
    list_marker(nt, tab_width)
        .is_some_and(|m| !m.content_empty && (m.bullet.is_some() || m.ordered_one))
}

/// The paragraph context a line's trailing whitespace is judged in.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum ParaCtx {
    /// An ordinary top-level paragraph.
    Top,
    /// List-item content — renderers diverge on more interrupters.
    Lazy,
    /// Text lazily continuing a blockquote: like [`ParaCtx::Lazy`], and a
    /// following `>` line CONTINUES the same quote paragraph.
    QuoteLazy,
    /// Directly after a GFM table without a blank line: the line itself may
    /// be a table row, so every hard-break candidate is doubt.
    Doubt,
}

/// Decide what to do with a paragraph-ish line's trailing whitespace, by the
/// SHAPE of the following line (does it continue the paragraph, interrupt it,
/// or leave us in renderer-divergent doubt?).
fn trailing_action(lines: &[Line], i: usize, tab_width: u32, ctx: ParaCtx) -> WsAction {
    let (clean, run) = split_trailing_ws(&lines[i].text);
    if run.is_empty() {
        return WsAction::Strip; // no-op
    }
    let next = lines.get(i + 1).map(|l| l.text.as_str());
    let next_nonblank = next.filter(|t| !is_blank(t));
    let Some(nt) = next_nonblank else {
        return WsAction::Strip; // breaks at a paragraph end are inert
    };
    if !is_hard_break_run(&run) {
        // a single space / tab-mixed run is never a hard break
        return WsAction::Strip;
    }
    if ctx == ParaCtx::Doubt {
        // Possibly a table row. A following heading/fence/thematic break
        // ends the table AND the paragraph under every reading (the break is
        // inert either way) — otherwise leave the bytes alone.
        return if atx_heading(nt).is_some() || strict_fence_open(nt).is_some() || thematic_break(nt)
        {
            WsAction::Strip
        } else {
            WsAction::Preserve
        };
    }
    // A backslash just before the break would merge with it when stripped.
    if clean.ends_with('\\') {
        return WsAction::Preserve;
    }
    // Possible table header right after a paragraph: renderers diverge on
    // whether it interrupts, so the break's reality is unknowable here.
    if has_unescaped_pipe(nt)
        && lines.get(i + 2).map(|l| delim_row(&l.text).is_some()) == Some(true)
    {
        return WsAction::Preserve;
    }
    if let Some(m) = list_marker(nt, tab_width) {
        // bullet / `1.` items with content interrupt a paragraph (break is
        // inert); empty items cannot interrupt (doubt). Other ordered
        // numbers are lazy continuation at top level (break is real) but
        // renderers diverge in lazy contexts — doubt there.
        if m.content_empty {
            return WsAction::Preserve;
        }
        if m.bullet.is_some() || m.ordered_one {
            return WsAction::Strip;
        }
        return if ctx == ParaCtx::Top {
            WsAction::Backslash
        } else {
            WsAction::Preserve
        };
    }
    if rule_or_setext(nt) {
        // top level: a setext underline / thematic break — inert. In a lazy
        // context a setext SHAPE is lazy continuation (real break).
        return if ctx == ParaCtx::Top || thematic_break(nt) {
            WsAction::Strip
        } else {
            WsAction::Backslash
        };
    }
    if quote_line(nt) {
        // a `>` line continues a quote-lazy paragraph (real break) but
        // interrupts everything else (inert).
        return if ctx == ParaCtx::QuoteLazy {
            WsAction::Preserve
        } else {
            WsAction::Strip
        };
    }
    if strict_fence_open(nt).is_some() || atx_heading(nt).is_some() {
        return WsAction::Strip; // these interrupt — the break is inert
    }
    // Plain text (including indented and link-def-shaped lines, which cannot
    // interrupt a paragraph): the break is real. In a quote-lazy paragraph
    // the line end may sit inside a code span crossing the quote's `>` lines
    // (invisible to the unit), so the bytes are preserved instead.
    if ctx == ParaCtx::QuoteLazy {
        WsAction::Preserve
    } else {
        WsAction::Backslash
    }
}

fn apply_ws(text: &str, action: WsAction) -> String {
    match action {
        WsAction::Preserve => text.to_owned(),
        WsAction::Strip => split_trailing_ws(text).0,
        WsAction::Backslash => {
            let (clean, _) = split_trailing_ws(text);
            format!("{clean}\\")
        }
    }
}

// ─── Table rebuild ───────────────────────────────────────────────────────────

fn pad(cell: &str, width: usize) -> String {
    let len = cell.chars().count();
    let mut out = String::with_capacity(width);
    out.push_str(cell);
    for _ in len..width {
        out.push(' ');
    }
    out
}

fn rebuild_table(lines: &[Line], start: usize, end: usize) -> Vec<String> {
    let aligns = delim_row(&lines[start + 1].text).expect("classified delimiter row");
    let cols = aligns.len();
    let mut rows: Vec<Vec<String>> = Vec::new();
    for (k, line) in lines[start..end].iter().enumerate() {
        if k == 1 {
            continue; // delimiter row is regenerated
        }
        rows.push(
            split_cells(&line.text)
                .into_iter()
                .map(|c| c.trim().to_owned())
                .collect(),
        );
    }
    let mut widths = vec![3usize; cols];
    for row in &rows {
        for (c, cell) in row.iter().enumerate() {
            if c < cols {
                widths[c] = widths[c].max(cell.chars().count());
            }
        }
    }
    let render_row = |cells: &[String]| -> String {
        let mut out = String::from("|");
        for c in 0..cols.max(cells.len()) {
            let cell = cells.get(c).map(String::as_str).unwrap_or("");
            let w = widths
                .get(c)
                .copied()
                .unwrap_or_else(|| cell.chars().count().max(3));
            out.push(' ');
            out.push_str(&pad(cell, w));
            out.push_str(" |");
        }
        out
    };
    let mut out = Vec::with_capacity(end - start);
    out.push(render_row(&rows[0]));
    let mut delim = String::from("|");
    for (c, a) in aligns.iter().enumerate() {
        let w = widths[c];
        let cell = match a {
            Align::None => "-".repeat(w),
            Align::Left => format!(":{}", "-".repeat(w - 1)),
            Align::Right => format!("{}:", "-".repeat(w - 1)),
            Align::Center => format!(":{}:", "-".repeat(w - 2)),
        };
        delim.push(' ');
        delim.push_str(&cell);
        delim.push_str(" |");
    }
    out.push(delim);
    for row in &rows[1..] {
        out.push(render_row(row));
    }
    out
}

// ─── Heading rebuild ─────────────────────────────────────────────────────────

fn rebuild_heading(t: &str) -> String {
    let (_, n) = leading_cols(t, 4);
    let body: Vec<char> = t.chars().skip(n).collect();
    let hashes = body.iter().take_while(|&&c| c == '#').count();
    let content: String = body[hashes..].iter().collect();
    let mut content = content.trim().to_owned();
    // optional closing hash run (preceded by space/tab, or the whole content)
    let chars: Vec<char> = content.chars().collect();
    let mut k = chars.len();
    while k > 0 && chars[k - 1] == '#' {
        k -= 1;
    }
    if k < chars.len() && (k == 0 || matches!(chars[k - 1], ' ' | '\t')) {
        content = chars[..k].iter().collect::<String>().trim_end().to_owned();
    }
    let content = emphasis::normalize_emphasis(&content);
    if content.is_empty() {
        "#".repeat(hashes)
    } else {
        format!("{} {}", "#".repeat(hashes), content)
    }
}

// ─── Map building ────────────────────────────────────────────────────────────

/// Accumulates original→formatted segments, mirroring `offset_map::Builder`.
struct MapBuilder {
    segments: Vec<Segment>,
    vis: usize,
}

impl MapBuilder {
    fn visible(&mut self, lo: usize, hi: usize) {
        if hi > lo {
            self.segments.push(Segment {
                source: Range::new(lo, hi),
                visual: Range::new(self.vis, self.vis + (hi - lo)),
                visible: true,
            });
            self.vis += hi - lo;
        }
    }

    /// Original chars `[lo, hi)` become `new_len` formatted chars — either
    /// side may be empty (pure deletion / insertion).
    fn replace(&mut self, lo: usize, hi: usize, new_len: usize) {
        if hi > lo || new_len > 0 {
            self.segments.push(Segment {
                source: Range::new(lo, hi),
                visual: Range::new(self.vis, self.vis + new_len),
                visible: false,
            });
            self.vis += new_len;
        }
    }

    /// Diff one kept line. Same-length rewrites (e.g. `_`→`*` emphasis
    /// conversion) map position-for-position so the caret never moves;
    /// otherwise common prefix + suffix stay visible and the middle is one
    /// replacement run.
    fn diff_line(&mut self, chars: &[char], lo: usize, hi: usize, new: &str) {
        let a = &chars[lo..hi];
        let b: Vec<char> = new.chars().collect();
        if a.len() == b.len() {
            let mut k = 0;
            while k < a.len() {
                let same = a[k] == b[k];
                let run = k;
                let mut k2 = k;
                while k2 < a.len() && (a[k2] == b[k2]) == same {
                    k2 += 1;
                }
                if same {
                    self.visible(lo + run, lo + k2);
                } else {
                    self.replace(lo + run, lo + k2, k2 - run);
                }
                k = k2;
            }
            return;
        }
        let mut p = 0;
        while p < a.len() && p < b.len() && a[p] == b[p] {
            p += 1;
        }
        let mut q = 0;
        while q < a.len() - p && q < b.len() - p && a[a.len() - 1 - q] == b[b.len() - 1 - q] {
            q += 1;
        }
        self.visible(lo, lo + p);
        self.replace(lo + p, hi - q, b.len() - p - q);
        self.visible(hi - q, hi);
    }
}

// ─── The formatter ───────────────────────────────────────────────────────────

/// One output line: its text and the original line it came from (`None` for
/// an inserted blank line).
struct Emit {
    orig: Option<usize>,
    text: String,
}

/// Format `source` into the canonical style (see the module docs) and build
/// the original→formatted offset map.
pub fn format_source(source: &str, opts: &FormatOpts) -> FormatResult {
    let tab_width = opts.tab_width;
    let chars: Vec<char> = source.chars().collect();
    let mut lines = lines_of(&chars, source);

    // The empty line after a final newline is an artifact of line splitting,
    // not content — drop it (the single-trailing-newline rule re-adds `\n`).
    if lines.len() > 1 && lines.last().is_some_and(|l| l.text.is_empty()) {
        lines.pop();
    }

    let info = classify(&lines, tab_width);

    // ── stage 1: per-line rewrites ──
    let mut stage1: Vec<Option<String>> = vec![None; lines.len()]; // None = verbatim
    let mut i = 0;
    while i < lines.len() {
        match info.cls[i] {
            Cls::Blank | Cls::Opaque | Cls::FenceContent | Cls::RegionVerbatim | Cls::Html => {
                i += 1;
            }
            Cls::FenceOpen | Cls::FenceClose | Cls::Rule => {
                stage1[i] = Some(split_trailing_ws(&lines[i].text).0);
                i += 1;
            }
            Cls::Heading => {
                stage1[i] = Some(rebuild_heading(&lines[i].text));
                i += 1;
            }
            Cls::Quote => {
                // Quote interiors are preserved; only inert trailing
                // whitespace is stripped. A hard-break run is kept verbatim
                // when the quote paragraph continues (next line is another
                // quote line, or any line that does not clearly interrupt a
                // lazily-continuable paragraph).
                let (clean, run) = split_trailing_ws(&lines[i].text);
                let continues = lines.get(i + 1).is_some_and(|l| {
                    !is_blank(&l.text)
                        && (quote_line(&l.text) || !interrupts_lazy_paragraph(&l.text, tab_width))
                });
                stage1[i] = if is_hard_break_run(&run) && continues {
                    None // a possible hard break inside the quote — verbatim
                } else {
                    Some(clean)
                };
                i += 1;
            }
            Cls::LinkDef => {
                let (_, run) = split_trailing_ws(&lines[i].text);
                let next_nonblank = lines.get(i + 1).is_some_and(|l| !is_blank(&l.text));
                stage1[i] = if !run.is_empty() && next_nonblank {
                    None // could be a paragraph hard break or part of the def
                } else {
                    Some(split_trailing_ws(&lines[i].text).0)
                };
                i += 1;
            }
            Cls::TableHeader => {
                let mut end = i + 2;
                while end < lines.len() && info.cls[end] == Cls::TableRow {
                    end += 1;
                }
                for (k, text) in rebuild_table(&lines, i, end).into_iter().enumerate() {
                    stage1[i + k] = Some(text);
                }
                i = end;
            }
            Cls::TableDelim | Cls::TableRow => unreachable!("consumed by TableHeader"),
            Cls::Item => {
                let mut text = lines[i].text.clone();
                if let Some(idx) = info.bullet_rewrite[i] {
                    let mut cs: Vec<char> = text.chars().collect();
                    cs[idx] = '-';
                    text = cs.into_iter().collect();
                }
                if info.single_line_item[i] {
                    if let Some(m) = list_marker(&text, tab_width) {
                        if !m.content_empty {
                            let cs: Vec<char> = text.chars().collect();
                            let head: String = cs[..m.content_at].iter().collect();
                            let tail: String = cs[m.content_at..].iter().collect();
                            text = format!("{head}{}", emphasis::normalize_emphasis(&tail));
                        }
                    }
                }
                let m = list_marker(&text, tab_width);
                if m.is_some_and(|m| m.content_empty) || info.nl_in_code[i] {
                    // `- ` ↔ `-` flips between item and setext/rule readings;
                    // a line end inside a code span is code content
                    stage1[i] = Some(text);
                } else {
                    stage1[i] = Some(apply_ws(
                        &text,
                        trailing_action(&lines, i, tab_width, ParaCtx::Lazy),
                    ));
                }
                i += 1;
            }
            Cls::ItemCont => {
                if info.opaque_ish[i] || info.nl_in_code[i] {
                    i += 1; // could be code (≥4 columns, or inside a span)
                } else {
                    stage1[i] = Some(apply_ws(
                        &lines[i].text,
                        trailing_action(&lines, i, tab_width, ParaCtx::Lazy),
                    ));
                    i += 1;
                }
            }
            Cls::Text => {
                // Paragraph unit: a maximal run of Text lines PLUS any
                // interleaved continuation-shaped lines (≥4-column lazy
                // continuations, link-def shapes). The whole unit is joined
                // so an inline code span crossing those lines masks
                // correctly; the non-Text members are pre-masked and stay
                // verbatim.
                let start = i;
                let mut end = i + 1;
                while end < lines.len()
                    && matches!(info.cls[end], Cls::Text | Cls::Opaque | Cls::LinkDef)
                {
                    end += 1;
                }
                // The unit's chain may begin with continuation-shaped lines
                // already handled by their own arms (Opaque, LinkDef): they
                // join the mask (a code span can open there) but are never
                // written back, and the lazy/doubt context comes from what
                // precedes the whole chain.
                let mut chain_start = start;
                while chain_start > 0
                    && matches!(info.cls[chain_start - 1], Cls::Opaque | Cls::LinkDef)
                {
                    chain_start -= 1;
                }
                // A table earlier in the same non-blank group (formatted, or
                // a potential header+delimiter pair) can extend its rows over
                // every following line of the group under some renderers —
                // structure-divergent, so the whole unit is doubt.
                let mut group_doubt = false;
                let mut b = chain_start;
                while b > 0
                    && !matches!(
                        info.cls[b - 1],
                        // these end a table under EVERY reading (blank line /
                        // block-level structural element), so a table above
                        // them cannot reach this unit
                        Cls::Blank
                            | Cls::Heading
                            | Cls::FenceOpen
                            | Cls::FenceClose
                            | Cls::FenceContent
                            | Cls::Html
                            | Cls::Quote
                            | Cls::Item
                            | Cls::ItemCont
                            | Cls::RegionVerbatim
                    )
                    && !(info.cls[b - 1] == Cls::Rule && thematic_break(&lines[b - 1].text))
                {
                    b -= 1;
                    if matches!(
                        info.cls[b],
                        Cls::TableHeader | Cls::TableDelim | Cls::TableRow
                    ) || (b + 1 < lines.len()
                        && has_unescaped_pipe(&lines[b].text)
                        && delim_row(&lines[b + 1].text)
                            .is_some_and(|a| a.len() == split_cells(&lines[b].text).len()))
                    {
                        group_doubt = true;
                        break;
                    }
                }
                let ctx = if group_doubt {
                    ParaCtx::Doubt
                } else if info.state_before[chain_start] == ParaState::OpenLazy {
                    ParaCtx::QuoteLazy
                } else {
                    ParaCtx::Top
                };
                // A potential GFM table inside the unit (some renderers let
                // tables interrupt paragraphs): everything from its header
                // on is structure-divergent — premasked (no emphasis
                // rewrites; a pipe may split an apparent pair across cells)
                // and whitespace-doubt.
                let doubt_from = if ctx == ParaCtx::Doubt {
                    chain_start
                } else {
                    (chain_start..end.saturating_sub(1))
                        .find(|&p| {
                            has_unescaped_pipe(&lines[p].text)
                                && delim_row(&lines[p + 1].text)
                                    .is_some_and(|a| a.len() == split_cells(&lines[p].text).len())
                        })
                        .unwrap_or(usize::MAX)
                };
                let joined = lines[chain_start..end]
                    .iter()
                    .map(|l| l.text.as_str())
                    .collect::<Vec<_>>()
                    .join("\n");
                // Quote-lazy units skip emphasis rewrites entirely: an
                // inline code span can cross through the quote's `>` lines
                // (one paragraph), which the unit cannot see.
                let premask_all = ctx == ParaCtx::QuoteLazy;
                let mut premask = vec![false; joined.chars().count()];
                let mut off = 0usize;
                for (li, line) in lines.iter().enumerate().take(end).skip(chain_start) {
                    let len = line.text.chars().count();
                    if premask_all || info.cls[li] != Cls::Text || li >= doubt_from {
                        for m in &mut premask[off..off + len] {
                            *m = true;
                        }
                    }
                    off += len + 1;
                }
                let converted = emphasis::normalize_emphasis_masked(&joined, Some(&premask));
                let unit_chars: Vec<char> = converted.chars().collect();
                let mask = emphasis::combined_mask(&unit_chars, Some(&premask));
                let mut offset = 0usize;
                for (k, part) in converted.split('\n').enumerate() {
                    let li = chain_start + k;
                    if li < start {
                        // prefix lines were handled by their own arms
                        offset += part.chars().count() + 1;
                        continue;
                    }
                    let nl_pos = offset + part.chars().count();
                    // a line end inside an inline code span is code content
                    let in_code = nl_pos < mask.len() && mask[nl_pos];
                    stage1[li] = match info.cls[li] {
                        Cls::Text if in_code => {
                            if part == lines[li].text {
                                None
                            } else {
                                Some(part.to_owned())
                            }
                        }
                        Cls::Text => {
                            let line_ctx = if li >= doubt_from {
                                ParaCtx::Doubt
                            } else {
                                ctx
                            };
                            Some(apply_ws(
                                part,
                                trailing_action(&lines, li, tab_width, line_ctx),
                            ))
                        }
                        // ≥4-column continuation lines stay verbatim
                        Cls::Opaque => None,
                        // link-def-shaped: same rule as the standalone arm
                        _ => {
                            let (clean, run) = split_trailing_ws(&lines[li].text);
                            let next_nonblank =
                                lines.get(li + 1).is_some_and(|l| !is_blank(&l.text));
                            if !run.is_empty() && next_nonblank {
                                None
                            } else {
                                Some(clean)
                            }
                        }
                    };
                    offset = nl_pos + 1;
                }
                i = end;
            }
        }
    }

    // ── stage 2: blank-line structure ──
    let mut emits: Vec<Emit> = Vec::new();
    let mut k = 0;
    while k < lines.len() {
        if info.cls[k] != Cls::Blank {
            let text = stage1[k].clone().unwrap_or_else(|| lines[k].text.clone());
            emits.push(Emit {
                orig: Some(k),
                text,
            });
            k += 1;
            continue;
        }
        let run_start = k;
        while k < lines.len() && info.cls[k] == Cls::Blank {
            k += 1;
        }
        let prev_opaque = run_start > 0 && info.opaque_ish[run_start - 1];
        let next_opaque = k < lines.len() && info.opaque_ish[k];
        let at_start = emits.is_empty();
        let at_end = k >= lines.len();
        if prev_opaque && next_opaque {
            // interior blank lines of an indented code block are content
            for (b, line) in lines.iter().enumerate().take(k).skip(run_start) {
                emits.push(Emit {
                    orig: Some(b),
                    text: line.text.clone(),
                });
            }
        } else if !at_start && !at_end {
            emits.push(Emit {
                orig: Some(run_start),
                text: String::new(),
            });
        }
        // leading / trailing blank runs are dropped entirely
    }

    // blank insertion at heading and fence boundaries
    let mut with_blanks: Vec<Emit> = Vec::with_capacity(emits.len());
    for e in emits {
        let needs_blank = |prev: &Emit, cur: &Emit| -> bool {
            if prev.text.is_empty() || cur.text.is_empty() {
                return false;
            }
            let pc = prev.orig.map(|o| info.cls[o]);
            let cc = cur.orig.map(|o| info.cls[o]);
            matches!(pc, Some(Cls::Heading) | Some(Cls::FenceClose))
                || matches!(cc, Some(Cls::Heading) | Some(Cls::FenceOpen))
        };
        if let Some(prev) = with_blanks.last() {
            if needs_blank(prev, &e) {
                with_blanks.push(Emit {
                    orig: None,
                    text: String::new(),
                });
            }
        }
        with_blanks.push(e);
    }
    let emits = with_blanks;

    // ── stage 3: output + offset map ──
    // Single trailing newline — EXCEPT when the document ends inside raw
    // content (fenced/indented code, an HTML block) whose last line has no
    // newline of its own: appending one there would change the content
    // itself. (If the original line WAS followed by a newline — e.g. dropped
    // trailing blanks — re-adding it is faithful.)
    let append_final_nl = emits.last().is_some_and(|e| {
        e.orig.is_none_or(|li| {
            lines[li].end < chars.len()
                || (!matches!(info.cls[li], Cls::FenceContent | Cls::Html) && !info.opaque_ish[li])
        })
    });
    let mut out = String::new();
    for (idx, e) in emits.iter().enumerate() {
        out.push_str(&e.text);
        if idx + 1 < emits.len() || append_final_nl {
            out.push('\n');
        }
    }

    let mut mb = MapBuilder {
        segments: Vec::new(),
        vis: 0,
    };
    let mut next_orig = 0usize;
    let span_of = |li: usize| -> (usize, usize) {
        let l = &lines[li];
        let has_nl = l.end < chars.len(); // a '\n' follows every non-final line
        (l.start, l.end + usize::from(has_nl))
    };
    for (idx, e) in emits.iter().enumerate() {
        let emit_nl = idx + 1 < emits.len() || append_final_nl;
        match e.orig {
            Some(li) => {
                // original lines skipped before this one were deleted
                if next_orig < li {
                    let (lo, _) = span_of(next_orig);
                    let (_, hi) = span_of(li - 1);
                    mb.replace(lo, hi, 0);
                }
                mb.diff_line(&chars, lines[li].start, lines[li].end, &e.text);
                let has_nl = lines[li].end < chars.len();
                match (has_nl, emit_nl) {
                    (true, true) => mb.visible(lines[li].end, lines[li].end + 1),
                    (false, true) => mb.replace(lines[li].end, lines[li].end, 1),
                    (false, false) => {}
                    // a kept original newline is only ever dropped together
                    // with its (trailing, already-deleted) line — never here
                    (true, false) => mb.replace(lines[li].end, lines[li].end + 1, 0),
                }
                next_orig = li + 1;
            }
            None => {
                let pos = if next_orig < lines.len() {
                    lines[next_orig].start
                } else {
                    chars.len()
                };
                mb.replace(pos, pos, e.text.chars().count() + 1);
            }
        }
    }
    if next_orig < lines.len() {
        // trailing original lines that were dropped (incl. their newlines)
        let (lo, _) = span_of(next_orig);
        mb.replace(lo, chars.len(), 0);
    }

    FormatResult {
        new_source: out,
        map: OffsetMap {
            segments: mb.segments,
            source_len: chars.len() as u32,
            visual_len: mb.vis as u32,
        },
    }
}

#[cfg(test)]
mod tests {
    use crate::{format_source, map_to_visual, FormatOpts, FormatResult, HeadingStyle};

    fn fmt(s: &str) -> FormatResult {
        format_source(s, &FormatOpts::default())
    }

    fn text(s: &str) -> String {
        fmt(s).new_source
    }

    // ── canonical style ──

    #[test]
    fn uniform_star_and_plus_bullets_become_dashes() {
        assert_eq!(text("* a\n* b"), "- a\n- b\n");
        assert_eq!(text("+ a\n+ b"), "- a\n- b\n");
        assert_eq!(text("- a\n- b"), "- a\n- b\n");
    }

    #[test]
    fn mixed_marker_lists_are_preserved() {
        // rewriting would merge two adjacent lists into one
        assert_eq!(text("- a\n* b"), "- a\n* b\n");
        assert_eq!(text("* a\n\n+ b"), "* a\n\n+ b\n");
    }

    #[test]
    fn nested_uniform_bullets_rewrite_shallow_levels_only() {
        // ≥4-column markers stay (indented-code ambiguity inside items)
        assert_eq!(text("* a\n  * b\n* c"), "- a\n  - b\n- c\n");
        assert_eq!(text("* a\n    * deep"), "- a\n    * deep\n");
    }

    #[test]
    fn ordered_marker_style_is_preserved() {
        assert_eq!(text("1) a\n2) b"), "1) a\n2) b\n");
        assert_eq!(text("1. a\n2. b"), "1. a\n2. b\n");
    }

    #[test]
    fn heading_hash_spacing_indent_and_closing_run_normalize() {
        assert_eq!(text("##   Spaced"), "## Spaced\n");
        assert_eq!(text("  ## indented"), "## indented\n");
        assert_eq!(text("# title ##"), "# title\n");
        assert_eq!(text("#"), "#\n");
        // a `#tag` (no space) is not a heading
        assert_eq!(text("#tag stays"), "#tag stays\n");
    }

    #[test]
    fn markdown_inside_headings_is_normalized_too() {
        assert_eq!(text("## _em_ and __strong__"), "## *em* and **strong**\n");
        assert_eq!(text("# `code _x_`"), "# `code _x_`\n");
    }

    /// Format never converts a heading's spelling in EITHER style (036 · R19):
    /// `canonicalise_headings` is the one function that does, on open and
    /// save; `FormatOpts::heading_style` rides here so one options record
    /// reaches every surface, and format itself leaves both spellings alone.
    #[test]
    fn setext_headings_are_preserved_by_default() {
        assert_eq!(text("title\n==="), "title\n===\n");
        assert_eq!(text("title\n---"), "title\n---\n");
        for style in [HeadingStyle::Atx, HeadingStyle::Setext] {
            let opts = FormatOpts {
                heading_style: Some(style),
                ..FormatOpts::default()
            };
            assert_eq!(
                format_source("title\n===\n\n# atx", &opts).new_source,
                "title\n===\n\n# atx\n",
                "{style:?}"
            );
        }
    }

    #[test]
    fn blank_runs_collapse_and_block_gaps_appear_at_heading_fences() {
        assert_eq!(text("a\n\n\n\nb"), "a\n\nb\n");
        assert_eq!(text("# h\ntext"), "# h\n\ntext\n");
        assert_eq!(text("text\n# h"), "text\n\n# h\n");
        assert_eq!(text("a\n```\nx\n```\nb"), "a\n\n```\nx\n```\n\nb\n");
        assert_eq!(text("\n\nleading"), "leading\n");
        assert_eq!(text("trailing\n\n\n"), "trailing\n");
    }

    #[test]
    fn gfm_table_pipes_pad_and_align() {
        assert_eq!(
            text("|a|b|\n|-|-|\n|1|2|"),
            "| a   | b   |\n| --- | --- |\n| 1   | 2   |\n"
        );
        assert_eq!(
            text("|l|c|r|\n|:-|:-:|-:|\n|1|2|3|"),
            "| l   | c   | r   |\n| :-- | :-: | --: |\n| 1   | 2   | 3   |\n"
        );
        // escaped pipes are cell content
        assert_eq!(
            text("| a |\n| - |\n| x \\| y |"),
            "| a      |\n| ------ |\n| x \\| y |\n"
        );
        // short and long rows keep their cells (renderers pad/truncate)
        assert_eq!(
            text("| a | b |\n| - | - |\n| 1 |"),
            "| a   | b   |\n| --- | --- |\n| 1   |     |\n"
        );
    }

    #[test]
    fn table_without_separator_is_not_a_table() {
        assert_eq!(text("|a|b|\n|1|2|"), "|a|b|\n|1|2|\n");
        // and one that would have to interrupt a paragraph is preserved
        assert_eq!(text("para\n|a|\n|-|"), "para\n|a|\n|-|\n");
    }

    #[test]
    fn emphasis_markers_normalize_where_safe() {
        assert_eq!(text("_em_ __strong__"), "*em* **strong**\n");
        assert_eq!(text("___both___"), "***both***\n");
        assert_eq!(text("***bold italic***"), "***bold italic***\n");
        assert_eq!(text("**bold _em_**"), "**bold *em***\n");
        // adjacent-run merge would re-pair — preserved
        assert_eq!(text("*a*_b_"), "*a*_b_\n");
        assert_eq!(text("snake_case_name"), "snake_case_name\n");
    }

    #[test]
    fn trailing_whitespace_strips_and_hard_breaks_become_backslash() {
        assert_eq!(text("one \ntwo"), "one\ntwo\n");
        assert_eq!(text("end  "), "end\n");
        assert_eq!(text("break  \ntext"), "break\\\ntext\n");
        // a break before an interrupting block is inert
        assert_eq!(text("inert  \n# h"), "inert\n\n# h\n");
    }

    #[test]
    fn exactly_one_trailing_newline() {
        assert_eq!(text("text"), "text\n");
        assert_eq!(text("text\n"), "text\n");
        assert_eq!(text("text\n\n\n"), "text\n");
    }

    // ── the edge cases ──

    #[test]
    fn empty_and_blank_only_documents_format_to_empty() {
        assert_eq!(text(""), "");
        assert_eq!(text("\n"), "");
        assert_eq!(text("\n\n\n"), "");
        assert_eq!(text("   \n\t\n"), "");
    }

    #[test]
    fn fence_content_is_byte_verbatim() {
        assert_eq!(
            text("```\ncode  \n\n   spaced\n```"),
            "```\ncode  \n\n   spaced\n```\n"
        );
        // the info string keeps only a trailing-strip
        assert_eq!(text("```rust  \nx\n```"), "```rust\nx\n```\n");
        // an indented or info-carrying ``` line stays INSIDE the fence
        assert_eq!(
            text("```\n```rust\nstill\n```"),
            "```\n```rust\nstill\n```\n"
        );
    }

    #[test]
    fn unterminated_fence_runs_to_eof_untouched() {
        // no trailing newline appended — it would change the code content
        assert_eq!(text("```js\nlet x = 1;"), "```js\nlet x = 1;");
        assert_eq!(text("```\ncode  "), "```\ncode  ");
        // unless the source already ended with one
        assert_eq!(text("```\ncode\n"), "```\ncode\n");
    }

    #[test]
    fn inline_code_content_is_untouched() {
        assert_eq!(text("`a  b _c_`"), "`a  b _c_`\n");
        // a code span crossing a line keeps the line-end bytes
        assert_eq!(text("a `x  \n y` b"), "a `x  \n y` b\n");
    }

    #[test]
    fn indented_code_is_untouched() {
        assert_eq!(
            text("    code  \n      \n    more"),
            "    code  \n      \n    more"
        );
        assert_eq!(
            text("para\n\n    code\n\npara"),
            "para\n\n    code\n\npara\n"
        );
    }

    #[test]
    fn list_nesting_and_indentation_are_preserved_as_is() {
        assert_eq!(text("- a\n  - b\n    - c"), "- a\n  - b\n    - c\n");
        assert_eq!(
            text("- a\n      maybe code\n- b"),
            "- a\n      maybe code\n- b\n"
        );
    }

    #[test]
    fn fence_inside_a_list_region_preserves_the_whole_region() {
        let s = "* a\n  ```\n  * not a bullet\n  ```\n* b";
        assert_eq!(text(s), format!("{s}\n"));
    }

    #[test]
    fn quote_interiors_and_html_blocks_are_preserved() {
        assert_eq!(text("> _a_  \n> b"), "> _a_  \n> b\n");
        assert_eq!(text("> a\n\n\n> b"), "> a\n\n> b\n");
        // raw HTML at EOF keeps its missing trailing newline (raw bytes)
        assert_eq!(text("<div>\n# raw _x_\n</div>"), "<div>\n# raw _x_\n</div>");
        assert_eq!(
            text("<div>\n# raw _x_\n</div>\n"),
            "<div>\n# raw _x_\n</div>\n"
        );
        assert_eq!(text("<!-- _c_ -->\n"), "<!-- _c_ -->\n");
    }

    #[test]
    fn thematic_breaks_and_bare_dashes_are_preserved() {
        assert_eq!(text("* * *"), "* * *\n");
        assert_eq!(text("- - -"), "- - -\n");
        assert_eq!(text("para\n-"), "para\n-\n"); // setext h2
        assert_eq!(text("- \n- a"), "- \n- a\n"); // empty item
    }

    #[test]
    fn format_opts_default_is_four_column_tabs() {
        assert_eq!(FormatOpts::default().tab_width, 4);
        let r = format_source(
            "\tcode",
            &FormatOpts {
                tab_width: 8,
                ..FormatOpts::default()
            },
        );
        assert_eq!(r.new_source, "\tcode"); // still opaque at 8
    }

    // ── the caret map ──

    #[test]
    fn map_keeps_the_caret_stable_through_rewrites() {
        // "* a" → "- a": caret after the 'a' (offset 3) stays at 3
        let r = fmt("* a\n* b");
        assert_eq!(r.new_source, "- a\n- b\n");
        assert_eq!(map_to_visual(&r.map, 3), 3);
        assert_eq!(map_to_visual(&r.map, 6), 6); // on 'b'
                                                 // inside the rewritten marker: lands at the replacement start
        assert_eq!(map_to_visual(&r.map, 0), 0);
    }

    #[test]
    fn map_tracks_deletions_and_insertions() {
        // blank-run collapse: caret in "b" follows the text left
        let r = fmt("a\n\n\n\nb");
        assert_eq!(r.new_source, "a\n\nb\n");
        assert_eq!(map_to_visual(&r.map, 4), 3); // 'b' was at 4, now at 3
                                                 // heading gap insertion: caret in "text" shifts right
        let r = fmt("# h\ntext");
        assert_eq!(r.new_source, "# h\n\ntext\n");
        assert_eq!(map_to_visual(&r.map, 4), 5); // 't' was at 4, now at 5
                                                 // document edge maps to the formatted length
        assert_eq!(map_to_visual(&r.map, r.map.source_len), r.map.visual_len);
    }

    #[test]
    fn map_of_the_empty_document_is_empty() {
        let r = fmt("");
        assert_eq!(r.new_source, "");
        assert!(r.map.segments.is_empty());
        assert_eq!((r.map.source_len, r.map.visual_len), (0, 0));
    }
}
