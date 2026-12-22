//! Even line endings for ragged text: where a paragraph's lines should break,
//! and the small spacing change each line takes.
//!
//! A port of the whole-paragraph solver in Good Rag 0.4.2
//! (<https://goodrag.design>), without its hyphenation, hand tuning and DOM
//! code. The surface measures the words and applies the answer; this module
//! sees only numbers and the words' text. `tests/line_break_vectors.json` was
//! written by the original and holds the two together.
//!
//! The phrase rules ("never end a line on `the`") are English. In another
//! language they rarely match, and the lines are still evened by width.
//!
//! Good Rag's licence, which covers the ported parts of this file:
//!
//! MIT License
//!
//! Copyright (c) 2026 Jean Chen
//!
//! Permission is hereby granted, free of charge, to any person obtaining a copy
//! of this software and associated documentation files (the "Software"), to deal
//! in the Software without restriction, including without limitation the rights
//! to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//! copies of the Software, and to permit persons to whom the Software is
//! furnished to do so, subject to the following conditions:
//!
//! The above copyright notice and this permission notice shall be included in all
//! copies or substantial portions of the Software.
//!
//! THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//! IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//! FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//! AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//! LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//! OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//! SOFTWARE.

use serde::{Deserialize, Serialize};

/// How close to a rectangle the lines are pulled.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Enum))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub enum LineEvenness {
    /// Up to 1/100 em of tracking and 10% of a word space, either way.
    #[default]
    Natural,
    /// Up to 2/100 em of tracking and 20% of a word space, either way.
    Meticulous,
}

/// One measured word: a run of text with no break opportunity inside it.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct MeasuredWord {
    /// The word, with its punctuation.
    pub text: String,
    /// Its width at natural spacing, in the surface's own unit.
    pub width: f64,
    /// The width of the space after it.
    pub space_after: f64,
}

/// What [`crate::even_lines`] needs to know about the column.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct EvenLinesOpts {
    /// The column's width, in the same unit as the words.
    pub measure: f64,
    /// The font size, in the same unit.
    pub em: f64,
    /// How hard to pull.
    pub level: LineEvenness,
}

/// One line of the answer: words `start..end`, and the spacing they take.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ffi", derive(uniffi::Record))]
#[cfg_attr(feature = "wasm", derive(tsify_next::Tsify))]
#[cfg_attr(feature = "wasm", tsify(into_wasm_abi, from_wasm_abi))]
pub struct EvenLine {
    /// Index of the line's first word.
    pub start: u32,
    /// Index one past its last word.
    pub end: u32,
    /// Added to every word space on the line.
    pub word_spacing: f64,
    /// Added after every character on the line.
    pub letter_spacing: f64,
}

/// Kept free at the end of every line, so rounding never pushes a word over.
const SAFETY: f64 = 0.4;
/// Edges tried, each 1% of the measure further in than the last.
const EDGES: u32 = 11;

/// What each fault costs the eye, in (% of the measure) squared.
struct Eye {
    dent: f64,
    space: f64,
    jump: f64,
    prep: f64,
    medium: f64,
    name: f64,
    /// Largest tracking change, in em.
    track: f64,
    /// Largest word-space change, as a fraction of the space.
    word: f64,
}

/// Ending a line on a word bound to the next one, at either level.
const STRONG: f64 = 25.0;

impl Eye {
    fn of(level: LineEvenness) -> Self {
        match level {
            LineEvenness::Natural => Eye {
                dent: 3.0,
                space: 80.0,
                jump: 60.0,
                prep: 14.0,
                medium: 4.0,
                name: 10.0,
                track: 0.01,
                word: 0.1,
            },
            LineEvenness::Meticulous => Eye {
                dent: 8.0,
                space: 16.0,
                jump: 20.0,
                prep: 5.0,
                medium: 1.0,
                name: 4.0,
                track: 0.02,
                word: 0.2,
            },
        }
    }

    /// The cost of a line that stops `short` percent before the edge: small
    /// misses hardly show, a dent past 4% does.
    fn gap(&self, short: f64) -> f64 {
        let over = (short - 4.0).max(0.0);
        short * short + self.dent * over * over
    }
}

/// Words that never end a line if it can be helped.
const HOLD_STRONG: &[&str] = &[
    "a", "an", "the", "this", "these", "those", "every", "each", "no", "mr", "mrs", "ms", "dr",
    "st", "mt", "vs", "p", "pp", "no.", "fig",
];
const HOLD_PREP: &[&str] = &[
    "of", "to", "in", "on", "at", "by", "for", "with", "from", "into", "onto", "upon", "about",
    "over", "under", "than", "via", "per", "like", "my", "your", "his", "her", "its", "our",
    "their",
];
const HOLD_MEDIUM: &[&str] = &[
    "and", "or", "but", "nor", "as", "if", "so", "i", "we", "you", "he", "she", "it", "they", "is",
    "am", "are", "was", "were", "be", "been", "not", "very", "more", "most", "such",
];
const ABBREVIATIONS: &[&str] = &[
    "mr.", "mrs.", "ms.", "dr.", "st.", "mt.", "no.", "p.", "pp.", "fig.",
];

fn is_number(word: &str) -> bool {
    let digits = word.strip_prefix(['(', '$', '£', '€']).unwrap_or(word);
    digits.starts_with(|c: char| c.is_ascii_digit())
        && digits
            .chars()
            .all(|c| c.is_ascii_digit() || ".,:/%".contains(c))
}

fn is_capitalised(word: &str) -> bool {
    word.strip_prefix(['"', '\'', '‘', '“', '('])
        .unwrap_or(word)
        .starts_with(|c: char| c.is_ascii_uppercase())
}

/// Whether `word` ends with one of `marks`, allowing one closing quote or
/// bracket after it.
fn ends_with_mark(word: &str, marks: [char; 3]) -> bool {
    word.ends_with(marks)
        || word
            .strip_suffix(['"', '\'', '’', '”', ')'])
            .is_some_and(|w| w.ends_with(marks))
}

/// The cost of ending a line between `words[i]` and `words[i + 1]`.
fn bond(words: &[MeasuredWord], i: usize, eye: &Eye) -> f64 {
    let Some(next) = words.get(i + 1) else {
        return 0.0;
    };
    let word = words[i].text.as_str();
    let bare = word
        .to_lowercase()
        .trim_start_matches(['(', '[', '"', '\'', '‘', '“'])
        .trim_end_matches([')', ']', '"', '\'', '’', '”'])
        .to_owned();
    let punctuated = bare.ends_with([',', ';', ':', '.', '!', '?']);
    let held = |list: &[&str]| !punctuated && list.contains(&bare.as_str());

    if next.text.starts_with(['–', '—', '-'])
        || held(HOLD_STRONG)
        || ABBREVIATIONS.contains(&bare.as_str())
        || (is_number(word) && !punctuated)
        || (word.len() == 1 && word.starts_with(|c: char| c.is_ascii_alphabetic() || c == '&'))
    {
        STRONG
    } else if held(HOLD_PREP) {
        eye.prep
    } else if held(HOLD_MEDIUM) {
        eye.medium
    } else if ends_with_mark(word, ['.', '!', '?']) || ends_with_mark(word, [',', ';', ':']) {
        0.0
    } else if i > 0
        && is_capitalised(word)
        && is_capitalised(&next.text)
        && !ends_with_mark(&words[i - 1].text, ['.', '!', '?'])
    {
        eye.name
    } else {
        0.0
    }
}

/// Running totals over the words, so any line's width is two subtractions.
struct Sums<'a> {
    opts: &'a EvenLinesOpts,
    eye: &'a Eye,
    widths: Vec<f64>,
    spaces: Vec<f64>,
    chars: Vec<f64>,
    bonds: Vec<f64>,
}

/// One candidate line.
#[derive(Clone, Copy)]
struct Candidate {
    cost: f64,
    word_spacing: f64,
    letter_spacing: f64,
    /// Tracking, as a share of 1/50 em; what the eye compares between lines.
    track: f64,
    last: bool,
}

impl Sums<'_> {
    fn count(&self) -> usize {
        self.bonds.len()
    }

    /// Words `a..b` set as one line reaching for `edge`; `None` when they do
    /// not fit even at the tightest.
    fn line(&self, a: usize, b: usize, edge: f64) -> Option<Candidate> {
        let (n, eye, em) = (self.count(), self.eye, self.opts.em);
        let last = b == n;
        let gaps = (b - 1 - a) as f64;
        let spaces = self.spaces[b - 1] - self.spaces[a];
        let length = self.widths[b] - self.widths[a] + spaces;
        let letters = self.chars[b] - self.chars[a] + gaps;
        let reach = spaces * eye.word + letters * em * eye.track;

        let pull = if length > edge {
            let pull = if reach > 0.0 {
                (edge - length) / reach
            } else {
                -9.0
            };
            if pull < -1.0001 {
                // A single word wider than the column stands alone.
                return (b - a == 1).then_some(Candidate {
                    cost: 400.0,
                    word_spacing: 0.0,
                    letter_spacing: 0.0,
                    track: 0.0,
                    last,
                });
            }
            pull
        } else if !last && reach > 0.0 {
            ((edge - length) / reach).min(1.0)
        } else {
            0.0
        };

        let word_spacing = if gaps > 0.0 {
            pull * eye.word * spaces / gaps
        } else {
            0.0
        };
        let letter_spacing = pull * eye.track * em;
        let landed = length + gaps * word_spacing + letters * letter_spacing;
        let track = if em > 0.0 {
            letter_spacing / em * 50.0
        } else {
            0.0
        };

        let mut cost = eye.space * track * track;
        if !last {
            cost += eye.gap((edge - landed) / self.opts.measure * 100.0) + self.bonds[b - 1];
        } else if n > 3 {
            // A last line of one word, or a stub of one.
            if b - a == 1 {
                cost += 9000.0;
            }
            if length < 0.25 * self.opts.measure {
                cost += 60.0;
            }
        }
        Some(Candidate {
            cost,
            word_spacing,
            letter_spacing,
            track,
            last,
        })
    }

    /// The cheapest set of lines reaching for one edge.
    fn solve(&self, edge: f64) -> Option<(f64, Vec<EvenLine>)> {
        /// The best way to reach a line `start..`, with that line on it.
        struct State {
            cost: f64,
            start: usize,
            /// Index into the states ending at `start`; unused for line one.
            prev: usize,
            line: Candidate,
        }
        let n = self.count();
        // `ending[b]` holds the best paragraph so far for each line ending at b.
        let mut ending: Vec<Vec<State>> = (0..=n).map(|_| Vec::new()).collect();
        for a in 0..n {
            for b in a + 1..=n {
                let Some(line) = self.line(a, b, edge) else {
                    break;
                };
                let mut best = (line.cost, 0);
                for (i, before) in ending[a].iter().enumerate() {
                    let jump = if line.last {
                        0.0
                    } else {
                        self.eye.jump * (before.line.track - line.track).powi(2)
                    };
                    let cost = before.cost + line.cost + jump;
                    if i == 0 || cost < best.0 {
                        best = (cost, i);
                    }
                }
                ending[b].push(State {
                    cost: best.0,
                    start: a,
                    prev: best.1,
                    line,
                });
            }
        }

        let mut at = 0;
        for (i, state) in ending[n].iter().enumerate() {
            if state.cost < ending[n][at].cost {
                at = i;
            }
        }
        let cost = ending[n].get(at)?.cost;
        let mut lines = Vec::new();
        let mut end = n;
        while end > 0 {
            let state = &ending[end][at];
            lines.push(EvenLine {
                start: state.start as u32,
                end: end as u32,
                word_spacing: state.line.word_spacing,
                letter_spacing: state.line.letter_spacing,
            });
            (end, at) = (state.start, state.prev);
        }
        lines.reverse();
        Some((cost, lines))
    }
}

/// See [`crate::even_lines`].
pub(crate) fn even_lines(words: &[MeasuredWord], opts: &EvenLinesOpts) -> Vec<EvenLine> {
    let usable = |x: f64| x.is_finite() && x >= 0.0;
    if !(usable(opts.measure) && opts.measure > 0.0 && usable(opts.em))
        || !words
            .iter()
            .all(|w| usable(w.width) && usable(w.space_after))
    {
        return Vec::new();
    }
    let eye = Eye::of(opts.level);
    let total = |of: fn(&MeasuredWord) -> f64| {
        let mut sum = 0.0;
        let mut sums = vec![0.0];
        for word in words {
            sum += of(word);
            sums.push(sum);
        }
        sums
    };
    let sums = Sums {
        opts,
        eye: &eye,
        widths: total(|w| w.width),
        spaces: total(|w| w.space_after),
        chars: total(|w| w.text.chars().count() as f64),
        bonds: (0..words.len()).map(|i| bond(words, i, &eye)).collect(),
    };

    let mut best: Option<(f64, Vec<EvenLine>)> = None;
    for step in 0..EDGES {
        let step = f64::from(step);
        let edge = opts.measure - SAFETY - opts.measure * step * 0.01;
        if let Some((cost, lines)) = sums.solve(edge) {
            // A narrower column costs a little.
            let cost = cost + step * step * 1.5;
            if best.as_ref().is_none_or(|(least, _)| cost < *least) {
                best = Some((cost, lines));
            }
        }
    }
    best.map(|(_, lines)| lines).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(text: &str) -> Vec<MeasuredWord> {
        text.split(' ')
            .map(|word| MeasuredWord {
                text: word.to_owned(),
                width: word.chars().count() as f64 * 8.0,
                space_after: 4.0,
            })
            .collect()
    }

    fn opts(measure: f64) -> EvenLinesOpts {
        EvenLinesOpts {
            measure,
            em: 16.0,
            level: LineEvenness::Natural,
        }
    }

    fn bond_after_first(text: &str) -> f64 {
        bond(&words(text), 0, &Eye::of(LineEvenness::Natural))
    }

    #[test]
    fn no_words_or_unusable_numbers_give_no_lines() {
        assert!(even_lines(&[], &opts(300.0)).is_empty());
        for measure in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert!(even_lines(&words("one two"), &opts(measure)).is_empty());
        }
        let mut bad = words("one two");
        bad[1].width = f64::NAN;
        assert!(even_lines(&bad, &opts(300.0)).is_empty());
    }

    #[test]
    fn text_that_fits_stays_on_one_line_untouched() {
        assert_eq!(
            even_lines(&words("one two"), &opts(300.0)),
            [EvenLine {
                start: 0,
                end: 2,
                word_spacing: 0.0,
                letter_spacing: 0.0
            }]
        );
    }

    #[test]
    fn a_zero_font_size_still_breaks_lines() {
        let o = EvenLinesOpts {
            em: 0.0,
            ..opts(100.0)
        };
        let lines = even_lines(&words("several words that need more than one line"), &o);
        assert!(lines.len() > 1);
        assert!(lines.iter().all(|l| l.letter_spacing == 0.0));
    }

    #[test]
    fn a_word_wider_than_the_column_stands_alone() {
        let lines = even_lines(&words("an incomprehensibilities word"), &opts(60.0));
        let spans: Vec<_> = lines.iter().map(|l| (l.start, l.end)).collect();
        assert_eq!(spans, [(0, 1), (1, 2), (2, 3)]);
    }

    #[test]
    fn phrases_are_held_together() {
        for held in [
            "the boat",
            "(The boat",
            "Mr. Smith",
            "12 points",
            "& sons",
            "well – no",
        ] {
            assert_eq!(bond_after_first(held), STRONG, "{held}");
        }
        assert_eq!(bond_after_first("your boat"), 14.0);
        assert_eq!(bond_after_first("and then"), 4.0);
        for free in ["boat sails", "time. A", "time,” said", "12, then"] {
            assert_eq!(bond_after_first(free), 0.0, "{free}");
        }
        let eye = Eye::of(LineEvenness::Natural);
        assert_eq!(bond(&words("in New York"), 1, &eye), 10.0);
        assert_eq!(bond(&words("end. New York"), 1, &eye), 0.0);
    }
}
