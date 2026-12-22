//! `even_lines` against vectors written by the solver it was ported from
//! (Good Rag 0.4.2), plus what must hold for any measured paragraph.

use amicus_editor::{even_lines, EvenLine, EvenLinesOpts, LineEvenness, MeasuredWord};
use proptest::prelude::*;
use serde::Deserialize;

#[derive(Deserialize)]
struct Vector {
    name: String,
    words: Vec<MeasuredWord>,
    opts: EvenLinesOpts,
    lines: Vec<EvenLine>,
}

#[test]
fn agrees_with_the_original_solver() {
    let vectors: Vec<Vector> =
        serde_json::from_str(include_str!("line_break_vectors.json")).unwrap();
    assert!(!vectors.is_empty());
    for v in vectors {
        let got = even_lines(&v.words, &v.opts);
        let spans =
            |lines: &[EvenLine]| -> Vec<_> { lines.iter().map(|l| (l.start, l.end)).collect() };
        assert_eq!(spans(&got), spans(&v.lines), "{}", v.name);
        for (g, w) in got.iter().zip(&v.lines) {
            assert!(
                (g.word_spacing - w.word_spacing).abs() < 1e-9
                    && (g.letter_spacing - w.letter_spacing).abs() < 1e-9,
                "{}: {g:?} is not {w:?}",
                v.name
            );
        }
    }
}

proptest! {
    #[test]
    fn lines_cover_every_word_and_fit_the_column(
        texts in prop::collection::vec("[a-zA-Z,.]{1,12}", 1..60),
        measure in 120.0..700.0f64,
        meticulous: bool,
    ) {
        let words: Vec<_> = texts
            .iter()
            .map(|t| MeasuredWord { text: t.clone(), width: t.len() as f64 * 8.0, space_after: 4.0 })
            .collect();
        let level = if meticulous { LineEvenness::Meticulous } else { LineEvenness::Natural };
        let lines = even_lines(&words, &EvenLinesOpts { measure, em: 16.0, level });

        let mut next = 0;
        for line in &lines {
            prop_assert_eq!(line.start, next);
            prop_assert!(line.end > line.start);
            next = line.end;

            let on_line = &words[line.start as usize..line.end as usize];
            let gaps = (on_line.len() - 1) as f64;
            let letters: usize = on_line.iter().map(|w| w.text.len()).sum();
            let width = on_line.iter().map(|w| w.width).sum::<f64>()
                + gaps * (4.0 + line.word_spacing)
                + (letters as f64 + gaps) * line.letter_spacing;
            prop_assert!(width <= measure, "{width} > {measure}");
        }
        prop_assert_eq!(next as usize, words.len());
    }
}
