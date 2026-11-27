//! Export-to-dialect serializer (#1631/#1633, B5): map the authoring dialect
//! into GFM, strict CommonMark, or semantic HTML, degrading only what the
//! target can't express (cross-wave decision 11).
//!
//! Built ON the existing grammar authorities (decision 10): the `blocks.rs`
//! segmenter drives block structure, the table / task-list models render the
//! degrade islands, and the inline scanner below follows the same token rules
//! as `highlight.rs` (backtick-protected code, `**`/`*`/`~~`, `[text](url)`),
//! plus the wikilink grammar `[[id|Title]]` (byte-identical to
//! `amicus-markdown`'s `parse_wiki_links` regex). No parser crate — round-trip
//! fidelity to OUR dialect beats CommonMark-spec fidelity.
//!
//! Invariants:
//! - **Markdown targets are splice-based**: the source is copied verbatim and
//!   only the transforming constructs are rewritten, so a pure-GFM document
//!   exports to GFM byte-for-byte.
//! - **Sigils are never rewritten** (decision 11): hashtags, `@mentions`, and
//!   task facets are literal text and pass through untouched.
//! - **pp-blocks export by their degrade contract** (#1635): a well-formed
//!   ```` ```pp-block ```` fence exports as its [`crate::PpBlock::fallback`]
//!   markdown in the markdown targets (re-entering the pipeline so the
//!   fallback's own constructs degrade per dialect) and as the rendered
//!   semantic equivalent in HTML (checklist → task-list `<ul>`, callout →
//!   variant-classed `<blockquote>`, card → `<table>`, schedule → `<ul>`,
//!   embed → `<img>`/`<a>` per the B1 image handling, tasks / log → their
//!   readable line in a `<ul>`). A *malformed* pp-block
//!   — like any unknown fence — is copied verbatim in markdown targets and
//!   rendered as an escaped `<pre><code>` in HTML.
//! - **HTML output is XSS-safe by construction**: every text node and
//!   attribute is escaped, and hrefs/srcs pass a scheme guard (`html:false`
//!   semantics — raw HTML in the source is escaped, never emitted).

use crate::blocks::is_quote_line;
use crate::{
    Block, BlockKind, ExportDialect, ExportOpts, ImageExportMode, SegmentOpts, SoftBreakPolicy,
    TableAlign,
};

/// Serialize `source` into `dialect` (see [`crate::export_to_dialect`]).
pub(crate) fn export_to_dialect(source: &str, dialect: ExportDialect, opts: &ExportOpts) -> String {
    match dialect {
        ExportDialect::Gfm | ExportDialect::CommonMark => export_markdown(source, dialect, opts),
        ExportDialect::Html => export_html(source, opts),
    }
}

// ─── Shared helpers ──────────────────────────────────────────────────────────

/// Slice a char vector back into a `String`.
fn s(chars: &[char]) -> String {
    chars.iter().collect()
}

/// Whether hardening applies for this dialect + policy (decision 11: strict
/// CommonMark hardens by default, GFM keeps).
fn harden_soft_breaks(dialect: ExportDialect, policy: SoftBreakPolicy) -> bool {
    match policy {
        SoftBreakPolicy::Keep => false,
        SoftBreakPolicy::Harden => true,
        SoftBreakPolicy::DialectDefault => matches!(dialect, ExportDialect::CommonMark),
    }
}

/// A line already ends in an explicit hard break (two trailing spaces or a
/// trailing backslash) — hardening must not double it.
///
/// Shared with `rich_projection`'s soft-wrap seam (#2674), which asks the same
/// question from the other end: a break the author WROTE is not a soft break,
/// so it must survive `RichOpts::soft_wrap`. One predicate, so the projection
/// and the exporter can never disagree about what an author's break looks like.
pub(crate) fn has_hard_break(line: &str) -> bool {
    line.ends_with("  ") || line.ends_with('\\')
}

/// Look up a wikilink id in the resolver map.
fn resolve_wikilink<'a>(opts: &'a ExportOpts, id: &str) -> Option<&'a crate::WikilinkTarget> {
    opts.wikilinks.iter().find(|t| t.id == id)
}

/// Look up an image src in the replacement map (applied only under the
/// non-`KeepRef` modes).
fn resolve_image<'a>(opts: &'a ExportOpts, src: &str) -> Option<&'a str> {
    if opts.image_mode == ImageExportMode::KeepRef {
        return None;
    }
    opts.image_map
        .iter()
        .find(|m| m.src == src)
        .map(|m| m.replacement.as_str())
}

/// Parse a wikilink starting at `chars[i]` (which must be `[`): returns
/// `(target, label, end_exclusive)` for `[[target]]` / `[[target|label]]`.
/// A thin adapter over the crate's ONE wikilink scanner (`wikilink.rs`), which
/// the highlighter (#2065) and the table probe read too — so export-time
/// resolution and editor-time classification can never disagree about what a
/// wikilink is.
fn parse_wikilink(chars: &[char], i: usize) -> Option<(String, Option<String>, usize)> {
    let w = crate::wikilink::parse_at(chars, i)?;
    Some((
        s(&chars[w.target.0..w.target.1]),
        w.label.map(|(a, b)| s(&chars[a..b])),
        w.end,
    ))
}

/// A parsed `[text](dest "title")` / `![alt](src "title")` inline.
struct ParsedLink {
    /// The bracketed text (link text / image alt).
    text: String,
    /// The bare destination — the optional title is split off per CommonMark,
    /// so hrefs/srcs and `image_map` lookups never see the quoted title.
    dest: String,
    /// The optional title as `(quote_char, inner_text)` — the quote char is
    /// kept so a markdown re-emit can reproduce the source verbatim.
    title: Option<(char, String)>,
    /// End of the construct, exclusive.
    end: usize,
}

/// Parse `![alt](src)` or `[text](url)` starting at the `[` at `chars[i]`
/// (caller handles the leading `!` for images). The bracket half uses the
/// same "first `](`" rule as `highlight.rs::find_link_parts`; the paren half
/// splits destination from the optional title per CommonMark: destination =
/// `<…>` or a run up to the first whitespace, then an optional `"title"` /
/// `'title'`, then `)`. Anything that doesn't fit that shape falls back to
/// the legacy "everything up to the first `)`" destination, so odd inputs
/// keep their old behavior.
fn parse_link(chars: &[char], i: usize) -> Option<ParsedLink> {
    if i >= chars.len() || chars[i] != '[' {
        return None;
    }
    let mut j = i + 1;
    while j < chars.len() {
        if chars[j] == ']' && j + 1 < chars.len() && chars[j + 1] == '(' {
            let text: String = s(&chars[i + 1..j]);
            let paren_start = j + 2;
            // Legacy closing rule: the first `)` bounds the fallback parse.
            let mut close = paren_start;
            while close < chars.len() && chars[close] != ')' {
                close += 1;
            }
            let fallback = if close < chars.len() {
                Some(ParsedLink {
                    text: text.clone(),
                    dest: s(&chars[paren_start..close]),
                    title: None,
                    end: close + 1,
                })
            } else {
                None
            };
            return parse_dest_and_title(chars, paren_start, text).or(fallback);
        }
        j += 1;
    }
    None
}

/// The strict CommonMark-shaped paren parse for [`parse_link`]: destination,
/// optional quoted title, closing `)`. `None` means "doesn't fit the shape" —
/// the caller falls back to the legacy first-`)` parse.
fn parse_dest_and_title(chars: &[char], paren_start: usize, text: String) -> Option<ParsedLink> {
    let len = chars.len();
    let mut k = paren_start;
    while k < len && chars[k].is_whitespace() {
        k += 1;
    }
    // Destination: `<…>` (may contain spaces) or a run up to whitespace / `)`.
    let dest = if k < len && chars[k] == '<' {
        let start = k + 1;
        let mut m = start;
        while m < len && chars[m] != '>' && chars[m] != '\n' {
            m += 1;
        }
        if m >= len || chars[m] != '>' {
            return None;
        }
        k = m + 1;
        s(&chars[start..m])
    } else {
        let start = k;
        while k < len && !chars[k].is_whitespace() && chars[k] != ')' {
            k += 1;
        }
        s(&chars[start..k])
    };
    while k < len && chars[k].is_whitespace() {
        k += 1;
    }
    // Optional quoted title.
    let mut title = None;
    if k < len && (chars[k] == '"' || chars[k] == '\'') {
        let quote = chars[k];
        let start = k + 1;
        let mut m = start;
        while m < len && chars[m] != quote {
            m += 1;
        }
        if m >= len {
            return None;
        }
        title = Some((quote, s(&chars[start..m])));
        k = m + 1;
        while k < len && chars[k].is_whitespace() {
            k += 1;
        }
    }
    if k < len && chars[k] == ')' {
        return Some(ParsedLink {
            text,
            dest,
            title,
            end: k + 1,
        });
    }
    None
}

/// Find the closing pattern (e.g. `~~`) strictly after `start`; same rule as
/// `highlight.rs::find_closing_pattern`.
fn find_closing(chars: &[char], start: usize, pattern: &str) -> Option<usize> {
    let p: Vec<char> = pattern.chars().collect();
    if start + p.len() > chars.len() {
        return None;
    }
    (start + 1..=chars.len() - p.len()).find(|&i| chars[i..i + p.len()] == p[..])
}

/// A horizontal-rule line (3+ of the same `-`/`*`/`_`, spaces allowed) — the
/// `highlight.rs::is_horizontal_rule` rule on `&str`.
fn is_horizontal_rule(line: &str) -> bool {
    let marks: Vec<char> = line.trim().chars().filter(|&c| c != ' ').collect();
    if marks.len() < 3 {
        return false;
    }
    let first = marks[0];
    (first == '-' || first == '*' || first == '_') && marks.iter().all(|&c| c == first)
}

// ─── Markdown targets (GFM / CommonMark) ─────────────────────────────────────

/// Splice-based markdown export: gaps between blocks are copied verbatim, each
/// block is transformed per its kind, so untouched content is byte-stable.
fn export_markdown(source: &str, dialect: ExportDialect, opts: &ExportOpts) -> String {
    let chars: Vec<char> = source.chars().collect();
    let blocks = crate::segment(source, &SegmentOpts::default());
    let mut out = String::with_capacity(source.len());
    let mut cursor = 0usize;
    for block in &blocks {
        let start = block.source_range.start as usize;
        let end = block.source_range.end as usize;
        // Gap (blank lines / separators) verbatim.
        out.push_str(&s(&chars[cursor..start]));
        out.push_str(&transform_block_md(
            &s(&chars[start..end]),
            block,
            dialect,
            opts,
        ));
        cursor = end;
    }
    // Trailing gap (final newline etc.) verbatim.
    out.push_str(&s(&chars[cursor..]));
    out
}

/// Transform one block for a markdown target.
fn transform_block_md(
    block_source: &str,
    block: &Block,
    dialect: ExportDialect,
    opts: &ExportOpts,
) -> String {
    match block.kind {
        // Fenced code: verbatim.
        BlockKind::Code => block_source.to_string(),
        // A well-formed pp-block exports as its declared markdown degrade
        // (#1635). The fallback re-enters the markdown pipeline so its own
        // constructs degrade per dialect (a card's GFM-table fallback becomes
        // an HTML island in strict CommonMark; a callout's quote lines harden
        // like any authored quote). Malformed → the fence verbatim.
        BlockKind::PpBlock => match crate::pp_block_fallback(block_source) {
            Some(fallback) => export_markdown(&fallback, dialect, opts),
            None => block_source.to_string(),
        },
        BlockKind::Table => match dialect {
            ExportDialect::Gfm => rewrite_lines_md(block_source, dialect, opts, false),
            // Strict CommonMark has no pipe tables: degrade to an inline-HTML
            // island (decision 11). A parse miss falls back verbatim.
            ExportDialect::CommonMark => match crate::parse_gfm_table(block_source) {
                Some(table) => html_table(&table, opts),
                None => block_source.to_string(),
            },
            ExportDialect::Html => unreachable!("HTML export takes the html path"),
        },
        BlockKind::Heading | BlockKind::List => {
            rewrite_lines_md(block_source, dialect, opts, false)
        }
        // Paragraph/quote line ends are the intended-visible soft breaks the
        // authoring dialect renders as breaks — harden them per policy.
        BlockKind::Paragraph | BlockKind::Quote => {
            let harden = harden_soft_breaks(dialect, opts.soft_breaks);
            rewrite_lines_md(block_source, dialect, opts, harden)
        }
    }
}

/// Per-line inline rewrite of a block, optionally hardening non-final line
/// ends to trailing-backslash hard breaks.
fn rewrite_lines_md(
    block_source: &str,
    dialect: ExportDialect,
    opts: &ExportOpts,
    harden: bool,
) -> String {
    let lines: Vec<&str> = block_source.split('\n').collect();
    let last = lines.len() - 1;
    lines
        .iter()
        .enumerate()
        .map(|(i, line)| {
            let rewritten = rewrite_inline_md(line, dialect, opts);
            if harden && i < last && !has_hard_break(&rewritten) && !rewritten.trim().is_empty() {
                format!("{rewritten}\\")
            } else {
                rewritten
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Rewrite one line's transforming inline constructs for a markdown target:
/// wikilinks (resolve or keep verbatim), images (per mode), and — CommonMark
/// only — `~~strike~~` → a `<del>` island. Inline code is protected; ordinary
/// text (incl. hashtags/facets) is copied verbatim.
fn rewrite_inline_md(line: &str, dialect: ExportDialect, opts: &ExportOpts) -> String {
    let chars: Vec<char> = line.chars().collect();
    let len = chars.len();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    while i < len {
        let c = chars[i];
        // Inline code: protected, copied verbatim (incl. delimiters).
        if c == '`' {
            if let Some(close) = find_closing(&chars, i + 1, "`") {
                out.push_str(&s(&chars[i..close + 1]));
                i = close + 1;
                continue;
            }
        }
        // Wikilink (checked before plain links — `[[` wins over `[`).
        if c == '[' && i + 1 < len && chars[i + 1] == '[' {
            if let Some((target, label, end)) = parse_wikilink(&chars, i) {
                match resolve_wikilink(opts, &target) {
                    Some(t) => {
                        let text = label.unwrap_or_else(|| t.title.clone());
                        out.push_str(&format!("[{}]({})", text, t.path));
                    }
                    // Unresolved: keep the `[[…]]` verbatim (markdown targets).
                    None => out.push_str(&s(&chars[i..end])),
                }
                i = end;
                continue;
            }
        }
        // Image: `![alt](src)` — rewrite src per mode (the bare destination
        // keys the map; an optional title re-emits verbatim after it).
        if c == '!' && i + 1 < len && chars[i + 1] == '[' {
            if let Some(link) = parse_link(&chars, i + 1) {
                match resolve_image(opts, &link.dest) {
                    Some(replacement) => {
                        out.push_str(&format!("![{}]({replacement}", link.text));
                        if let Some((quote, title)) = &link.title {
                            out.push_str(&format!(" {quote}{title}{quote}"));
                        }
                        out.push(')');
                    }
                    None => out.push_str(&s(&chars[i..link.end])),
                }
                i = link.end;
                continue;
            }
        }
        // Strikethrough: CommonMark degrades to a `<del>` island; the inner
        // text recurses so a wikilink inside a strike still resolves.
        if dialect == ExportDialect::CommonMark && c == '~' && i + 1 < len && chars[i + 1] == '~' {
            if let Some(close) = find_closing(&chars, i + 2, "~~") {
                let inner = s(&chars[i + 2..close]);
                out.push_str("<del>");
                out.push_str(&rewrite_inline_md(&inner, dialect, opts));
                out.push_str("</del>");
                i = close + 2;
                continue;
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

// ─── HTML target ─────────────────────────────────────────────────────────────

/// Escape a text node: `& < >` (plus quotes so the same escaper is safe in
/// attribute position).
fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// Scheme guard for hrefs/srcs (the renderer-side `safeMentionHref` rule,
/// #1258): `javascript:` / `vbscript:` / `data:` collapse to `#`, except
/// `data:image/…` which the inline-image export mode legitimately emits.
fn safe_url(url: &str) -> String {
    let t = url.trim_start().to_ascii_lowercase();
    let dangerous = t.starts_with("javascript:")
        || t.starts_with("vbscript:")
        || (t.starts_with("data:") && !t.starts_with("data:image/"));
    if dangerous {
        "#".to_string()
    } else {
        escape_html(url)
    }
}

/// The ` title="…"` attribute for a parsed link/image, empty when untitled.
fn title_attr(link: &ParsedLink) -> String {
    match &link.title {
        Some((_, title)) => format!(" title=\"{}\"", escape_html(title)),
        None => String::new(),
    }
}

/// Export the whole document as a semantic HTML fragment (or a minimal
/// standalone document when `opts.standalone`).
fn export_html(source: &str, opts: &ExportOpts) -> String {
    let chars: Vec<char> = source.chars().collect();
    let blocks = crate::segment(source, &SegmentOpts::default());
    let mut parts: Vec<String> = Vec::with_capacity(blocks.len());
    for block in &blocks {
        let start = block.source_range.start as usize;
        let end = block.source_range.end as usize;
        parts.push(render_block_html(&s(&chars[start..end]), block, opts));
    }
    let fragment = parts.join("\n");
    if !opts.standalone {
        return fragment;
    }
    let title = escape_html(opts.title.as_deref().unwrap_or("Untitled"));
    format!(
        "<!doctype html>\n<html>\n<head>\n<meta charset=\"utf-8\">\n<title>{title}</title>\n</head>\n<body>\n{fragment}\n</body>\n</html>\n"
    )
}

/// Render one block to HTML per its kind.
fn render_block_html(block_source: &str, block: &Block, opts: &ExportOpts) -> String {
    match block.kind {
        BlockKind::Heading => {
            // Either spelling (036 · R19): `## Sub` or `Sub\n---`. The
            // fallback cannot fire for a block `segment` called a heading, and
            // renders the source as an H1 rather than dropping it if it did.
            let (level, content) = crate::heading_style::heading_of(block_source)
                .unwrap_or_else(|| (1, block_source.trim().to_string()));
            format!("<h{level}>{}</h{level}>", inline_html(&content, opts))
        }
        BlockKind::Paragraph => render_paragraph_html(block_source, opts),
        BlockKind::List => render_list_html(block_source, opts),
        BlockKind::Quote => render_quote_html(block_source, opts),
        BlockKind::Code => render_code_html(block_source),
        BlockKind::Table => match crate::parse_gfm_table(block_source) {
            Some(table) => html_table(&table, opts),
            None => render_code_verbatim(block_source),
        },
        // A well-formed pp-block renders as its semantic equivalent (#1635);
        // malformed degrades to the same escaped `<pre><code>` as any fence.
        BlockKind::PpBlock => match crate::parse_pp_block(block_source) {
            Some(pp) => render_pp_block_html(&pp, opts),
            None => render_code_html(block_source),
        },
    }
}

/// The image extensions the B1 asset pipeline previews inline; an embed of
/// anything else exports as a plain link.
fn is_image_ref(asset: &str) -> bool {
    let ext = asset.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "avif"
    )
}

/// A well-formed pp-block → its semantic, unstyled HTML equivalent (#1635):
/// checklist → task-list `<ul>` (title as a `<strong>` lede), callout → a
/// variant-classed `<blockquote>`, card → a label/value `<table>`, schedule →
/// a `<ul>` of `date — item` rows, embed → `<img>` (image refs, through the
/// B1 `image_map`/mode) or `<a>` (anything else), tasks / log (042 · 10.1)
/// → their fallback's readable line as a `<ul>` (title as a `<strong>` lede).
fn render_pp_block_html(pp: &crate::PpBlock, opts: &ExportOpts) -> String {
    match pp.kind {
        crate::PpBlockKind::Checklist => {
            let mut out = String::new();
            if let Some(title) = &pp.title {
                out.push_str(&format!(
                    "<p><strong>{}</strong></p>\n",
                    inline_html(title, opts)
                ));
            }
            out.push_str("<ul class=\"task-list\">\n");
            for item in &pp.items {
                out.push_str(&format!(
                    "<li class=\"task-list-item\"><input type=\"checkbox\" disabled{}> {}</li>\n",
                    if item.done { " checked" } else { "" },
                    inline_html(&item.text, opts)
                ));
            }
            out.push_str("</ul>");
            out
        }
        crate::PpBlockKind::Callout => {
            let variant = pp.variant.as_deref().unwrap_or("info");
            let lines: Vec<String> = pp.body.split('\n').map(|l| inline_html(l, opts)).collect();
            format!(
                "<blockquote class=\"callout callout-{}\">\n<p>{}</p>\n</blockquote>",
                escape_html(variant),
                lines.join("<br>\n")
            )
        }
        crate::PpBlockKind::Card => {
            let mut out = String::from("<table>\n<tbody>\n");
            for row in &pp.rows {
                out.push_str(&format!(
                    "<tr><th scope=\"row\">{}</th><td>{}</td></tr>\n",
                    inline_html(&row.label, opts),
                    inline_html(&row.value, opts)
                ));
            }
            out.push_str("</tbody>\n</table>");
            out
        }
        crate::PpBlockKind::Schedule => {
            let mut out = String::from("<ul>\n");
            for row in &pp.rows {
                out.push_str(&format!(
                    "<li>{} — {}</li>\n",
                    inline_html(&row.label, opts),
                    inline_html(&row.value, opts)
                ));
            }
            out.push_str("</ul>");
            out
        }
        crate::PpBlockKind::Embed => {
            let asset = pp.asset.as_deref().unwrap_or("");
            let name = asset.rsplit('/').next().unwrap_or(asset);
            // The B1 image handling: the `image_map` (under a non-KeepRef
            // mode) rewrites the ref exactly as `![…](…)` srcs are rewritten.
            let resolved = resolve_image(opts, asset).unwrap_or(asset);
            if is_image_ref(asset) {
                format!(
                    "<p><img src=\"{}\" alt=\"{}\"></p>",
                    safe_url(resolved),
                    escape_html(name)
                )
            } else {
                format!(
                    "<p><a href=\"{}\">{}</a></p>",
                    safe_url(resolved),
                    escape_html(name)
                )
            }
        }
        crate::PpBlockKind::Tasks | crate::PpBlockKind::Log => {
            // A live block has no static rows: its fallback's `- …` line
            // names where they live (042 · 10.1).
            let mut out = String::new();
            if let Some(title) = &pp.title {
                out.push_str(&format!(
                    "<p><strong>{}</strong></p>\n",
                    inline_html(title, opts)
                ));
            }
            out.push_str("<ul>\n");
            // The title is the fallback's FIRST line (already drawn above):
            // skip it, or a title starting "- " is a second row.
            for line in pp.fallback.lines().skip(usize::from(pp.title.is_some())) {
                if let Some(item) = line.strip_prefix("- ") {
                    out.push_str(&format!("<li>{}</li>\n", escape_html(item)));
                }
            }
            out.push_str("</ul>");
            out
        }
    }
}

/// Paragraph block → `<p>` runs (line ends become `<br>`), with any
/// horizontal-rule line splitting the block into `<hr />`-separated runs (the
/// segmenter has no rule kind — rules live inside paragraph runs).
fn render_paragraph_html(block_source: &str, opts: &ExportOpts) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut run: Vec<String> = Vec::new();
    let flush = |run: &mut Vec<String>, out: &mut Vec<String>| {
        if !run.is_empty() {
            out.push(format!("<p>{}</p>", run.join("<br>\n")));
            run.clear();
        }
    };
    for line in block_source.split('\n') {
        if is_horizontal_rule(line) {
            flush(&mut run, &mut out);
            out.push("<hr />".to_string());
        } else {
            run.push(inline_html(line, opts));
        }
    }
    flush(&mut run, &mut out);
    out.join("\n")
}

/// Quote block → `<blockquote><p>…</p></blockquote>`; `>` markers stripped,
/// lazy continuation lines kept, line ends become `<br>`.
fn render_quote_html(block_source: &str, opts: &ExportOpts) -> String {
    let lines: Vec<String> = block_source
        .split('\n')
        .map(|line| {
            let stripped = if is_quote_line(line) {
                let t = line.trim_start();
                t.strip_prefix("> ")
                    .or_else(|| t.strip_prefix('>'))
                    .unwrap_or(t)
            } else {
                line // lazy continuation
            };
            inline_html(stripped, opts)
        })
        .collect();
    format!(
        "<blockquote>\n<p>{}</p>\n</blockquote>",
        lines.join("<br>\n")
    )
}

/// Fenced code block → `<pre><code class="language-x">` with escaped content.
/// Unknown languages (incl. *malformed* pp-block fences) render as `<pre>`.
///
/// A ```` ```mermaid ```` fence is the one exception (B4 #1672): it renders as a
/// `<pre class="mermaid">` diagram island — the mermaid.js auto-render
/// convention — so an exported HTML file draws the diagram wherever a mermaid
/// runtime is present and degrades to the readable source (never an error)
/// anywhere it is not. The markdown targets keep the portable ```` ```mermaid ````
/// fence verbatim (the `BlockKind::Code` verbatim rule), so the source of truth
/// round-trips unchanged; only HTML — which can host a live renderer — upgrades
/// the fence into a render target.
fn render_code_html(block_source: &str) -> String {
    let mut lines: Vec<&str> = block_source.split('\n').collect();
    // Drop the opening fence line, capturing its info string.
    let info = lines
        .first()
        .map(|l| {
            l.trim_start()
                .trim_start_matches('`')
                .trim_start_matches('~')
                .trim()
        })
        .unwrap_or("");
    if !lines.is_empty() {
        lines.remove(0);
    }
    // Drop the closing fence line if present.
    if lines.last().is_some_and(|l| crate::blocks::is_fence(l)) {
        lines.pop();
    }
    let lang = info.split_whitespace().next().unwrap_or("");
    let mut body = escape_html(&lines.join("\n"));
    if !body.is_empty() {
        body.push('\n');
    }
    // Mermaid degrade island (B4 #1672): a `<pre class="mermaid">` carrying the
    // (escaped) diagram source. A mermaid runtime replaces it with the rendered
    // SVG; without one, the source stays visible — the same degrade contract as
    // the on-disk fence, honored in the exported artifact.
    if lang.eq_ignore_ascii_case("mermaid") {
        return format!("<pre class=\"mermaid\">{body}</pre>");
    }
    let class = if lang.is_empty() {
        String::new()
    } else {
        format!(" class=\"language-{}\"", escape_html(lang))
    };
    format!("<pre><code{class}>{body}</code></pre>")
}

/// A non-parsing `<pre>` fallback (used when a Table block fails to re-parse).
fn render_code_verbatim(block_source: &str) -> String {
    format!("<pre><code>{}\n</code></pre>", escape_html(block_source))
}

/// A parsed GFM table → semantic `<table>` (also the CommonMark degrade
/// island). Cell inline content renders through the HTML inline emitter, so a
/// wikilink or `**bold**` inside a cell exports correctly.
fn html_table(table: &crate::GfmTable, opts: &ExportOpts) -> String {
    let align_attr = |col: usize| -> String {
        match table.align.get(col) {
            Some(TableAlign::Left) => " style=\"text-align: left\"".to_string(),
            Some(TableAlign::Center) => " style=\"text-align: center\"".to_string(),
            Some(TableAlign::Right) => " style=\"text-align: right\"".to_string(),
            _ => String::new(),
        }
    };
    let mut out = String::from("<table>\n<thead>\n<tr>");
    if let Some(header) = table.cells.first() {
        for (col, cell) in header.iter().enumerate() {
            out.push_str(&format!(
                "<th{}>{}</th>",
                align_attr(col),
                inline_html(cell, opts)
            ));
        }
    }
    out.push_str("</tr>\n</thead>\n<tbody>\n");
    for row in table.cells.iter().skip(1) {
        out.push_str("<tr>");
        for (col, cell) in row.iter().enumerate() {
            out.push_str(&format!(
                "<td{}>{}</td>",
                align_attr(col),
                inline_html(cell, opts)
            ));
        }
        out.push_str("</tr>\n");
    }
    out.push_str("</tbody>\n</table>");
    out
}

/// One list item while building nested list HTML.
struct ListLevel {
    /// `ol` or `ul`.
    tag: &'static str,
    /// Indent column of the item markers at this level.
    indent: usize,
}

/// List block → nested `<ul>`/`<ol>` via an indent stack; task lines render
/// disabled checkboxes; indented continuation lines append to the open item
/// with `<br>`.
fn render_list_html(block_source: &str, opts: &ExportOpts) -> String {
    let mut out = String::new();
    let mut stack: Vec<ListLevel> = Vec::new();
    let mut item_open = false;

    let close_item = |out: &mut String, item_open: &mut bool| {
        if *item_open {
            out.push_str("</li>\n");
            *item_open = false;
        }
    };
    let close_level = |out: &mut String, stack: &mut Vec<ListLevel>, item_open: &mut bool| {
        close_item(out, item_open);
        if let Some(level) = stack.pop() {
            out.push_str(&format!("</{}>\n", level.tag));
        }
    };

    for line in block_source.split('\n') {
        if line.trim().is_empty() {
            continue;
        }
        let indent = line.chars().take_while(|c| c.is_whitespace()).count();
        let trimmed = &line[line
            .char_indices()
            .nth(indent)
            .map(|(b, _)| b)
            .unwrap_or(line.len())..];

        match parse_list_item(trimmed) {
            Some(item) => {
                // Pop levels deeper than this indent.
                while stack.last().is_some_and(|l| indent < l.indent) {
                    close_level(&mut out, &mut stack, &mut item_open);
                }
                let tag = if item.ordered { "ol" } else { "ul" };
                match stack.last() {
                    Some(top) if indent == top.indent => {
                        if top.tag != tag {
                            // Same depth, different list type: swap lists.
                            close_level(&mut out, &mut stack, &mut item_open);
                            open_list(&mut out, &mut stack, tag, indent, item.start);
                        } else {
                            close_item(&mut out, &mut item_open);
                        }
                    }
                    _ => open_list(&mut out, &mut stack, tag, indent, item.start),
                }
                out.push_str(&item_li_open(&item, opts));
                item_open = true;
            }
            None => {
                // Continuation line: append to the open item.
                if item_open {
                    out.push_str("<br>\n");
                    out.push_str(&inline_html(trimmed, opts));
                }
            }
        }
    }
    while !stack.is_empty() {
        close_level(&mut out, &mut stack, &mut item_open);
    }
    // The loop leaves a trailing newline after the last close.
    out.trim_end().to_string()
}

/// Open a `<ul>`/`<ol>` (with a `start` attribute for an ordered list not
/// starting at 1) and push its level.
fn open_list(
    out: &mut String,
    stack: &mut Vec<ListLevel>,
    tag: &'static str,
    indent: usize,
    start: Option<u32>,
) {
    match start {
        Some(n) if tag == "ol" && n != 1 => out.push_str(&format!("<ol start=\"{n}\">\n")),
        _ => out.push_str(&format!("<{tag}>\n")),
    }
    stack.push(ListLevel { tag, indent });
}

/// One parsed list-item line.
struct ListItem {
    ordered: bool,
    /// The authored ordinal for an ordered item (drives `start=`).
    start: Option<u32>,
    /// `Some(checked)` for a GFM task item.
    task: Option<bool>,
    /// Content after the marker.
    content: String,
}

/// Parse a trimmed line as a list item (`- ` / `* ` / `+ ` / `1. ` / `1) `,
/// with GFM task-marker detection on bullet items).
fn parse_list_item(trimmed: &str) -> Option<ListItem> {
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() >= 2 && matches!(chars[0], '-' | '*' | '+') && chars[1] == ' ' {
        // Task marker: `[ ] ` / `[x] ` / `[X] `, or the bare box ending the
        // line — the `task_list.rs` dialect, asked rather than restated, so
        // an empty item is an empty item here too (D-97).
        if let Some((done, label)) = crate::task_list::task_line_parts(trimmed) {
            return Some(ListItem {
                ordered: false,
                start: None,
                task: Some(done),
                content: label.to_string(),
            });
        }
        let rest = s(&chars[2..]);
        return Some(ListItem {
            ordered: false,
            start: None,
            task: None,
            content: rest,
        });
    }
    let digits = chars.iter().take_while(|c| c.is_ascii_digit()).count();
    if digits > 0
        && digits + 1 < chars.len()
        && matches!(chars[digits], '.' | ')')
        && chars[digits + 1] == ' '
    {
        let n: u32 = s(&chars[..digits]).parse().unwrap_or(1);
        return Some(ListItem {
            ordered: true,
            start: Some(n),
            task: None,
            content: s(&chars[digits + 2..]),
        });
    }
    None
}

/// The opening `<li>` (left open for continuation lines) for one item.
fn item_li_open(item: &ListItem, opts: &ExportOpts) -> String {
    match item.task {
        Some(checked) => format!(
            "<li class=\"task-list-item\"><input type=\"checkbox\" disabled{}> {}",
            if checked { " checked" } else { "" },
            inline_html(&item.content, opts)
        ),
        None => format!("<li>{}", inline_html(&item.content, opts)),
    }
}

/// Render one line's inline markdown to escaped HTML: emphasis (`**`/`*`/
/// `***`), strike, inline code, links, images (per mode), wikilinks (resolved
/// `<a>` / unresolved plain text), and a conservative `http(s)://` autolink.
/// Everything else — including hashtags/@mentions/facets — is escaped text.
fn inline_html(text: &str, opts: &ExportOpts) -> String {
    let chars: Vec<char> = text.chars().collect();
    inline_html_chars(&chars, opts)
}

fn inline_html_chars(chars: &[char], opts: &ExportOpts) -> String {
    let len = chars.len();
    let mut out = String::with_capacity(len + 16);
    let mut i = 0;
    while i < len {
        let c = chars[i];
        // Inline code (content stays literal, escaped).
        if c == '`' {
            if let Some(close) = find_closing(chars, i + 1, "`") {
                out.push_str(&format!(
                    "<code>{}</code>",
                    escape_html(&s(&chars[i + 1..close]))
                ));
                i = close + 1;
                continue;
            }
        }
        // Bold / bold-italic (`**` / `***`), recursive inner.
        if c == '*' && i + 1 < len && chars[i + 1] == '*' {
            let open_len = if i + 2 < len && chars[i + 2] == '*' {
                3
            } else {
                2
            };
            let pattern = if open_len == 3 { "***" } else { "**" };
            if let Some(close) = find_closing(chars, i + open_len, pattern) {
                let inner = inline_html_chars(&chars[i + open_len..close], opts);
                if open_len == 3 {
                    out.push_str(&format!("<strong><em>{inner}</em></strong>"));
                } else {
                    out.push_str(&format!("<strong>{inner}</strong>"));
                }
                i = close + open_len;
                continue;
            }
        }
        // Italic (single `*`, matching highlight.rs's closing rule).
        if c == '*' && !(i + 1 < len && chars[i + 1] == '*') {
            if let Some(close) = find_closing_single_star(chars, i + 1) {
                let inner = inline_html_chars(&chars[i + 1..close], opts);
                out.push_str(&format!("<em>{inner}</em>"));
                i = close + 1;
                continue;
            }
        }
        // Strikethrough.
        if c == '~' && i + 1 < len && chars[i + 1] == '~' {
            if let Some(close) = find_closing(chars, i + 2, "~~") {
                let inner = inline_html_chars(&chars[i + 2..close], opts);
                out.push_str(&format!("<del>{inner}</del>"));
                i = close + 2;
                continue;
            }
        }
        // Wikilink (before plain link).
        if c == '[' && i + 1 < len && chars[i + 1] == '[' {
            if let Some((target, label, end)) = parse_wikilink(chars, i) {
                let display = label.clone().unwrap_or_else(|| target.clone());
                match resolve_wikilink(opts, &target) {
                    Some(t) => {
                        let text = label.unwrap_or_else(|| t.title.clone());
                        out.push_str(&format!(
                            "<a href=\"{}\">{}</a>",
                            safe_url(&t.path),
                            escape_html(&text)
                        ));
                    }
                    // Unresolved: plain text (the display half only).
                    None => out.push_str(&escape_html(&display)),
                }
                i = end;
                continue;
            }
        }
        // Image (bare destination for src + `image_map`; title → attribute).
        if c == '!' && i + 1 < len && chars[i + 1] == '[' {
            if let Some(link) = parse_link(chars, i + 1) {
                let final_src = resolve_image(opts, &link.dest).unwrap_or(&link.dest);
                out.push_str(&format!(
                    "<img src=\"{}\" alt=\"{}\"{}>",
                    safe_url(final_src),
                    escape_html(&link.text),
                    title_attr(&link)
                ));
                i = link.end;
                continue;
            }
        }
        // Link (bare destination for href; title → attribute).
        if c == '[' {
            if let Some(link) = parse_link(chars, i) {
                let text_chars: Vec<char> = link.text.chars().collect();
                out.push_str(&format!(
                    "<a href=\"{}\"{}>{}</a>",
                    safe_url(&link.dest),
                    title_attr(&link),
                    inline_html_chars(&text_chars, opts)
                ));
                i = link.end;
                continue;
            }
        }
        // Conservative autolink: an http(s):// run up to whitespace/`<`/`>`/`"`,
        // trailing punctuation trimmed (the linkify:true analogue).
        if c == 'h' && (starts_with_at(chars, i, "http://") || starts_with_at(chars, i, "https://"))
        {
            let mut j = i;
            while j < len && !chars[j].is_whitespace() && !matches!(chars[j], '<' | '>' | '"') {
                j += 1;
            }
            // Trim trailing punctuation that reads as prose, not URL.
            while j > i && matches!(chars[j - 1], '.' | ',' | ';' | ':' | '!' | '?' | ')') {
                j -= 1;
            }
            let url = s(&chars[i..j]);
            out.push_str(&format!(
                "<a href=\"{}\">{}</a>",
                safe_url(&url),
                escape_html(&url)
            ));
            i = j;
            continue;
        }
        // Plain text: escaped.
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
        i += 1;
    }
    out
}

/// `chars[i..]` starts with the ASCII `prefix`.
fn starts_with_at(chars: &[char], i: usize, prefix: &str) -> bool {
    let p: Vec<char> = prefix.chars().collect();
    i + p.len() <= chars.len() && chars[i..i + p.len()] == p[..]
}

/// First closing single `*` after `start` that is not part of `**`
/// (the `highlight.rs::find_closing_single_star` rule).
fn find_closing_single_star(chars: &[char], start: usize) -> Option<usize> {
    (start + 1..chars.len()).find(|&i| {
        chars[i] == '*'
            && !(i + 1 < chars.len() && chars[i + 1] == '*')
            && !(i > start && chars[i - 1] == '*')
    })
}

#[cfg(test)]
mod tests {
    use crate::{
        ExportDialect as D, ExportOpts, ImageExportMode, ImageMapping, SoftBreakPolicy,
        WikilinkTarget,
    };

    fn export(source: &str, dialect: D) -> String {
        crate::export_to_dialect(source, dialect, &ExportOpts::default())
    }

    fn opts_with_wikilink(id: &str, path: &str, title: &str) -> ExportOpts {
        ExportOpts {
            wikilinks: vec![WikilinkTarget {
                id: id.into(),
                path: path.into(),
                title: title.into(),
            }],
            ..ExportOpts::default()
        }
    }

    // ── Round-trip sanity (GFM) ──────────────────────────────────────────────

    #[test]
    fn gfm_export_of_pure_gfm_is_byte_stable() {
        let src = "# Title\n\nSome **bold** and *italic* and ~~struck~~ text.\n\n- [ ] task one\n- [x] task two\n\n| a | b |\n| --- | :-: |\n| 1 | 2 |\n\n> quoted\n> more\n\n```rust\nlet x = 1;\n```\n\n1. first\n2. second\n\n---\n\nlast paragraph\nwith a soft break\n";
        assert_eq!(export(src, D::Gfm), src);
    }

    #[test]
    fn gfm_preserves_gap_whitespace_and_no_trailing_newline() {
        let src = "para one\n\n\n\npara two";
        assert_eq!(export(src, D::Gfm), src);
        assert_eq!(export("", D::Gfm), "");
        assert_eq!(export("just text", D::Gfm), "just text");
    }

    // ── Sigil passthrough (decision 11) ──────────────────────────────────────

    #[test]
    fn hashtags_mentions_and_facets_are_never_rewritten() {
        let src =
            "Note with #hashtag and @person.\n\n- [ ] task !due fri ~estimate 2h *energy low\n";
        assert_eq!(export(src, D::Gfm), src);
        assert_eq!(export(src, D::CommonMark), src);
        let html = export(src, D::Html);
        assert!(html.contains("#hashtag"));
        assert!(html.contains("@person"));
        assert!(html.contains("!due fri"));
    }

    // ── Wikilinks ────────────────────────────────────────────────────────────

    #[test]
    fn wikilink_resolves_in_markdown_targets() {
        let opts = opts_with_wikilink("abc123", "Docs/Guide.md", "The Guide");
        let out = crate::export_to_dialect("See [[abc123|the guide]].", D::Gfm, &opts);
        assert_eq!(out, "See [the guide](Docs/Guide.md).");
        // No label → resolver title as the text.
        let out = crate::export_to_dialect("See [[abc123]].", D::CommonMark, &opts);
        assert_eq!(out, "See [The Guide](Docs/Guide.md).");
    }

    #[test]
    fn unresolved_wikilink_stays_verbatim_in_markdown() {
        assert_eq!(
            export("See [[nope|missing]].", D::Gfm),
            "See [[nope|missing]]."
        );
        assert_eq!(export("See [[nope]].", D::CommonMark), "See [[nope]].");
    }

    #[test]
    fn wikilink_in_html_resolves_to_anchor_or_plain_text() {
        let opts = opts_with_wikilink("abc123", "Docs/Guide.md", "The Guide");
        let html = crate::export_to_dialect("See [[abc123|the guide]].", D::Html, &opts);
        assert_eq!(html, "<p>See <a href=\"Docs/Guide.md\">the guide</a>.</p>");
        // Unresolved → plain display text, no brackets, no anchor.
        let html = export("See [[nope|missing]].", D::Html);
        assert_eq!(html, "<p>See missing.</p>");
        let html = export("See [[nope]].", D::Html);
        assert_eq!(html, "<p>See nope.</p>");
    }

    #[test]
    fn wikilink_inside_inline_code_is_protected() {
        let opts = opts_with_wikilink("abc", "x.md", "X");
        let src = "Use `[[abc]]` literally.";
        assert_eq!(crate::export_to_dialect(src, D::Gfm, &opts), src);
        let html = crate::export_to_dialect(src, D::Html, &opts);
        assert_eq!(html, "<p>Use <code>[[abc]]</code> literally.</p>");
    }

    #[test]
    fn wikilink_inside_code_fence_is_protected() {
        let opts = opts_with_wikilink("abc", "x.md", "X");
        let src = "```\n[[abc]]\n```";
        assert_eq!(crate::export_to_dialect(src, D::Gfm, &opts), src);
    }

    // ── Task lists ───────────────────────────────────────────────────────────

    #[test]
    fn task_list_stays_gfm_and_literal_in_commonmark() {
        let src = "- [ ] open\n- [x] done";
        assert_eq!(export(src, D::Gfm), src);
        // CommonMark: literal `- [ ]` text (decision 11) — unchanged source.
        assert_eq!(export(src, D::CommonMark), src);
    }

    #[test]
    fn task_list_renders_disabled_checkboxes_in_html() {
        let html = export("- [ ] open\n- [x] done", D::Html);
        assert!(
            html.contains("<li class=\"task-list-item\"><input type=\"checkbox\" disabled> open")
        );
        assert!(html.contains("<input type=\"checkbox\" disabled checked> done"));
        assert!(!html.contains("[ ]"));
    }

    /// D-97: the bare `- [ ]` ending its line is an EMPTY task item, as on
    /// GitHub — not a bullet whose text is `[ ]`. Glued text stays a bullet.
    #[test]
    fn a_bare_box_ending_its_line_is_an_empty_task_item() {
        let html = export("- [ ]\n- [x] done", D::Html);
        assert!(
            html.contains("<li class=\"task-list-item\"><input type=\"checkbox\" disabled>"),
            "{html}"
        );
        assert!(!html.contains("[ ]"), "{html}");
        let glued = export("- [ ]a", D::Html);
        assert!(glued.contains("[ ]a"), "{glued}");
        assert!(!glued.contains("task-list-item"), "{glued}");
        // The source dialects keep the author's bytes: no space grows.
        assert_eq!(export("- [ ]\n- [x] done", D::Gfm), "- [ ]\n- [x] done");
    }

    // ── Strikethrough ────────────────────────────────────────────────────────

    #[test]
    fn strike_degrades_to_del_island_in_commonmark() {
        assert_eq!(export("a ~~gone~~ b", D::CommonMark), "a <del>gone</del> b");
        // GFM keeps the tildes.
        assert_eq!(export("a ~~gone~~ b", D::Gfm), "a ~~gone~~ b");
        // HTML renders <del>.
        assert_eq!(
            export("a ~~gone~~ b", D::Html),
            "<p>a <del>gone</del> b</p>"
        );
    }

    #[test]
    fn strike_island_resolves_nested_wikilink() {
        let opts = opts_with_wikilink("id1", "p.md", "P");
        assert_eq!(
            crate::export_to_dialect("~~see [[id1]]~~", D::CommonMark, &opts),
            "<del>see [P](p.md)</del>"
        );
    }

    // ── Tables ───────────────────────────────────────────────────────────────

    #[test]
    fn table_degrades_to_html_island_in_commonmark() {
        let out = export("| a | b |\n| --- | :-: |\n| 1 | **2** |", D::CommonMark);
        assert!(out.starts_with("<table>"));
        assert!(out.contains("<th>a</th>"));
        assert!(out.contains("<th style=\"text-align: center\">b</th>"));
        assert!(out.contains("<td>1</td>"));
        assert!(out.contains("<td style=\"text-align: center\"><strong>2</strong></td>"));
        assert!(out.ends_with("</table>"));
    }

    #[test]
    fn table_renders_semantic_html() {
        let html = export("| a |\n| --- |\n| 1 |", D::Html);
        assert!(html.contains("<thead>"));
        assert!(html.contains("<tbody>"));
        assert!(html.contains("<th>a</th>"));
        assert!(html.contains("<td>1</td>"));
    }

    // ── Soft breaks ──────────────────────────────────────────────────────────

    #[test]
    fn soft_breaks_harden_in_commonmark_by_default() {
        assert_eq!(
            export("line one\nline two", D::CommonMark),
            "line one\\\nline two"
        );
        // GFM keeps them.
        assert_eq!(export("line one\nline two", D::Gfm), "line one\nline two");
        // HTML: <br>.
        assert_eq!(
            export("line one\nline two", D::Html),
            "<p>line one<br>\nline two</p>"
        );
    }

    #[test]
    fn soft_break_policy_overrides() {
        let keep = ExportOpts {
            soft_breaks: SoftBreakPolicy::Keep,
            ..ExportOpts::default()
        };
        assert_eq!(
            crate::export_to_dialect("a\nb", D::CommonMark, &keep),
            "a\nb"
        );
        let harden = ExportOpts {
            soft_breaks: SoftBreakPolicy::Harden,
            ..ExportOpts::default()
        };
        assert_eq!(crate::export_to_dialect("a\nb", D::Gfm, &harden), "a\\\nb");
    }

    #[test]
    fn existing_hard_breaks_are_not_doubled() {
        assert_eq!(
            export("two spaces  \nnext", D::CommonMark),
            "two spaces  \nnext"
        );
        assert_eq!(
            export("backslash\\\nnext", D::CommonMark),
            "backslash\\\nnext"
        );
    }

    #[test]
    fn quote_soft_breaks_harden_in_commonmark() {
        assert_eq!(export("> a\n> b", D::CommonMark), "> a\\\n> b");
    }

    // ── Images ───────────────────────────────────────────────────────────────

    #[test]
    fn image_keep_ref_is_verbatim() {
        let src = "![alt text](assets/pic.png)";
        assert_eq!(export(src, D::Gfm), src);
        assert_eq!(
            export(src, D::Html),
            "<p><img src=\"assets/pic.png\" alt=\"alt text\"></p>"
        );
    }

    #[test]
    fn image_inline_and_bundle_modes_apply_the_map() {
        let inline = ExportOpts {
            image_mode: ImageExportMode::InlineDataUri,
            image_map: vec![ImageMapping {
                src: "assets/pic.png".into(),
                replacement: "data:image/png;base64,AAAA".into(),
            }],
            ..ExportOpts::default()
        };
        assert_eq!(
            crate::export_to_dialect("![a](assets/pic.png)", D::Gfm, &inline),
            "![a](data:image/png;base64,AAAA)"
        );
        assert_eq!(
            crate::export_to_dialect("![a](assets/pic.png)", D::Html, &inline),
            "<p><img src=\"data:image/png;base64,AAAA\" alt=\"a\"></p>"
        );
        let bundle = ExportOpts {
            image_mode: ImageExportMode::BundleRelative,
            image_map: vec![ImageMapping {
                src: "pp-asset://x".into(),
                replacement: "assets/x.png".into(),
            }],
            ..ExportOpts::default()
        };
        assert_eq!(
            crate::export_to_dialect("![a](pp-asset://x)", D::Gfm, &bundle),
            "![a](assets/x.png)"
        );
        // An unmapped source keeps its reference even in inline mode.
        assert_eq!(
            crate::export_to_dialect("![a](other.png)", D::Gfm, &inline),
            "![a](other.png)"
        );
    }

    // ── Link / image titles (Copilot review: title split off destination) ───

    #[test]
    fn titled_links_and_images_are_byte_stable_in_markdown() {
        let src = "See [x](https://a.com \"Site title\") and ![a](pic.png \"shot\") and [y](b.md 'single').";
        assert_eq!(export(src, D::Gfm), src);
        assert_eq!(export(src, D::CommonMark), src);
    }

    #[test]
    fn titled_image_keeps_its_title_when_the_map_rewrites_src() {
        let inline = ExportOpts {
            image_mode: ImageExportMode::InlineDataUri,
            image_map: vec![ImageMapping {
                src: "assets/pic.png".into(),
                replacement: "data:image/png;base64,AAAA".into(),
            }],
            ..ExportOpts::default()
        };
        // The map is keyed by the BARE destination; the title survives verbatim.
        assert_eq!(
            crate::export_to_dialect("![a](assets/pic.png \"shot\")", D::Gfm, &inline),
            "![a](data:image/png;base64,AAAA \"shot\")"
        );
        assert_eq!(
            crate::export_to_dialect("![a](assets/pic.png 'shot')", D::Gfm, &inline),
            "![a](data:image/png;base64,AAAA 'shot')"
        );
    }

    #[test]
    fn titled_link_renders_clean_href_and_title_attr_in_html() {
        let html = export("[x](https://a.com \"Site title\")", D::Html);
        assert_eq!(
            html,
            "<p><a href=\"https://a.com\" title=\"Site title\">x</a></p>"
        );
        // Single-quoted titles too.
        let html = export("[x](b.md 'tip')", D::Html);
        assert_eq!(html, "<p><a href=\"b.md\" title=\"tip\">x</a></p>");
        // Title text is attribute-escaped.
        let html = export("[x](a.md \"a<b>&\")", D::Html);
        assert!(html.contains("title=\"a&lt;b&gt;&amp;\""));
    }

    #[test]
    fn titled_image_renders_clean_src_and_title_attr_in_html() {
        let html = export("![alt](pic.png \"shot\")", D::Html);
        assert_eq!(
            html,
            "<p><img src=\"pic.png\" alt=\"alt\" title=\"shot\"></p>"
        );
        // The image_map keys off the bare destination even with a title.
        let inline = ExportOpts {
            image_mode: ImageExportMode::InlineDataUri,
            image_map: vec![ImageMapping {
                src: "pic.png".into(),
                replacement: "data:image/png;base64,AAAA".into(),
            }],
            ..ExportOpts::default()
        };
        let html = crate::export_to_dialect("![alt](pic.png \"shot\")", D::Html, &inline);
        assert_eq!(
            html,
            "<p><img src=\"data:image/png;base64,AAAA\" alt=\"alt\" title=\"shot\"></p>"
        );
    }

    #[test]
    fn angle_bracket_destination_splits_from_title() {
        let html = export("[x](<a b.md> \"t\")", D::Html);
        assert_eq!(html, "<p><a href=\"a b.md\" title=\"t\">x</a></p>");
        // Byte-stable through the markdown splice.
        let src = "[x](<a b.md> \"t\")";
        assert_eq!(export(src, D::Gfm), src);
    }

    #[test]
    fn title_containing_close_paren_parses_fully() {
        let html = export("[x](a.md \"tip (really)\")", D::Html);
        assert_eq!(html, "<p><a href=\"a.md\" title=\"tip (really)\">x</a></p>");
    }

    #[test]
    fn non_commonmark_paren_text_falls_back_to_legacy_parse() {
        // Junk after the destination that isn't a quoted title: the legacy
        // first-`)` rule keeps the old (verbatim-ish) behavior.
        let html = export("[x](a b c)", D::Html);
        assert_eq!(html, "<p><a href=\"a b c\">x</a></p>");
    }

    // ── pp-block degrade contracts (#1635): each catalog kind × 3 dialects ──

    #[test]
    fn pp_checklist_exports_fallback_md_and_task_list_html() {
        let src =
            "before\n\n```pp-block type=checklist\nLaunch\n- [ ] Draft\n- [x] Book\n```\n\nafter\n";
        // Markdown targets: the fence is replaced by the fallback (the payload
        // verbatim — a title line + GFM task list); surrounding gaps splice.
        let md = "before\n\nLaunch\n- [ ] Draft\n- [x] Book\n\nafter\n";
        assert_eq!(export(src, D::Gfm), md);
        // Task markers stay literal text in CommonMark (decision 11).
        assert_eq!(export(src, D::CommonMark), md);
        // HTML: a task-list <ul> with a <strong> title lede.
        let html = export(src, D::Html);
        assert!(html.contains("<p><strong>Launch</strong></p>"));
        assert!(html.contains("<ul class=\"task-list\">"));
        assert!(html.contains(
            "<li class=\"task-list-item\"><input type=\"checkbox\" disabled> Draft</li>"
        ));
        assert!(html.contains("<input type=\"checkbox\" disabled checked> Book</li>"));
        assert!(!html.contains("pp-block"));
    }

    #[test]
    fn pp_callout_exports_blockquote_fallback_and_variant_classed_html() {
        let src = "```pp-block type=callout variant=warning\nHeads up.\n```";
        assert_eq!(export(src, D::Gfm), "> Heads up.");
        assert_eq!(export(src, D::CommonMark), "> Heads up.");
        assert_eq!(
            export(src, D::Html),
            "<blockquote class=\"callout callout-warning\">\n<p>Heads up.</p>\n</blockquote>"
        );
        // Default variant → info class; body inline marks still render.
        let html = export("```pp-block type=callout\n**bold** claim\n```", D::Html);
        assert!(html.contains("class=\"callout callout-info\""));
        assert!(html.contains("<strong>bold</strong> claim"));
    }

    #[test]
    fn pp_callout_fallback_hardens_like_an_authored_quote_in_commonmark() {
        let src = "```pp-block type=callout\nline one\nline two\n```";
        // The fallback re-enters the pipeline: quote soft breaks harden.
        assert_eq!(export(src, D::CommonMark), "> line one\\\n> line two");
        assert_eq!(export(src, D::Gfm), "> line one\n> line two");
    }

    #[test]
    fn pp_card_exports_table_fallback_and_semantic_html() {
        let src = "```pp-block type=card\nOwner: Dana\nStatus: Green\n```";
        // GFM: the small-table fallback verbatim.
        assert_eq!(
            export(src, D::Gfm),
            "|  |  |\n| --- | --- |\n| Owner | Dana |\n| Status | Green |"
        );
        // Strict CommonMark: the table fallback itself degrades to the HTML
        // island (the fallback re-enters the pipeline).
        let cm = export(src, D::CommonMark);
        assert!(cm.starts_with("<table>"));
        assert!(cm.contains("<td>Dana</td>"));
        assert!(!cm.contains('|'));
        // HTML: semantic label/value rows.
        let html = export(src, D::Html);
        assert!(html.starts_with("<table>\n<tbody>"));
        assert!(html.contains("<tr><th scope=\"row\">Owner</th><td>Dana</td></tr>"));
        assert!(html.contains("<tr><th scope=\"row\">Status</th><td>Green</td></tr>"));
        assert!(html.ends_with("</tbody>\n</table>"));
    }

    #[test]
    fn pp_schedule_exports_dated_list_fallback_and_ul_html() {
        let src = "```pp-block type=schedule\nJul 9: Kickoff\nJul 14: Design review\n```";
        let md = "- Jul 9 — Kickoff\n- Jul 14 — Design review";
        assert_eq!(export(src, D::Gfm), md);
        assert_eq!(export(src, D::CommonMark), md);
        assert_eq!(
            export(src, D::Html),
            "<ul>\n<li>Jul 9 — Kickoff</li>\n<li>Jul 14 — Design review</li>\n</ul>"
        );
    }

    #[test]
    fn pp_embed_exports_link_fallback_and_img_html() {
        let src = "```pp-block type=embed\n.assets/9f31c2ae.png\n```";
        let md = "[9f31c2ae.png](.assets/9f31c2ae.png)";
        assert_eq!(export(src, D::Gfm), md);
        assert_eq!(export(src, D::CommonMark), md);
        // Image ref → <img>, per the B1 image handling.
        assert_eq!(
            export(src, D::Html),
            "<p><img src=\".assets/9f31c2ae.png\" alt=\"9f31c2ae.png\"></p>"
        );
        // Non-image ref → a plain <a>.
        assert_eq!(
            export("```pp-block type=embed\n.assets/report.pdf\n```", D::Html),
            "<p><a href=\".assets/report.pdf\">report.pdf</a></p>"
        );
    }

    #[test]
    fn pp_embed_html_applies_the_image_map_and_mode() {
        let inline = ExportOpts {
            image_mode: ImageExportMode::InlineDataUri,
            image_map: vec![ImageMapping {
                src: ".assets/9f31c2ae.png".into(),
                replacement: "data:image/png;base64,AAAA".into(),
            }],
            ..ExportOpts::default()
        };
        let html = crate::export_to_dialect(
            "```pp-block type=embed\n.assets/9f31c2ae.png\n```",
            D::Html,
            &inline,
        );
        assert_eq!(
            html,
            "<p><img src=\"data:image/png;base64,AAAA\" alt=\"9f31c2ae.png\"></p>"
        );
    }

    #[test]
    fn pp_live_blocks_export_their_readable_line() {
        // 042 · 10.1: a live block has no static rows, so every target gets
        // the line naming where they live — never the fence.
        let src = "```pp-block type=tasks project=distribution tag=home\nErrands\n```";
        let md = "Errands\n- Tasks from Dopo Tasks · project distribution · #home";
        assert_eq!(export(src, D::Gfm), md);
        assert_eq!(
            export(src, D::Html),
            "<p><strong>Errands</strong></p>\n<ul>\n<li>Tasks from Dopo Tasks · project distribution · #home</li>\n</ul>"
        );
        let log = "```pp-block type=log date=2026-10-06\n```";
        assert_eq!(
            export(log, D::CommonMark),
            "- Entries from Sosta Log · 2026-10-06"
        );
        assert_eq!(
            export(log, D::Html),
            "<ul>\n<li>Entries from Sosta Log · 2026-10-06</li>\n</ul>"
        );
        assert!(!export(log, D::Html).contains("pp-block"));
    }

    #[test]
    fn a_live_block_title_starting_with_a_dash_is_not_a_second_row() {
        // 042 final review: the title is the fallback's FIRST line, so a
        // title like "- Errands" was also read back as a `- ` list row.
        let html = export("```pp-block type=tasks\n- Errands\n```", D::Html);
        assert_eq!(
            html,
            "<p><strong>- Errands</strong></p>\n<ul>\n<li>Tasks from Dopo Tasks</li>\n</ul>"
        );
        assert_eq!(html.matches("<li>").count(), 1);
    }

    // ── Malformed pp-blocks / unknown fences: verbatim passthrough ──────────

    #[test]
    fn unknown_fence_passes_through_verbatim_in_markdown() {
        let src = "```pp-block kind=chart\n{\"x\": 1}\n```";
        assert_eq!(export(src, D::Gfm), src);
        assert_eq!(export(src, D::CommonMark), src);
        // An unknown pp-block *type* is equally malformed → verbatim.
        let src = "```pp-block type=kanban\nx\n```";
        assert_eq!(export(src, D::Gfm), src);
        assert_eq!(export(src, D::CommonMark), src);
    }

    #[test]
    fn unknown_fence_renders_pre_in_html() {
        let html = export("```pp-block kind=chart\n{\"x\": 1}\n```", D::Html);
        assert_eq!(
            html,
            "<pre><code class=\"language-pp-block\">{&quot;x&quot;: 1}\n</code></pre>"
        );
        // Malformed payload (a card row without a colon) degrades identically.
        let html = export("```pp-block type=card\nno colon\n```", D::Html);
        assert_eq!(
            html,
            "<pre><code class=\"language-pp-block\">no colon\n</code></pre>"
        );
    }

    #[test]
    fn mermaid_fence_degrades_to_diagram_island_in_html() {
        // B4 #1672: a ```mermaid fence exports to a `<pre class="mermaid">`
        // island (mermaid.js auto-render convention) with the source escaped —
        // it renders where a mermaid runtime is present, shows source otherwise.
        let src = "```mermaid\nflowchart LR\n  A --> B\n```";
        let html = export(src, D::Html);
        assert_eq!(
            html,
            "<pre class=\"mermaid\">flowchart LR\n  A --&gt; B\n</pre>"
        );
        // Case-insensitive on the info token, and the diagram source is escaped
        // (no raw `<`/`>`/`&` leak into the island).
        let html = export("```Mermaid\nA-->B & C\n```", D::Html);
        assert_eq!(html, "<pre class=\"mermaid\">A--&gt;B &amp; C\n</pre>");
    }

    #[test]
    fn mermaid_fence_stays_verbatim_in_markdown_targets() {
        // The portable ```mermaid fence is the source of truth: markdown targets
        // (GFM + strict CommonMark) copy it byte-for-byte, so the diagram
        // round-trips and degrades to a readable code fence for any reader.
        let src = "```mermaid\nflowchart LR\n  A --> B\n```";
        assert_eq!(export(src, D::Gfm), src);
        assert_eq!(export(src, D::CommonMark), src);
    }

    // ── HTML structure ───────────────────────────────────────────────────────

    #[test]
    fn html_renders_headings_paragraphs_and_rules() {
        let html = export("## Two\n\npara\n\n---", D::Html);
        assert_eq!(html, "<h2>Two</h2>\n<p>para</p>\n<hr />");
    }

    /// 036 · R19: a setext heading exports at its level with the underline
    /// stripped — never as `<h1>Sub\n---</h1>`, which is what reading the
    /// level off the `#` prefix alone produced once `segment` knew the spelling.
    #[test]
    fn html_renders_setext_headings_at_their_level() {
        let html = export("Title\n===\n\nSub\n---\n\n---", D::Html);
        assert_eq!(html, "<h1>Title</h1>\n<h2>Sub</h2>\n<hr />");
    }

    #[test]
    fn html_renders_quote_and_code() {
        let html = export("> quoted\n> more\n\n```js\nlet x;\n```", D::Html);
        assert!(html.contains("<blockquote>\n<p>quoted<br>\nmore</p>\n</blockquote>"));
        assert!(html.contains("<pre><code class=\"language-js\">let x;\n</code></pre>"));
    }

    #[test]
    fn html_renders_nested_and_ordered_lists() {
        let html = export("- a\n  - nested\n- b", D::Html);
        assert!(html.contains("<ul>"));
        assert!(html.contains("<li>a"));
        assert!(html.contains("<li>nested</li>"));
        let html = export("2. two\n3. three", D::Html);
        assert!(html.contains("<ol start=\"2\">"));
        assert!(html.contains("<li>two</li>"));
    }

    #[test]
    fn html_renders_inline_marks_and_links() {
        let html = export("**b** *i* ***bi*** `c` [t](https://x.com)", D::Html);
        assert!(html.contains("<strong>b</strong>"));
        assert!(html.contains("<em>i</em>"));
        assert!(html.contains("<strong><em>bi</em></strong>"));
        assert!(html.contains("<code>c</code>"));
        assert!(html.contains("<a href=\"https://x.com\">t</a>"));
    }

    #[test]
    fn html_autolinks_bare_urls() {
        let html = export("see https://example.com/x.", D::Html);
        assert!(html.contains("<a href=\"https://example.com/x\">https://example.com/x</a>."));
    }

    // ── XSS safety ───────────────────────────────────────────────────────────

    #[test]
    fn raw_html_in_source_is_escaped() {
        let html = export("<script>alert(1)</script>", D::Html);
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;"));
    }

    #[test]
    fn dangerous_link_schemes_collapse_to_hash() {
        let html = export("[x](javascript:alert(1)", D::Html);
        // Unclosed paren → not a link; the real form:
        let html2 = export("[x](javascript:alert(1))", D::Html);
        assert!(!html2.contains("javascript:"));
        let _ = html;
        let html3 = export("![x](vbscript:evil)", D::Html);
        assert!(html3.contains("src=\"#\""));
        // data:image survives (the inline-image mode's own output shape).
        let html4 = export("![x](data:image/png;base64,AA)", D::Html);
        assert!(html4.contains("data:image/png;base64,AA"));
    }

    #[test]
    fn attribute_text_is_escaped() {
        let html = export("![a\"onerror=x](p.png)", D::Html);
        assert!(html.contains("alt=\"a&quot;onerror=x\""));
    }

    // ── Standalone document ──────────────────────────────────────────────────

    #[test]
    fn standalone_html_wraps_a_minimal_document() {
        let opts = ExportOpts {
            standalone: true,
            title: Some("My <Doc>".into()),
            ..ExportOpts::default()
        };
        let html = crate::export_to_dialect("hello", D::Html, &opts);
        assert!(html.starts_with("<!doctype html>"));
        assert!(html.contains("<meta charset=\"utf-8\">"));
        assert!(html.contains("<title>My &lt;Doc&gt;</title>"));
        assert!(html.contains("<body>\n<p>hello</p>\n</body>"));
        assert!(!html.contains("<script"));
        assert!(!html.contains("http-equiv"));
        // Fragment (default) has no wrapper.
        assert_eq!(export("hello", D::Html), "<p>hello</p>");
    }

    // ── Every degrade row together ───────────────────────────────────────────

    #[test]
    fn mixed_document_commonmark_degrades_each_row() {
        let opts = opts_with_wikilink("pg1", "Other.md", "Other");
        let src = "# T\n\nSoft\nbreak with ~~strike~~ and [[pg1]].\n\n- [ ] task\n\n| a |\n| - |\n| 1 |\n";
        let out = crate::export_to_dialect(src, D::CommonMark, &opts);
        assert!(out.contains("Soft\\\nbreak"));
        assert!(out.contains("<del>strike</del>"));
        assert!(out.contains("[Other](Other.md)"));
        assert!(out.contains("- [ ] task")); // literal text, untouched
        assert!(out.contains("<table>"));
    }
}
