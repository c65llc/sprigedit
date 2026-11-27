//! `pp-block` typed fenced blocks (B3, epic #1624 / #1625) — the Wiki
//! non-markdown block grammar.
//!
//! A block is encoded as a fenced code block whose info string identifies a
//! pigeonpile block plus its parameters:
//!
//! ~~~text
//! ```pp-block type=callout variant=warning
//! Ship the CSP spike before the mermaid work.
//! ```
//! ~~~
//!
//! **Grammar.** The info string is the token `pp-block` followed by
//! space-separated `key=value` pairs. `type` is required and names one of the
//! curated catalog kinds ([`PpBlockKind`]); `variant` applies to `callout`
//! only (`info` / `warning` / `success`; `warn` is accepted as an alias of
//! `warning`). Unknown *keys* are tolerated (forward compatibility); an
//! unknown `type`, an unknown callout `variant`, a bare non-`key=value`
//! token, or an unterminated fence is **malformed** — [`parse_pp_block`]
//! returns `None` and every surface renders the fence as an ordinary code
//! block, never an error. That degrade is the design's contract (spec §2):
//! a reader that doesn't understand the block still sees readable fenced
//! content.
//!
//! **Payload mini-syntax** (hand-editable in source mode — never JSON):
//!
//! | kind        | payload                                                      |
//! |-------------|--------------------------------------------------------------|
//! | `checklist` | optional leading title line, then GFM task lines             |
//! | `callout`   | plain markdown body                                          |
//! | `card`      | `Label: value` rows                                          |
//! | `schedule`  | `Date: item` rows (the date is the fixed gutter)             |
//! | `embed`     | exactly one line: a B1 asset ref (e.g. `.assets/9f31c2ae.png`)|
//! | `tasks`     | empty, or one title line; `project=` / `tag=` filter |
//! | `log`       | empty, or one title line; `date=YYYY-MM-DD` required |
//!
//! **Markdown fallback.** Every block declares its degrade target — the
//! contract the B5 dialect exporter (#1635) consumes and the insert menu
//! promises at insert time: checklist → the payload verbatim (a GFM task
//! list), callout → a blockquote, card → a small GFM table, schedule → a
//! `- date — item` list, embed → a plain link, tasks → `- Tasks from Dopo
//! Tasks[ · project p][ · #t]`, log → `- Entries from Sosta Log · <date>`
//! (042 · 10.1: a live block has no static rows, so its fallback names where
//! they live, in display names). The derived markdown rides on
//! [`PpBlock::fallback`].
//!
//! The parser lives here (with the `blocks.rs` segmenter — the grammar
//! authority crate per cross-wave decision 10); `amicus-markdown` stays
//! codec-only. Exposed over wasm (`parsePpBlock` / `ppBlockFallback`) and
//! UniFFI (`parse_pp_block` / `pp_block_fallback`) so web, macOS
//! (`WikiBlock.swift`, #1628) and the exporter all consume ONE grammar.

use serde::{Deserialize, Serialize};

/// The curated block catalog (spec §2.1) — deliberately small ("not a page
/// builder"): the five 1.0 kinds plus 042's two live kinds, each with a
/// markdown fallback.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum PpBlockKind {
    /// A titled task list with done state. Fallback: GFM task list.
    Checklist,
    /// A variant-coded (info/warning/success) aside. Fallback: blockquote.
    Callout,
    /// Label → value rows ("instrument panel"). Fallback: a small GFM table.
    Card,
    /// Dated rows. Fallback: a `- date — item` list.
    Schedule,
    /// A B1 asset reference. Fallback: a plain link.
    Embed,
    /// A live list of DopoTasks' open tasks (042 · 10.1), filtered by the
    /// block's `project` / `tag`. Fallback: a "Tasks from Dopo Tasks" line.
    Tasks,
    /// A day of SostaLog entries (042 · 10.1), read-only. Fallback: an
    /// "Entries from Sosta Log · <date>" line.
    Log,
}

/// One checklist item: its text and done state.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct PpChecklistItem {
    /// The item text (after the `- [ ] ` marker).
    pub text: String,
    /// Whether the item is checked (`- [x]` / `- [X]`).
    pub done: bool,
}

/// One `key: value` row of a `card` (label/value) or `schedule` (date/item)
/// block, split at the row's first colon.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct PpBlockRow {
    /// The label (card) / date (schedule) — the text before the first colon.
    pub label: String,
    /// The value (card) / item (schedule) — the text after the first colon.
    pub value: String,
}

/// A parsed `pp-block`: the typed payload a `WikiBlock` renderer consumes,
/// plus the block's derived markdown [fallback](PpBlock::fallback). A flat
/// record with per-kind optional fields (the crate's cross-binding
/// convention — tagged payload unions don't cross tsify/UniFFI cleanly):
/// `variant` is set for `callout`, `title`/`items` for `checklist`, `rows`
/// for `card`/`schedule`, `asset` for `embed`, and `body` carries the callout
/// body text.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct PpBlock {
    /// The block's catalog kind.
    pub kind: PpBlockKind,
    /// Canonical callout variant (`info` / `warning` / `success`); `None` for
    /// every other kind. An absent `variant=` on a callout defaults to `info`.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub variant: Option<String>,
    /// The title of a checklist, tasks and log block (its optional leading
    /// non-task line; a live block's one payload line); `None` when untitled
    /// and for every other kind.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub title: Option<String>,
    /// Checklist items (empty for every other kind).
    pub items: Vec<PpChecklistItem>,
    /// Card / schedule rows (empty for every other kind).
    pub rows: Vec<PpBlockRow>,
    /// The callout body (payload text, trimmed of blank edge lines); empty
    /// for every other kind.
    pub body: String,
    /// The embed's asset ref (e.g. `.assets/9f31c2ae.png`); `None` for every
    /// other kind.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub asset: Option<String>,
    /// The tasks block's project filter (an id, or a title slug); `None`
    /// for every other kind and for an unfiltered tasks block.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub project: Option<String>,
    /// The tasks block's tag filter, without a leading `#`.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub tag: Option<String>,
    /// The log block's day, `YYYY-MM-DD`; `None` for every other kind.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(feature = "wasm", tsify(optional))]
    pub date: Option<String>,
    /// The block's derived markdown degrade — what a dialect export (B5
    /// #1635) or a plain-markdown consumer substitutes for the fence.
    pub fallback: String,
}

/// Whether a fence info string names a `pp-block` (its first whitespace token
/// is exactly `pp-block`). This is the block's *identity* test — the
/// segmenter keys [`crate::BlockKind::PpBlock`] on it — independent of
/// whether the parameters/payload parse ([`parse_pp_block`] decides that; a
/// malformed pp-block still segments as one and then degrades to a plain
/// fence at render time).
pub(crate) fn is_pp_block_info(info: &str) -> bool {
    info.split_whitespace().next() == Some("pp-block")
}

#[cfg(test)]
fn is_pp_block_fence_line(line: &str) -> bool {
    crate::fence::opening(line).is_some_and(|open| is_pp_block_info(open.info))
}

/// The parsed info-string parameters: `type`, `variant`, and the live
/// blocks' `project` / `tag` / `date` values.
struct InfoParams {
    type_name: Option<String>,
    variant: Option<String>,
    project: Option<String>,
    tag: Option<String>,
    date: Option<String>,
}

/// Parse `key=value` pairs after the `pp-block` token. Returns `None` when a
/// token is not a `key=value` pair (malformed). Unknown keys are tolerated.
fn parse_info_params(info: &str) -> Option<InfoParams> {
    let mut tokens = info.split_whitespace();
    if tokens.next() != Some("pp-block") {
        return None;
    }
    let mut params = InfoParams {
        type_name: None,
        variant: None,
        project: None,
        tag: None,
        date: None,
    };
    for token in tokens {
        let (key, value) = token.split_once('=')?;
        if key.is_empty() || value.is_empty() {
            return None;
        }
        match key {
            "type" => params.type_name = Some(value.to_string()),
            "variant" => params.variant = Some(value.to_string()),
            "project" => params.project = Some(value.to_string()),
            "tag" => params.tag = Some(value.to_string()),
            "date" => params.date = Some(value.to_string()),
            _ => {} // unknown keys are forward-compatible noise
        }
    }
    Some(params)
}

/// Split a block source into its fence-info string and payload lines.
/// `None` unless the source is a complete fenced block (opening fence,
/// payload, closing fence) — an unterminated fence is malformed.
fn split_fence(block_source: &str) -> Option<(String, Vec<String>)> {
    let parsed = crate::fence::parse(block_source)?;
    let closing = parsed.closing_range?;
    let chars: Vec<char> = block_source.chars().collect();
    // `parse` deliberately describes the first complete fence in its input.
    // A pp-block parser is stricter: the supplied block may have only a final
    // newline after that close, never unrelated trailing source.
    let tail = &chars[closing.end as usize..];
    if tail.len() > 1 || tail.first().is_some_and(|value| *value != '\n') {
        return None;
    }
    let payload: String = chars[parsed.body_range.start as usize..parsed.body_range.end as usize]
        .iter()
        .collect();
    Some((
        parsed.info,
        payload.lines().map(ToString::to_string).collect(),
    ))
}

/// Trim leading/trailing blank lines (interior blanks are preserved).
fn trim_blank_edges(lines: &[String]) -> &[String] {
    let start = lines
        .iter()
        .position(|l| !l.trim().is_empty())
        .unwrap_or(lines.len());
    let end = lines
        .iter()
        .rposition(|l| !l.trim().is_empty())
        .map_or(start, |i| i + 1);
    &lines[start..end]
}

/// A GFM task line probe over one payload line: `- [ ] text` / `- [x] text`
/// (also `*` / `+` markers), returning `(done, text)`. Mirrors
/// [`crate::is_task_line`]'s dialect.
fn task_item(line: &str) -> Option<(bool, String)> {
    // The one probe: a bare `- [ ]` ending its line is an empty item (D-97).
    let (done, label) = crate::task_list::task_line_parts(line)?;
    Some((done, label.to_string()))
}

/// Split a `Label: value` row at its first colon; the label must be
/// non-empty after trimming. The value may be empty.
fn key_value_row(line: &str) -> Option<PpBlockRow> {
    let (label, value) = line.split_once(':')?;
    let label = label.trim();
    if label.is_empty() {
        return None;
    }
    Some(PpBlockRow {
        label: label.to_string(),
        value: value.trim().to_string(),
    })
}

/// Canonicalize a callout variant: `info` / `warning` / `success`, accepting
/// `warn` as an alias of `warning`. `None` for anything else (malformed).
fn canonical_variant(variant: &str) -> Option<&'static str> {
    match variant {
        "info" => Some("info"),
        "warning" | "warn" => Some("warning"),
        "success" => Some("success"),
        _ => None,
    }
}

/// A live block's payload (042 · 10.1): nothing, or exactly one non-blank
/// line, its title. `None` when there is more (malformed).
fn live_block_title(payload: &[String]) -> Option<Option<String>> {
    let lines: Vec<&String> = payload.iter().filter(|l| !l.trim().is_empty()).collect();
    match lines.as_slice() {
        [] => Some(None),
        [one] => Some(Some(one.trim().to_string())),
        _ => None,
    }
}

/// `line` under the block's title line, when it has one.
fn under_title(title: Option<&str>, line: String) -> String {
    match title {
        Some(title) => format!("{title}\n{line}"),
        None => line,
    }
}

/// ASCII digits only, as a number.
fn ascii_number(s: &str) -> Option<u32> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

/// A real Gregorian day spelled `YYYY-MM-DD` (leap years honoured).
fn is_day_key(s: &str) -> bool {
    let b = s.as_bytes();
    // Bytes 4 and 7 are ASCII '-', so 0..4, 5..7 and 8..10 are char boundaries.
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let (Some(year), Some(month), Some(day)) = (
        ascii_number(&s[0..4]),
        ascii_number(&s[5..7]),
        ascii_number(&s[8..10]),
    ) else {
        return false;
    };
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=days).contains(&day)
}

/// Parse one block's source as a `pp-block` fence. Returns `None` when the
/// source is not a pp-block fence OR when it is a *malformed* one (unknown
/// type, bad parameters, payload violating the kind's mini-syntax, an
/// unterminated fence) — the caller then renders an ordinary code fence,
/// never an error (the degrade contract).
pub fn parse_pp_block(block_source: &str) -> Option<PpBlock> {
    let (info, payload) = split_fence(block_source)?;
    if !is_pp_block_info(&info) {
        return None;
    }
    let params = parse_info_params(&info)?;
    let type_name = params.type_name?;
    let payload = trim_blank_edges(&payload);

    let mut block = PpBlock {
        kind: PpBlockKind::Callout,
        variant: None,
        title: None,
        items: Vec::new(),
        rows: Vec::new(),
        body: String::new(),
        asset: None,
        project: None,
        tag: None,
        date: None,
        fallback: String::new(),
    };

    match type_name.as_str() {
        "checklist" => {
            block.kind = PpBlockKind::Checklist;
            let mut lines = payload.iter().peekable();
            // Optional title: a leading non-task, non-blank line.
            if let Some(first) = lines.peek() {
                if !first.trim().is_empty() && task_item(first).is_none() {
                    block.title = Some(first.trim().to_string());
                    lines.next();
                }
            }
            for line in lines {
                if line.trim().is_empty() {
                    continue;
                }
                // Every remaining non-blank line must be a task line.
                block.items.push(match task_item(line) {
                    Some((done, text)) => PpChecklistItem { text, done },
                    None => return None,
                });
            }
            // Fallback: the payload verbatim — the title reads as a plain
            // line and the items are already a GFM task list.
            block.fallback = payload.join("\n");
        }
        "callout" => {
            block.kind = PpBlockKind::Callout;
            block.variant =
                Some(canonical_variant(params.variant.as_deref().unwrap_or("info"))?.to_string());
            block.body = payload.join("\n");
            // Fallback: a blockquote (mockup resolution 1 — "quote").
            block.fallback = payload
                .iter()
                .map(|l| {
                    if l.trim().is_empty() {
                        ">".to_string()
                    } else {
                        format!("> {l}")
                    }
                })
                .collect::<Vec<_>>()
                .join("\n");
        }
        "card" => {
            block.kind = PpBlockKind::Card;
            for line in payload {
                if line.trim().is_empty() {
                    continue;
                }
                block.rows.push(key_value_row(line)?);
            }
            // Fallback: a small GFM table (empty header cells — the rows ARE
            // the content; inventing header words would misrepresent them).
            let mut table = String::from("|  |  |\n| --- | --- |");
            for row in &block.rows {
                table.push_str(&format!("\n| {} | {} |", row.label, row.value));
            }
            block.fallback = table;
        }
        "schedule" => {
            block.kind = PpBlockKind::Schedule;
            for line in payload {
                if line.trim().is_empty() {
                    continue;
                }
                block.rows.push(key_value_row(line)?);
            }
            // Fallback: a dated list (spec §2.1 — "a list of `date — item`").
            block.fallback = block
                .rows
                .iter()
                .map(|r| format!("- {} — {}", r.label, r.value))
                .collect::<Vec<_>>()
                .join("\n");
        }
        "embed" => {
            block.kind = PpBlockKind::Embed;
            // Exactly one non-blank line: the asset ref.
            let refs: Vec<&String> = payload.iter().filter(|l| !l.trim().is_empty()).collect();
            let [asset] = refs.as_slice() else {
                return None;
            };
            let asset = asset.trim().to_string();
            // Fallback: a plain link (mockup resolution 1 — "link"), named by
            // the ref's file name.
            let name = asset.rsplit('/').next().unwrap_or(&asset).to_string();
            block.fallback = format!("[{name}]({asset})");
            block.asset = Some(asset);
        }
        "tasks" => {
            block.kind = PpBlockKind::Tasks;
            block.title = live_block_title(payload)?;
            let tag = match params.tag {
                Some(raw) => {
                    let tag = raw.trim_start_matches('#');
                    if tag.is_empty() {
                        return None;
                    }
                    Some(tag.to_string())
                }
                None => None,
            };
            let mut line = String::from("- Tasks from Dopo Tasks");
            if let Some(project) = &params.project {
                line.push_str(&format!(" · project {project}"));
            }
            if let Some(tag) = &tag {
                line.push_str(&format!(" · #{tag}"));
            }
            block.fallback = under_title(block.title.as_deref(), line);
            block.project = params.project;
            block.tag = tag;
        }
        "log" => {
            block.kind = PpBlockKind::Log;
            let date = params.date.filter(|d| is_day_key(d))?;
            block.title = live_block_title(payload)?;
            block.fallback = under_title(
                block.title.as_deref(),
                format!("- Entries from Sosta Log · {date}"),
            );
            block.date = Some(date);
        }
        _ => return None, // unknown type — degrade to a plain code fence
    }

    Some(block)
}

/// The markdown degrade for a `pp-block` source — [`parse_pp_block`]'s
/// `fallback`, or `None` when the source is not a well-formed pp-block (the
/// exporter then keeps the fence verbatim, which is already valid markdown).
pub fn pp_block_fallback(block_source: &str) -> Option<String> {
    parse_pp_block(block_source).map(|b| b.fallback)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(src: &str) -> Option<PpBlock> {
        parse_pp_block(src)
    }

    // ── grammar ──────────────────────────────────────────────────────────

    #[test]
    fn callout_parses_type_and_variant() {
        let b = parse("```pp-block type=callout variant=warning\nHeads up.\n```").unwrap();
        assert_eq!(b.kind, PpBlockKind::Callout);
        assert_eq!(b.variant.as_deref(), Some("warning"));
        assert_eq!(b.body, "Heads up.");
        assert_eq!(b.fallback, "> Heads up.");
    }

    #[test]
    fn callout_variant_defaults_to_info_and_warn_aliases_warning() {
        let b = parse("```pp-block type=callout\nx\n```").unwrap();
        assert_eq!(b.variant.as_deref(), Some("info"));
        let w = parse("```pp-block type=callout variant=warn\nx\n```").unwrap();
        assert_eq!(w.variant.as_deref(), Some("warning"));
    }

    #[test]
    fn multiline_callout_quotes_every_line() {
        let b = parse("```pp-block type=callout variant=success\na\n\nb\n```").unwrap();
        assert_eq!(b.body, "a\n\nb");
        assert_eq!(b.fallback, "> a\n>\n> b");
    }

    #[test]
    fn tilde_fences_and_unknown_keys_are_tolerated() {
        let b = parse("~~~pp-block type=callout variant=info future=yes\nx\n~~~").unwrap();
        assert_eq!(b.kind, PpBlockKind::Callout);
    }

    // ── checklist ────────────────────────────────────────────────────────

    #[test]
    fn checklist_with_title_and_items() {
        let src = "```pp-block type=checklist\nLaunch list\n- [ ] Draft the brief\n- [x] Book the room\n```";
        let b = parse(src).unwrap();
        assert_eq!(b.kind, PpBlockKind::Checklist);
        assert_eq!(b.title.as_deref(), Some("Launch list"));
        assert_eq!(
            b.items,
            vec![
                PpChecklistItem {
                    text: "Draft the brief".into(),
                    done: false
                },
                PpChecklistItem {
                    text: "Book the room".into(),
                    done: true
                },
            ]
        );
        // Fallback = the payload verbatim (title line + GFM task list).
        assert_eq!(
            b.fallback,
            "Launch list\n- [ ] Draft the brief\n- [x] Book the room"
        );
    }

    #[test]
    fn untitled_checklist_and_non_task_line_is_malformed() {
        let b = parse("```pp-block type=checklist\n- [ ] only item\n```").unwrap();
        assert_eq!(b.title, None);
        assert_eq!(b.items.len(), 1);
        // A stray prose line AFTER the items is not a task line → malformed.
        assert!(parse("```pp-block type=checklist\n- [ ] a\nprose\n```").is_none());
    }

    // ── card / schedule ──────────────────────────────────────────────────

    #[test]
    fn card_rows_split_on_first_colon() {
        let b = parse("```pp-block type=card\nOwner: Dana\nRepo: amicus: platform\n```").unwrap();
        assert_eq!(b.kind, PpBlockKind::Card);
        assert_eq!(
            b.rows,
            vec![
                PpBlockRow {
                    label: "Owner".into(),
                    value: "Dana".into()
                },
                PpBlockRow {
                    label: "Repo".into(),
                    value: "amicus: platform".into()
                },
            ]
        );
        assert_eq!(
            b.fallback,
            "|  |  |\n| --- | --- |\n| Owner | Dana |\n| Repo | amicus: platform |"
        );
    }

    #[test]
    fn schedule_rows_and_dated_list_fallback() {
        let b =
            parse("```pp-block type=schedule\nJul 9: Kickoff\nJul 14: Design review\n```").unwrap();
        assert_eq!(b.kind, PpBlockKind::Schedule);
        assert_eq!(b.rows.len(), 2);
        assert_eq!(b.fallback, "- Jul 9 — Kickoff\n- Jul 14 — Design review");
    }

    #[test]
    fn card_row_without_colon_is_malformed() {
        assert!(parse("```pp-block type=card\nno colon here\n```").is_none());
        assert!(parse("```pp-block type=schedule\n: valueless label\n```").is_none());
    }

    // ── embed ────────────────────────────────────────────────────────────

    #[test]
    fn embed_takes_one_asset_ref_and_links_in_fallback() {
        let b = parse("```pp-block type=embed\n.assets/9f31c2ae.png\n```").unwrap();
        assert_eq!(b.kind, PpBlockKind::Embed);
        assert_eq!(b.asset.as_deref(), Some(".assets/9f31c2ae.png"));
        assert_eq!(b.fallback, "[9f31c2ae.png](.assets/9f31c2ae.png)");
    }

    #[test]
    fn embed_with_zero_or_two_refs_is_malformed() {
        assert!(parse("```pp-block type=embed\n```").is_none());
        assert!(parse("```pp-block type=embed\na.png\nb.png\n```").is_none());
    }

    // ── malformed-fence tolerance ────────────────────────────────────────

    #[test]
    fn malformed_pp_blocks_parse_as_none_never_error() {
        // No type.
        assert!(parse("```pp-block\nx\n```").is_none());
        // Unknown type.
        assert!(parse("```pp-block type=kanban\nx\n```").is_none());
        // Unknown callout variant.
        assert!(parse("```pp-block type=callout variant=loud\nx\n```").is_none());
        // A bare non-key=value token.
        assert!(parse("```pp-block callout\nx\n```").is_none());
        // Unterminated fence (runs to EOF).
        assert!(parse("```pp-block type=callout\nx").is_none());
        // A different marker or a shorter run cannot close the opening fence.
        assert!(parse("```pp-block type=callout\nx\n~~~").is_none());
        assert!(parse("````pp-block type=callout\nx\n```").is_none());
        // Four leading spaces are indented code, not a fenced pp-block.
        assert!(parse("    ```pp-block type=callout\nx\n```").is_none());
        // Not a pp-block at all.
        assert!(parse("```rust\nlet x = 1;\n```").is_none());
        assert!(parse("plain prose").is_none());
    }

    #[test]
    fn identity_probe_matches_only_the_exact_token() {
        assert!(is_pp_block_fence_line("```pp-block type=callout"));
        assert!(is_pp_block_fence_line("~~~pp-block"));
        assert!(!is_pp_block_fence_line("```pp-blocked"));
        assert!(!is_pp_block_fence_line("```rust"));
        assert!(!is_pp_block_fence_line("prose"));
    }

    #[test]
    fn fallback_helper_mirrors_parse() {
        assert_eq!(
            pp_block_fallback("```pp-block type=callout\nx\n```").as_deref(),
            Some("> x")
        );
        assert!(pp_block_fallback("```rust\nx\n```").is_none());
    }

    // ── live blocks (042 · 10.1) ─────────────────────────────────────────

    #[test]
    fn tasks_block_takes_project_and_tag_filters() {
        let b = parse("```pp-block type=tasks project=distribution tag=#home\n```").unwrap();
        assert_eq!(b.kind, PpBlockKind::Tasks);
        assert_eq!(b.project.as_deref(), Some("distribution"));
        assert_eq!(b.tag.as_deref(), Some("home"), "the leading # is dropped");
        assert_eq!(b.title, None);
        assert_eq!(b.date, None);
        assert_eq!(
            b.fallback,
            "- Tasks from Dopo Tasks · project distribution · #home"
        );
    }

    #[test]
    fn tasks_block_title_is_its_one_payload_line() {
        let b = parse("```pp-block type=tasks\n\nErrands\n\n```").unwrap();
        assert_eq!(b.title.as_deref(), Some("Errands"));
        assert_eq!(b.fallback, "Errands\n- Tasks from Dopo Tasks");
        assert!(
            parse("```pp-block type=tasks\nA\nB\n```").is_none(),
            "two payload lines are malformed"
        );
        assert!(
            parse("```pp-block type=tasks tag=#\n```").is_none(),
            "an empty tag is malformed"
        );
    }

    #[test]
    fn log_block_requires_a_real_day() {
        let b = parse("```pp-block type=log date=2026-10-06\n```").unwrap();
        assert_eq!(b.kind, PpBlockKind::Log);
        assert_eq!(b.date.as_deref(), Some("2026-10-06"));
        assert_eq!(b.fallback, "- Entries from Sosta Log · 2026-10-06");
        let leap = parse("```pp-block type=log date=2024-02-29\nLeap day\n```").unwrap();
        assert_eq!(leap.title.as_deref(), Some("Leap day"));
        assert_eq!(
            leap.fallback,
            "Leap day\n- Entries from Sosta Log · 2024-02-29"
        );
        for bad in [
            "```pp-block type=log\n```",
            "```pp-block type=log date=2026-02-29\n```",
            "```pp-block type=log date=2026-13-01\n```",
            "```pp-block type=log date=2026-10-6\n```",
            "```pp-block type=log date=２０２６-10-06\n```",
        ] {
            assert!(parse(bad).is_none(), "{bad:?} must degrade to a code fence");
        }
    }

    #[test]
    fn live_keys_on_other_kinds_stay_tolerated_noise() {
        let b = parse("```pp-block type=callout project=x date=2026-10-06\nNote.\n```").unwrap();
        assert_eq!(b.kind, PpBlockKind::Callout);
        assert_eq!((b.project, b.tag, b.date), (None, None, None));
    }
}
