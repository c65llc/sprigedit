//! GFM pipe-table model for Visual / Rich mode (#722) — the single shared
//! source of truth for parse, canonical serialization, and the pure structural
//! edit operations the table widget / block view applies. This crate replaces
//! the two hand-kept-in-lockstep copies that used to live next to each surface
//! (a TypeScript `gfm-table.ts`, #564, and the Apple app's
//! `GfmTable.swift`, #537) — ADR 0017 decision 3:
//! this pure structural logic belongs in the editor crate, bridged to web via
//! wasm and to Apple/Android via UniFFI, exactly like `segment` / `highlight`.
//!
//! ## Dialect
//!
//! Splitting follows markdown-it (the suite's renderer): a `|` is a cell
//! boundary unless the character immediately before it is a backslash — there
//! is no pair-wise escape analysis, so `\|` is always a literal pipe, even
//! inside code spans. The delimiter row must have exactly as many cells as the
//! header (GFM strictness); body rows are padded with empty cells or truncated
//! to the header's width, which is also what GFM renders (overflow cells are
//! invisible).
//!
//! ## Canonical serialization
//!
//! [`serialize`] emits exactly one canonical form per model, so
//! `parse ∘ serialize` is the identity on models and `serialize ∘ parse` is the
//! identity on canonical sources:
//!
//!   - every row gets leading + trailing pipes: `| a | b |`;
//!   - one space of padding inside each pipe, then cells in a column are padded
//!     with spaces to the column's display width (wide CJK/emoji code points
//!     count 2, combining marks 0) so the pipes line up; `left`/`none` columns
//!     pad right, `right` pads left, `center` splits the padding;
//!   - the delimiter cell stretches to the column width with a minimum of three
//!     characters: `---`, `:--`, `--:`, `:-:` grown as `----`, `:---`, `---:`,
//!     `:--:`;
//!   - literal pipes in cell text are escaped as `\|`; all other backslash
//!     escapes are cell *content* and pass through verbatim;
//!   - cell text is single-line and trimmed (GFM itself trims cell content, so
//!     leading/trailing spaces are not representable).
//!
//! An untouched table is never rewritten — canonicalization happens only when
//! an edit goes through this model.
//!
//! ## Offsets / units
//! The model carries plain `String` cells; the structural ops take/return whole
//! tables. There are no character offsets here — the surface parses a block's
//! source, mutates the model, and serializes it back over the block's range.

use serde::{Deserialize, Serialize};

/// Per-column alignment, from the delimiter row's colons.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum TableAlign {
    /// No alignment colon (`---`).
    None,
    /// Left-aligned (`:--`).
    Left,
    /// Centered (`:-:`).
    Center,
    /// Right-aligned (`--:`).
    Right,
}

/// A parsed GFM table: a rectangular grid whose row 0 is the header.
///
/// `align.len()` is the column count; every row in `cells` has `align.len()`
/// cells. Cell text is trimmed, single-line, with `\|` decoded to `|` (other
/// backslash escapes stay verbatim — they are inline-markdown content).
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct GfmTable {
    /// Per-column alignment; `align.len()` is the column count.
    pub align: Vec<TableAlign>,
    /// Grid rows — `cells[0]` is the header; every row has `align.len()` cells.
    pub cells: Vec<Vec<String>>,
}

// MARK: Cell text helpers

/// Decode the table-layer pipe escape: `\|` → `|` (other escapes verbatim).
fn decode_cell(raw: &str) -> String {
    raw.replace("\\|", "|")
}

/// Escape literal pipes so they survive row splitting: `|` → `\|`.
fn escape_cell(text: &str) -> String {
    text.replace('|', "\\|")
}

/// Collapse a cell edit to trimmed single-line text (cells cannot hold
/// newlines): runs of `\n` / `\r` / `\t` become one space, then trim. Public so
/// a surface can normalize an in-flight cell edit the same way [`set_cell`] will
/// (e.g. to detect a no-op edit before committing).
pub fn normalize_cell_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_run = false;
    for ch in text.chars() {
        if matches!(ch, '\n' | '\r' | '\t') {
            if !in_run {
                out.push(' ');
                in_run = true;
            }
        } else {
            out.push(ch);
            in_run = false;
        }
    }
    out.trim().to_string()
}

// MARK: Row splitting

/// Split one table line into trimmed, decoded cells, or `None` when the line
/// cannot be a table row. markdown-it semantics: a pipe is a boundary unless the
/// char immediately before it is a backslash; outer pipes are dropped; a line
/// indented four or more spaces (or a tab) is a code block, not a row.
fn split_row(line: &str) -> Option<Vec<String>> {
    if line.starts_with("    ") || line.starts_with('\t') {
        return None;
    }
    let s = line.trim();
    if !s.contains('|') {
        return None;
    }
    let chars: Vec<char> = s.chars().collect();
    let mut cells: Vec<String> = Vec::new();
    let mut current = String::new();
    for i in 0..chars.len() {
        let ch = chars[i];
        if ch == '|' && (i == 0 || chars[i - 1] != '\\') {
            cells.push(current);
            current = String::new();
        } else {
            current.push(ch);
        }
    }
    cells.push(current);
    // Outer pipes contribute empty first/last fragments — drop them. The
    // trailing check mirrors the loop: a final `|` preceded by a backslash was
    // content.
    if s.starts_with('|') && !cells.is_empty() {
        cells.remove(0);
    }
    if s.ends_with('|') && (chars.len() < 2 || chars[chars.len() - 2] != '\\') && !cells.is_empty()
    {
        cells.pop();
    }
    Some(cells.iter().map(|c| decode_cell(c.trim())).collect())
}

/// Pad with empty cells / truncate so the row has exactly `width` cells.
fn fit_width(cells: Vec<String>, width: usize) -> Vec<String> {
    let mut out: Vec<String> = cells.into_iter().take(width).collect();
    while out.len() < width {
        out.push(String::new());
    }
    out
}

/// `^:?-+:?$` — optional colons around at least one dash.
fn is_delimiter_cell(cell: &str) -> bool {
    let mut body = cell;
    body = body.strip_prefix(':').unwrap_or(body);
    body = body.strip_suffix(':').unwrap_or(body);
    !body.is_empty() && body.chars().all(|c| c == '-')
}

fn align_of(cell: &str) -> TableAlign {
    let left = cell.starts_with(':');
    let right = cell.ends_with(':');
    match (left, right) {
        (true, true) => TableAlign::Center,
        (true, false) => TableAlign::Left,
        (false, true) => TableAlign::Right,
        (false, false) => TableAlign::None,
    }
}

// MARK: Parse

/// Parse `source` (one block, no surrounding blank lines) as a GFM pipe table.
/// Returns `None` when it isn't one: fewer than two lines, a delimiter row whose
/// cell count differs from the header's, a non-delimiter second line, or any
/// line that can't be a row (no pipe, code-block indentation, blank).
pub fn parse(source: &str) -> Option<GfmTable> {
    let lines: Vec<&str> = source.split('\n').collect();
    if lines.len() < 2 {
        return None;
    }
    let header = split_row(lines[0])?;
    if header.is_empty() {
        return None;
    }
    let delimiter = split_row(lines[1])?;
    if delimiter.len() != header.len() {
        return None;
    }
    if !delimiter.iter().all(|c| is_delimiter_cell(c)) {
        return None;
    }
    let align: Vec<TableAlign> = delimiter.iter().map(|c| align_of(c)).collect();
    let width = header.len();
    let mut cells: Vec<Vec<String>> = vec![header];
    for line in &lines[2..] {
        let row = split_row(line)?;
        cells.push(fit_width(row, width));
    }
    Some(GfmTable { align, cells })
}

// MARK: Display width (the cosmetic half of the canonical form)

// East-Asian wide/fullwidth ranges and emoji count 2 columns, combining marks
// 0, everything else 1. Mirrors wcwidth closely enough for monospace alignment;
// correctness of the table never depends on it.
fn is_wide_code_point(cp: u32) -> bool {
    (0x1100..=0x115F).contains(&cp) // Hangul Jamo
        || ((0x2E80..=0xA4CF).contains(&cp) && cp != 0x303F) // CJK … Yi
        || (0xAC00..=0xD7A3).contains(&cp) // Hangul syllables
        || (0xF900..=0xFAFF).contains(&cp) // CJK compatibility ideographs
        || (0xFE30..=0xFE4F).contains(&cp) // CJK compatibility forms
        || (0xFF00..=0xFF60).contains(&cp) // Fullwidth forms
        || (0xFFE0..=0xFFE6).contains(&cp)
        || (0x1F300..=0x1FAFF).contains(&cp) // emoji & pictographs
        || (0x20000..=0x3FFFD).contains(&cp) // CJK extensions
}

fn is_combining(cp: u32) -> bool {
    (0x0300..=0x036F).contains(&cp) || (0x20D0..=0x20FF).contains(&cp)
}

/// Terminal-style display width of `text` (wide = 2, combining = 0, else 1).
pub fn display_width(text: &str) -> u32 {
    let mut width = 0u32;
    for ch in text.chars() {
        let cp = ch as u32;
        if is_combining(cp) {
            continue;
        }
        width += if is_wide_code_point(cp) { 2 } else { 1 };
    }
    width
}

// MARK: Serialize

fn pad_cell(text: &str, width: u32, align: TableAlign) -> String {
    let gap = width.saturating_sub(display_width(text)) as usize;
    match align {
        TableAlign::Right => " ".repeat(gap) + text,
        TableAlign::Center => {
            let left = gap / 2;
            " ".repeat(left) + text + &" ".repeat(gap - left)
        }
        _ => text.to_string() + &" ".repeat(gap),
    }
}

fn delimiter_cell(align: TableAlign, width: u32) -> String {
    let w = width as usize;
    match align {
        TableAlign::Left => ":".to_string() + &"-".repeat(w - 1),
        TableAlign::Right => "-".repeat(w - 1) + ":",
        TableAlign::Center => ":".to_string() + &"-".repeat(w - 2) + ":",
        TableAlign::None => "-".repeat(w),
    }
}

/// Serialize a table to the canonical GFM source documented in the module
/// header. Cell text is normalized (trimmed, single-line) defensively so
/// `parse(serialize(t))` always equals the normalized `t`.
pub fn serialize(table: &GfmTable) -> String {
    let escaped: Vec<Vec<String>> = table
        .cells
        .iter()
        .map(|row| {
            row.iter()
                .map(|cell| escape_cell(&normalize_cell_text(cell)))
                .collect()
        })
        .collect();
    let cols = table.align.len();
    let widths: Vec<u32> = (0..cols)
        .map(|c| {
            escaped
                .iter()
                .map(|row| display_width(row.get(c).map(String::as_str).unwrap_or("")))
                .chain(std::iter::once(3))
                .max()
                .unwrap_or(3)
        })
        .collect();
    let line = |cells: &[String]| -> String { format!("| {} |", cells.join(" | ")) };
    let rows: Vec<String> = escaped
        .iter()
        .map(|row| {
            let padded: Vec<String> = row
                .iter()
                .enumerate()
                .map(|(c, cell)| pad_cell(cell, widths[c], table.align[c]))
                .collect();
            line(&padded)
        })
        .collect();
    let delim_cells: Vec<String> = table
        .align
        .iter()
        .enumerate()
        .map(|(c, &a)| delimiter_cell(a, widths[c]))
        .collect();
    let delimiter = line(&delim_cells);
    let mut out: Vec<String> = Vec::with_capacity(rows.len() + 1);
    out.push(rows[0].clone());
    out.push(delimiter);
    out.extend_from_slice(&rows[1..]);
    out.join("\n")
}

// MARK: Structural edits (pure — `None` when out of range)

/// In-range grid coordinates check (row includes the header at 0).
fn in_grid(table: &GfmTable, row: i32, col: i32) -> bool {
    row >= 0 && (row as usize) < table.cells.len() && col >= 0 && (col as usize) < table.align.len()
}

/// Replace one cell's text (normalized). `None` when out of range.
pub fn set_cell(table: &GfmTable, row: i32, col: i32, text: &str) -> Option<GfmTable> {
    if !in_grid(table, row, col) {
        return None;
    }
    let (row, col) = (row as usize, col as usize);
    let mut cells = table.cells.clone();
    cells[row][col] = normalize_cell_text(text);
    Some(GfmTable {
        align: table.align.clone(),
        cells,
    })
}

/// Insert an empty body row so it lands at grid index `index` (1 ≤ index ≤ row
/// count — the header at 0 cannot be displaced). `None` when out of range.
pub fn insert_row(table: &GfmTable, index: i32) -> Option<GfmTable> {
    if index < 1 || index > table.cells.len() as i32 {
        return None;
    }
    let mut cells = table.cells.clone();
    let blank: Vec<String> = table.align.iter().map(|_| String::new()).collect();
    cells.insert(index as usize, blank);
    Some(GfmTable {
        align: table.align.clone(),
        cells,
    })
}

/// Delete the body row at grid index `index` (the header is not deletable).
pub fn delete_row(table: &GfmTable, index: i32) -> Option<GfmTable> {
    if index < 1 || index >= table.cells.len() as i32 {
        return None;
    }
    let mut cells = table.cells.clone();
    cells.remove(index as usize);
    Some(GfmTable {
        align: table.align.clone(),
        cells,
    })
}

/// Insert an empty, unaligned column at `index` (0 ≤ index ≤ column count).
pub fn insert_column(table: &GfmTable, index: i32) -> Option<GfmTable> {
    if index < 0 || index > table.align.len() as i32 {
        return None;
    }
    let index = index as usize;
    let mut align = table.align.clone();
    align.insert(index, TableAlign::None);
    let cells: Vec<Vec<String>> = table
        .cells
        .iter()
        .map(|row| {
            let mut r = row.clone();
            r.insert(index, String::new());
            r
        })
        .collect();
    Some(GfmTable { align, cells })
}

/// Delete the column at `index`. `None` when out of range or it's the last one.
pub fn delete_column(table: &GfmTable, index: i32) -> Option<GfmTable> {
    if table.align.len() <= 1 || index < 0 || index >= table.align.len() as i32 {
        return None;
    }
    let index = index as usize;
    let mut align = table.align.clone();
    align.remove(index);
    let cells: Vec<Vec<String>> = table
        .cells
        .iter()
        .map(|row| {
            let mut r = row.clone();
            r.remove(index);
            r
        })
        .collect();
    Some(GfmTable { align, cells })
}

/// Set one column's alignment (the divider row's colons). `None` out of range.
pub fn set_column_align(table: &GfmTable, index: i32, align: TableAlign) -> Option<GfmTable> {
    if index < 0 || index >= table.align.len() as i32 {
        return None;
    }
    let mut new_align = table.align.clone();
    new_align[index as usize] = align;
    Some(GfmTable {
        align: new_align,
        cells: table.cells.clone(),
    })
}

/// Move a list element from index `from` to index `to` (both in range).
fn move_item<T: Clone>(items: &[T], from: usize, to: usize) -> Vec<T> {
    let mut out: Vec<T> = items.to_vec();
    let item = out.remove(from);
    out.insert(to, item);
    out
}

/// Move the body row at grid index `from` so it lands at grid index `to`
/// (drag-reorder: one body line moves). The header at 0 never moves. `None`
/// when either index is out of the body range; the identity move returns the
/// table unchanged.
pub fn move_row(table: &GfmTable, from: i32, to: i32) -> Option<GfmTable> {
    let rows = table.cells.len() as i32;
    if from < 1 || from >= rows || to < 1 || to >= rows {
        return None;
    }
    if from == to {
        return Some(table.clone());
    }
    Some(GfmTable {
        align: table.align.clone(),
        cells: move_item(&table.cells, from as usize, to as usize),
    })
}

/// Move the column at `from` so it lands at `to` (drag-reorder: swap that index
/// across every row, including the header and the divider's alignment). `None`
/// when either index is out of range; the identity move returns the table
/// unchanged.
pub fn move_column(table: &GfmTable, from: i32, to: i32) -> Option<GfmTable> {
    let cols = table.align.len() as i32;
    if from < 0 || from >= cols || to < 0 || to >= cols {
        return None;
    }
    if from == to {
        return Some(table.clone());
    }
    let (from, to) = (from as usize, to as usize);
    Some(GfmTable {
        align: move_item(&table.align, from, to),
        cells: table
            .cells
            .iter()
            .map(|row| move_item(row, from, to))
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(source: &str) -> GfmTable {
        parse(source).expect("expected a valid table")
    }

    fn cells(rows: &[&[&str]]) -> Vec<Vec<String>> {
        rows.iter()
            .map(|r| r.iter().map(|s| s.to_string()).collect())
            .collect()
    }

    // ---- parse ----

    #[test]
    fn parses_a_basic_two_column_table() {
        let t = parsed("| a | b |\n| --- | --- |\n| c | d |");
        assert_eq!(t.align, vec![TableAlign::None, TableAlign::None]);
        assert_eq!(t.cells, cells(&[&["a", "b"], &["c", "d"]]));
    }

    #[test]
    fn parses_without_outer_pipes() {
        let t = parsed("a | b\n--- | ---\nc | d");
        assert_eq!(t.cells, cells(&[&["a", "b"], &["c", "d"]]));
    }

    #[test]
    fn reads_alignment_colons_from_the_delimiter_row() {
        let t = parsed("| a | b | c | d |\n| :-- | :-: | --: | --- |\n| 1 | 2 | 3 | 4 |");
        assert_eq!(
            t.align,
            vec![
                TableAlign::Left,
                TableAlign::Center,
                TableAlign::Right,
                TableAlign::None
            ]
        );
    }

    #[test]
    fn accepts_minimal_delimiters() {
        let t = parsed("| a | b |\n| - | :-: |");
        assert_eq!(t.align, vec![TableAlign::None, TableAlign::Center]);
        assert_eq!(t.cells, cells(&[&["a", "b"]]));
    }

    #[test]
    fn parses_a_header_only_table() {
        let t = parsed("| a |\n| --- |");
        assert_eq!(t.cells, cells(&[&["a"]]));
    }

    #[test]
    fn pads_short_rows_and_truncates_overflow() {
        let t = parsed("| a | b | c |\n| - | - | - |\n| 1 |\n| 1 | 2 | 3 | 4 |");
        assert_eq!(t.cells[1], vec!["1", "", ""]);
        assert_eq!(t.cells[2], vec!["1", "2", "3"]);
    }

    #[test]
    fn keeps_empty_cells_empty() {
        let t = parsed("| a |  | c |\n| - | - | - |\n|  | x |  |");
        assert_eq!(t.cells[0], vec!["a", "", "c"]);
        assert_eq!(t.cells[1], vec!["", "x", ""]);
    }

    #[test]
    fn decodes_escaped_pipes_into_cell_text() {
        let t = parsed("| a \\| b | c |\n| --- | --- |\n| \\| | \\|\\| |");
        assert_eq!(t.cells[0][0], "a | b");
        assert_eq!(t.cells[1], vec!["|", "||"]);
    }

    #[test]
    fn treats_a_pipe_after_double_backslash_as_escaped() {
        // markdown-it has no pair-wise escape analysis: `\\|` is backslash +
        // literal pipe, so the header is a single cell.
        let t = parsed("| a\\\\| b |\n| --- |");
        assert_eq!(t.cells[0], vec!["a\\| b"]);
    }

    #[test]
    fn keeps_non_pipe_backslash_escapes_verbatim() {
        let t = parsed("| \\*x\\* |\n| --- |");
        assert_eq!(t.cells[0][0], "\\*x\\*");
    }

    #[test]
    fn preserves_inline_formatting_inside_cells_as_raw_text() {
        let t = parsed("| **bold** | [link](x) |\n| --- | --- |\n| `co|de` | _it_ |");
        assert_eq!(t.cells[0], vec!["**bold**", "[link](x)"]);
        assert_eq!(t.cells[1], vec!["`co", "de`"]);
    }

    #[test]
    fn allows_up_to_three_leading_spaces_rejects_four() {
        assert!(parse("   | a |\n   | - |").is_some());
        assert!(parse("    | a |\n    | - |").is_none());
        assert!(parse("\t| a |\n\t| - |").is_none());
    }

    #[test]
    fn rejects_non_tables() {
        let bad = [
            "just a paragraph",
            "| a | b |",
            "a b\n--- ---",
            "| a | b |\n| --- |",
            "| a |\n| -x- |",
            "| a |\n| : |",
            "| a |\n| - |\n\n| b |",
            "| a |\n| - |\nno pipes here",
            "|\n|",
        ];
        for src in bad {
            assert!(parse(src).is_none(), "expected None for {src:?}");
        }
    }

    // ---- display width ----

    #[test]
    fn display_width_counts() {
        assert_eq!(display_width("abc"), 3);
        assert_eq!(display_width("日本"), 4);
        assert_eq!(display_width("🙂"), 2);
        assert_eq!(display_width("a日"), 3);
        // Combining sequence (not precomposed): 'e' (1) + U+0301 combining acute
        // (0) — exercises the `is_combining` skip in display_width.
        assert_eq!(display_width("e\u{0301}"), 1);
        assert_eq!(display_width("é"), 1); // precomposed U+00E9 stays width 1
    }

    // ---- serialize ----

    #[test]
    fn serialize_emits_outer_pipes_and_aligned_columns() {
        let t = parsed("a|b\n-|-\nlong|x");
        assert_eq!(
            serialize(&t),
            "| a    | b   |\n| ---- | --- |\n| long | x   |"
        );
    }

    #[test]
    fn serialize_stretches_delimiter_cells() {
        let t = parsed("| left | center | right |\n| :- | :-: | -: |");
        assert_eq!(
            serialize(&t),
            "| left | center | right |\n| :--- | :----: | ----: |"
        );
    }

    #[test]
    fn serialize_pads_per_alignment() {
        let t = parsed("| aaaaa | bbbbb | ccccc |\n| :-: | -: | :- |\n| x | y | z |");
        assert_eq!(
            serialize(&t),
            "| aaaaa | bbbbb | ccccc |\n| :---: | ----: | :---- |\n|   x   |     y | z     |"
        );
    }

    #[test]
    fn serialize_minimum_width_three() {
        let t = parsed("| a |\n| - |");
        assert_eq!(serialize(&t), "| a   |\n| --- |");
    }

    #[test]
    fn serialize_re_escapes_literal_pipes() {
        let t = GfmTable {
            align: vec![TableAlign::None],
            cells: cells(&[&["a | b"]]),
        };
        assert_eq!(serialize(&t), "| a \\| b |\n| ------ |");
    }

    #[test]
    fn serialize_pads_to_display_width() {
        let t = parsed("| 日本語 | x |\n| --- | --- |\n| a | b |");
        assert_eq!(
            serialize(&t),
            "| 日本語 | x   |\n| ------ | --- |\n| a      | b   |"
        );
    }

    #[test]
    fn serialize_normalizes_untrimmed_multiline_text() {
        let t = GfmTable {
            align: vec![TableAlign::None],
            cells: cells(&[&[" a\nb "]]),
        };
        assert_eq!(serialize(&t), "| a b |\n| --- |");
    }

    // ---- round-trips ----

    const CANONICAL: &[&str] = &[
        "| a   | b   |\n| --- | --- |\n| c   | d   |",
        "| a   |\n| --- |",
        "| x   |   y |\n| :-- | --: |\n|     |   z |",
        "| a \\| b | c   |\n| ------ | --- |",
        "| **bold** | `code` |\n| -------- | ------ |\n| _it_     | [l](u) |",
        "| 日本語 | は  |\n| -----: | --- |\n|      a | b   |",
        "| 🙂  | é   |\n| --- | --- |",
    ];

    #[test]
    fn serialize_after_parse_is_identity_on_canonical_source() {
        for src in CANONICAL {
            assert_eq!(&serialize(&parsed(src)), src, "canonical {src:?}");
        }
    }

    const MESSY: &[&str] = &[
        "| a | b |\n| --- | --- |\n| c | d |",
        "a|b\n-|-\nc|d",
        "|a|b|\n|:-:|--:|\n|c|",
        "| a \\| b |\n| --- |\n| \\|\\| |",
        "| ragged | row |\n| - | - |\n| just-one |\n| one | two | three |",
        "|  spaced   |  out  |\n|   ---   |   ---  |\n| x |  |",
        "   | indented | ok |\n   | --- | --- |",
        "| ★ unicode ✓ | 中文字 |\n| :-: | - |\n| \\| | 🙂 |",
    ];

    #[test]
    fn parse_after_serialize_is_identity_on_model() {
        for src in MESSY {
            let model = parsed(src);
            let reparsed = parse(&serialize(&model)).expect("reparses");
            assert_eq!(reparsed, model, "messy {src:?}");
        }
    }

    #[test]
    fn serialization_is_idempotent() {
        for src in MESSY {
            let once = serialize(&parsed(src));
            assert_eq!(serialize(&parsed(&once)), once, "idempotent {src:?}");
        }
    }

    #[test]
    fn round_trips_a_cell_edit() {
        let t = parsed("| a | b |\n| --- | --- |\n| c | d |");
        let edited = set_cell(&t, 1, 1, "new | value").unwrap();
        let reparsed = parse(&serialize(&edited)).unwrap();
        assert_eq!(reparsed.cells, cells(&[&["a", "b"], &["c", "new | value"]]));
    }

    // ---- structural edits ----

    fn base() -> GfmTable {
        parsed("| h1 | h2 |\n| :-- | --: |\n| a | b |\n| c | d |")
    }

    #[test]
    fn set_cell_replaces_and_normalizes() {
        let t = set_cell(&base(), 0, 1, "  spaced\tout ").unwrap();
        assert_eq!(t.cells[0], vec!["h1", "spaced out"]);
        assert_eq!(t.cells[1], vec!["a", "b"]);
    }

    #[test]
    fn set_cell_rejects_out_of_range() {
        let b = base();
        assert!(set_cell(&b, 4, 0, "x").is_none());
        assert!(set_cell(&b, 0, 2, "x").is_none());
        assert!(set_cell(&b, -1, 0, "x").is_none());
    }

    #[test]
    fn insert_row_adds_empty_body_row() {
        let t = insert_row(&base(), 1).unwrap();
        assert_eq!(
            t.cells,
            cells(&[&["h1", "h2"], &["", ""], &["a", "b"], &["c", "d"]])
        );
        let at_end = insert_row(&base(), 3).unwrap();
        assert_eq!(at_end.cells[3], vec!["", ""]);
    }

    #[test]
    fn insert_row_bounds() {
        assert!(insert_row(&base(), 0).is_none());
        assert!(insert_row(&base(), 4).is_none());
    }

    #[test]
    fn delete_row_never_removes_header() {
        let t = delete_row(&base(), 1).unwrap();
        assert_eq!(t.cells, cells(&[&["h1", "h2"], &["c", "d"]]));
        assert!(delete_row(&base(), 0).is_none());
        assert!(delete_row(&base(), 3).is_none());
    }

    #[test]
    fn insert_column_adds_unaligned_column() {
        let t = insert_column(&base(), 1).unwrap();
        assert_eq!(
            t.align,
            vec![TableAlign::Left, TableAlign::None, TableAlign::Right]
        );
        assert_eq!(
            t.cells,
            cells(&[&["h1", "", "h2"], &["a", "", "b"], &["c", "", "d"]])
        );
        assert!(insert_column(&base(), 3).is_none());
        assert!(insert_column(&base(), -1).is_none());
    }

    #[test]
    fn delete_column_never_removes_last() {
        let t = delete_column(&base(), 0).unwrap();
        assert_eq!(t.align, vec![TableAlign::Right]);
        assert_eq!(t.cells, cells(&[&["h2"], &["b"], &["d"]]));
        assert!(delete_column(&t, 0).is_none());
        assert!(delete_column(&base(), 2).is_none());
    }

    #[test]
    fn structural_edits_keep_round_tripping() {
        let mut t = base();
        t = insert_column(&t, 2).unwrap();
        t = set_cell(&t, 0, 2, "h3").unwrap();
        t = insert_row(&t, 3).unwrap();
        t = set_cell(&t, 3, 0, "tail | end").unwrap();
        let reparsed = parse(&serialize(&t)).unwrap();
        assert_eq!(reparsed, t);
    }

    // ---- reorder + alignment (#630) ----

    #[test]
    fn set_column_align_rewrites_one_column() {
        let t = set_column_align(&base(), 0, TableAlign::Center).unwrap();
        assert_eq!(t.align, vec![TableAlign::Center, TableAlign::Right]);
        assert_eq!(t.cells, base().cells);
        assert!(set_column_align(&base(), 2, TableAlign::Left).is_none());
        assert!(set_column_align(&base(), -1, TableAlign::Left).is_none());
    }

    #[test]
    fn move_row_moves_one_body_line() {
        let t = move_row(&base(), 1, 2).unwrap();
        assert_eq!(t.cells, cells(&[&["h1", "h2"], &["c", "d"], &["a", "b"]]));
        assert!(move_row(&base(), 0, 1).is_none());
        assert!(move_row(&base(), 1, 3).is_none());
        assert_eq!(move_row(&base(), 1, 1).unwrap(), base()); // identity
    }

    #[test]
    fn move_column_swaps_across_every_row() {
        let t = move_column(&base(), 0, 1).unwrap();
        assert_eq!(t.align, vec![TableAlign::Right, TableAlign::Left]);
        assert_eq!(t.cells, cells(&[&["h2", "h1"], &["b", "a"], &["d", "c"]]));
        assert!(move_column(&base(), 0, 2).is_none());
        assert_eq!(move_column(&base(), 0, 0).unwrap(), base()); // identity
    }

    #[test]
    fn reorder_and_alignment_edits_keep_round_tripping() {
        let mut t = base();
        t = move_column(&t, 0, 1).unwrap();
        t = set_column_align(&t, 0, TableAlign::Center).unwrap();
        t = move_row(&t, 2, 1).unwrap();
        assert_eq!(parse(&serialize(&t)).unwrap(), t);
    }

    #[test]
    fn trailing_pipe_row_parses_to_header_width() {
        let t = parsed("| a | b |\n| --- | --- |\n| c | d |");
        assert_eq!(t.align.len(), 2);
        assert!(t.cells.iter().all(|row| row.len() == 2));
    }
}
