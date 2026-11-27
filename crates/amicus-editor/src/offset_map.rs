//! The StyledBuffer port: a bidirectional raw-markdown ↔ visual [`OffsetMap`],
//! plus [`render_model`] (which reuses the same visual projection).
//!
//! The map is a **span table** of contiguous runs. A *visible* run maps source
//! ↔ visual one-to-one; a *collapsed* run is a markdown delimiter (heading
//! prefix, `**`/`*`/`~~`, link brackets) that occupies source but zero visual
//! width. Fenced-code content is left inert — no collapsing inside code.
//!
//! Offsets inside a collapsed delimiter map to the delimiter's visual position,
//! so the round-trip `map_to_source(map_to_visual(x)) == x` holds for every
//! *visible* source offset (the positions a caret actually occupies in Visual
//! mode); see `tests/golden.rs`.

use crate::emphasis::{delim_pairs, DelimPair};
use crate::{blocks, BlockKind, BlockRender, MapOpts, OffsetMap, Range, RenderOpts, Segment};

/// Accumulates span-table runs while tracking the running visual cursor.
struct Builder {
    segments: Vec<Segment>,
    vis: usize,
    /// Valid, collapsible `*`/`**`/`~~` delimiter pairs for the current line
    /// (CommonMark flanking honored), sorted by opener position. Links are not
    /// listed here — they are matched structurally in [`Builder::scan`].
    delims: Vec<DelimPair>,
}

impl Builder {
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

    fn collapsed(&mut self, lo: usize, hi: usize) {
        if hi > lo {
            self.segments.push(Segment {
                source: Range::new(lo, hi),
                visual: Range::new(self.vis, self.vis),
                visible: false,
            });
        }
    }

    /// Scan `chars[lo..hi]` for inline delimiters and links, emitting visible and
    /// collapsed runs. Recurses into the content between matched delimiters.
    ///
    /// Emphasis/strike delimiters are taken from `self.delims` — only pairs that
    /// CommonMark would actually treat as emphasis (flanking-validated) appear
    /// there, so space-flanked `a * b * c` is left visible.
    fn scan(&mut self, chars: &[char], lo: usize, hi: usize) {
        let mut k = lo;
        let mut vstart = lo;
        while k < hi {
            if let Some(p) = self.delim_at(k, hi) {
                self.visible(vstart, k);
                self.collapsed(k, p.open_hi);
                self.scan(chars, p.open_hi, p.close_lo);
                self.collapsed(p.close_lo, p.close_hi);
                k = p.close_hi;
                vstart = k;
                continue;
            }
            if let Some((text_lo, text_hi, end)) = match_link(chars, k, hi) {
                self.visible(vstart, k);
                self.collapsed(k, text_lo);
                self.scan(chars, text_lo, text_hi);
                self.collapsed(text_hi, end);
                k = end;
                vstart = k;
                continue;
            }
            k += 1;
        }
        self.visible(vstart, hi);
    }

    /// Compute the flanking-validated emphasis/strike pairs for the line region
    /// `chars[lo..hi]` and store them (in absolute offsets) for [`Builder::scan`].
    fn set_delims(&mut self, chars: &[char], lo: usize, hi: usize) {
        self.delims = delim_pairs(&chars[lo..hi])
            .into_iter()
            .map(|p| DelimPair {
                open_lo: p.open_lo + lo,
                open_hi: p.open_hi + lo,
                close_lo: p.close_lo + lo,
                close_hi: p.close_hi + lo,
            })
            .collect();
    }

    /// The valid emphasis/strike pair opening exactly at `k` (and closing before
    /// `hi`), if any. `self.delims` is sorted by `open_lo` and openers are
    /// distinct, so a binary search keeps `scan` linear in the line length.
    fn delim_at(&self, k: usize, hi: usize) -> Option<DelimPair> {
        self.delims
            .binary_search_by_key(&k, |p| p.open_lo)
            .ok()
            .map(|i| self.delims[i])
            .filter(|p| p.close_hi <= hi)
    }
}

/// Detect a `[text](url)` link opening at `k`. Returns `(text_lo, text_hi, end)`
/// where `[text_lo, text_hi)` is the visible link text and `end` is just past the
/// closing `)`. `None` if the pattern is incomplete.
fn match_link(chars: &[char], k: usize, hi: usize) -> Option<(usize, usize, usize)> {
    if chars[k] != '[' {
        return None;
    }
    let mut rb = k + 1;
    while rb < hi && chars[rb] != ']' {
        rb += 1;
    }
    if rb < hi && rb + 1 < hi && chars[rb + 1] == '(' {
        let mut rp = rb + 2;
        while rp < hi && chars[rp] != ')' {
            rp += 1;
        }
        if rp < hi {
            return Some((k + 1, rb, rp + 1));
        }
    }
    None
}

/// Build the [`OffsetMap`] for `source`. See the module docs for the rules.
pub fn build(source: &str, _opts: &MapOpts) -> OffsetMap {
    let chars: Vec<char> = source.chars().collect();
    let lines = blocks::line_ranges(source);
    let last = lines.len() - 1;
    let mut b = Builder {
        segments: Vec::new(),
        vis: 0,
        delims: Vec::new(),
    };
    // The OPEN fence's character and run length, so a ```` ``` ```` block
    // documenting a `~~~` block does not end at the tilde line (matches
    // `blocks::segment` and `highlight`).
    let mut open_fence: Option<(char, usize)> = None;

    for (li, &(s, e)) in lines.iter().enumerate() {
        let text: String = chars[s..e].iter().collect();
        if let Some((ch, len)) = open_fence {
            b.visible(s, e);
            if blocks::fence_closes(&text, ch, len) {
                open_fence = None;
            }
        } else if let Some(open) = blocks::fence_open(&text) {
            b.visible(s, e);
            open_fence = Some(open);
        } else if blocks::heading_level(&text).is_some() {
            let hashes = text.chars().take_while(|&c| c == '#').count();
            let spaces = text.chars().skip(hashes).take_while(|&c| c == ' ').count();
            b.collapsed(s, s + hashes + spaces);
            b.set_delims(&chars, s + hashes + spaces, e);
            b.scan(&chars, s + hashes + spaces, e);
        } else {
            b.set_delims(&chars, s, e);
            b.scan(&chars, s, e);
        }
        if li < last {
            b.visible(e, e + 1); // the '\n' separating this line from the next
        }
    }

    OffsetMap {
        segments: b.segments,
        source_len: chars.len() as u32,
        visual_len: b.vis as u32,
    }
}

/// Translate a source offset to a visual offset (see [`crate::map_to_visual`]).
pub fn to_visual(map: &OffsetMap, source_off: u32) -> u32 {
    for seg in &map.segments {
        if source_off >= seg.source.start && source_off < seg.source.end {
            return if seg.visible {
                seg.visual.start + (source_off - seg.source.start)
            } else {
                seg.visual.start
            };
        }
    }
    map.visual_len
}

/// Translate a visual offset to its canonical source offset (see
/// [`crate::map_to_source`]).
pub fn to_source(map: &OffsetMap, visual_off: u32) -> u32 {
    for seg in &map.segments {
        if seg.visible && visual_off >= seg.visual.start && visual_off < seg.visual.end {
            return seg.source.start + (visual_off - seg.visual.start);
        }
    }
    map.source_len
}

/// The visual projection of `source`: its visible characters with all collapsed
/// delimiters dropped.
fn project(source: &str) -> String {
    let chars: Vec<char> = source.chars().collect();
    let map = build(source, &MapOpts::default());
    let mut out = String::new();
    for seg in &map.segments {
        if seg.visible {
            for i in seg.source.start..seg.source.end {
                out.push(chars[i as usize]);
            }
        }
    }
    out
}

/// Build the [`BlockRender`] for a single block (see [`crate::render_model`]).
pub fn render_model(block_source: &str, _opts: &RenderOpts) -> BlockRender {
    let kind = crate::segment(block_source, &crate::SegmentOpts::default())
        .first()
        .map(|b| b.kind)
        .unwrap_or(BlockKind::Paragraph);
    let level = if kind == BlockKind::Heading {
        // Either spelling (036 · R19): `## Sub` or `Sub\n---`.
        crate::heading_style::heading_of(block_source).map(|(level, _)| level)
    } else {
        None
    };
    BlockRender {
        kind,
        level,
        visual: project(block_source),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{map_to_source, map_to_visual, offset_map};

    #[test]
    fn offset_inside_a_collapsed_delimiter_maps_to_the_collapse_point() {
        // "**hi**" → the first '*' (offset 0) collapses to visual 0.
        let map = offset_map("**hi**", &MapOpts::default());
        assert_eq!(map.visual_len, 2);
        assert_eq!(map_to_visual(&map, 0), 0); // inside opening delimiter
        assert_eq!(map_to_visual(&map, 2), 0); // 'h' → visual 0
        assert_eq!(map_to_visual(&map, 3), 1); // 'i' → visual 1
    }

    #[test]
    fn edges_map_to_lengths() {
        let map = offset_map("ab**", &MapOpts::default());
        assert_eq!(map_to_visual(&map, map.source_len), map.visual_len);
        assert_eq!(map_to_source(&map, map.visual_len), map.source_len);
    }

    #[test]
    fn render_model_reports_heading_level_and_visual() {
        let r = render_model("## Hello", &RenderOpts::default());
        assert_eq!(r.kind, BlockKind::Heading);
        assert_eq!(r.level, Some(2));
        assert_eq!(r.visual, "Hello");
    }

    #[test]
    fn render_model_leaves_code_inert() {
        let r = render_model("```\n**x**\n```", &RenderOpts::default());
        assert_eq!(r.kind, BlockKind::Code);
        assert_eq!(r.level, None);
        assert_eq!(r.visual, "```\n**x**\n```");
    }

    #[test]
    fn render_model_collapses_inline_in_a_paragraph() {
        let r = render_model("a [x](y) b", &RenderOpts::default());
        assert_eq!(r.kind, BlockKind::Paragraph);
        assert_eq!(r.visual, "a x b");
    }

    #[test]
    fn render_model_of_blank_is_an_empty_paragraph() {
        let r = render_model("", &RenderOpts::default());
        assert_eq!(r.kind, BlockKind::Paragraph);
        assert_eq!(r.visual, "");
    }

    #[test]
    fn space_flanked_asterisks_are_not_collapsed() {
        // CommonMark: ` * ` runs are both whitespace-flanked, so neither can
        // open nor close — `a * b * c` is plain text, not `a  b  c` (#1134).
        let r = render_model("a * b * c", &RenderOpts::default());
        assert_eq!(r.visual, "a * b * c");
        let map = offset_map("a * b * c", &MapOpts::default());
        assert_eq!(map.visual_len, "a * b * c".chars().count() as u32);
    }

    #[test]
    fn valid_single_star_emphasis_still_collapses() {
        let r = render_model("a *b* c", &RenderOpts::default());
        assert_eq!(r.visual, "a b c");
        let map = offset_map("a *b* c", &MapOpts::default());
        assert_eq!(map.visual_len, "a b c".chars().count() as u32);
    }

    #[test]
    fn bold_still_collapses() {
        let r = render_model("a **b** c", &RenderOpts::default());
        assert_eq!(r.visual, "a b c");
    }

    #[test]
    fn arithmetic_asterisks_stay_visible() {
        // `2 * 3 * 4` — multiplication, never emphasis.
        let r = render_model("2 * 3 * 4", &RenderOpts::default());
        assert_eq!(r.visual, "2 * 3 * 4");
    }

    #[test]
    fn space_flanked_strike_is_not_collapsed() {
        let r = render_model("a ~~ b ~~ c", &RenderOpts::default());
        assert_eq!(r.visual, "a ~~ b ~~ c");
    }

    #[test]
    fn nested_emphasis_inside_bold_collapses() {
        let r = render_model("**a *b* c**", &RenderOpts::default());
        assert_eq!(r.visual, "a b c");
    }

    #[test]
    fn emphasis_does_not_straddle_a_link_boundary() {
        // The `*` runs straddle `[ … ]`, so CommonMark resolves the link first and
        // the `*`s are not emphasis: they stay visible and the link still collapses.
        let r = render_model("*a [b*](c)", &RenderOpts::default());
        assert_eq!(r.visual, "*a b*");
    }

    #[test]
    fn a_link_with_emphasis_fully_inside_still_collapses() {
        let r = render_model("[*a*](c)", &RenderOpts::default());
        assert_eq!(r.visual, "a");
    }
}
