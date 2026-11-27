//! Replays the language-neutral session-replay fixtures (`tests/sessions.json`)
//! against the Rust core — the editing-loop half of the conformance contract
//! (#478, ADR 0017 decision 3). Where `tests/vectors.json` pins single facade
//! calls, each session here is a recorded EDIT SEQUENCE (inserts, deletes,
//! inline/block toggles) with the expected text + selection after every step
//! and at the end. The same file is replayed by the wasm binding
//! (`packages/editor/src/session.test.ts`) and the native apps' Swift
//! conformance suite, so a facade change that breaks
//! parity fails every platform at once.
//!
//! Replay semantics (identical on every platform; offsets are CHAR offsets,
//! i.e. Unicode scalar values, never UTF-16/byte units):
//!   - `insert` — splice `text` into the buffer at char offset `at`; the
//!     selection collapses to after the inserted text. A plain keystroke:
//!     NO core call (the `session.rs` hot-path discipline).
//!   - `delete` — remove the chars in `range`; the selection collapses to
//!     `range.start`. Also buffer-only.
//!   - `toggleInline` — `toggle_inline(buffer, range, mark)`; the buffer
//!     becomes `new_source` and the selection the result's.
//!   - `toggleBlock` — `toggle_block(buffer, range, kind)`; ditto.

use amicus_editor::{toggle_block, toggle_inline, BlockToggle, InlineMark, Range};

#[derive(serde::Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Step {
    #[serde(rename_all = "camelCase")]
    Insert {
        at: u32,
        text: String,
        expect_source: Option<String>,
        expect_selection: Option<Range>,
    },
    #[serde(rename_all = "camelCase")]
    Delete {
        range: Range,
        expect_source: Option<String>,
        expect_selection: Option<Range>,
    },
    #[serde(rename_all = "camelCase")]
    ToggleInline {
        range: Range,
        mark: InlineMark,
        expect_source: Option<String>,
        expect_selection: Option<Range>,
    },
    #[serde(rename_all = "camelCase")]
    ToggleBlock {
        range: Range,
        kind: BlockToggle,
        expect_source: Option<String>,
        expect_selection: Option<Range>,
    },
}

impl Step {
    fn expects(&self) -> (&Option<String>, &Option<Range>) {
        match self {
            Step::Insert {
                expect_source,
                expect_selection,
                ..
            }
            | Step::Delete {
                expect_source,
                expect_selection,
                ..
            }
            | Step::ToggleInline {
                expect_source,
                expect_selection,
                ..
            }
            | Step::ToggleBlock {
                expect_source,
                expect_selection,
                ..
            } => (expect_source, expect_selection),
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    initial_source: String,
    steps: Vec<Step>,
    expect_source: String,
    expect_selection: Range,
}

/// The replayed editor surface: a char buffer + a selection, mutated step by
/// step. Inserts/deletes are pure buffer arithmetic (the per-keystroke hot
/// path never crosses into the core); toggles delegate to the facade.
struct Session {
    buffer: String,
    selection: Range,
}

impl Session {
    fn apply(&mut self, step: &Step) {
        match step {
            Step::Insert { at, text, .. } => {
                let mut chars: Vec<char> = self.buffer.chars().collect();
                let at = *at as usize;
                for (i, c) in text.chars().enumerate() {
                    chars.insert(at + i, c);
                }
                self.buffer = chars.into_iter().collect();
                let caret = (at + text.chars().count()) as u32;
                self.selection = Range {
                    start: caret,
                    end: caret,
                };
            }
            Step::Delete { range, .. } => {
                let chars: Vec<char> = self.buffer.chars().collect();
                let mut out: Vec<char> = chars[..range.start as usize].to_vec();
                out.extend_from_slice(&chars[range.end as usize..]);
                self.buffer = out.into_iter().collect();
                self.selection = Range {
                    start: range.start,
                    end: range.start,
                };
            }
            Step::ToggleInline { range, mark, .. } => {
                let r = toggle_inline(&self.buffer, *range, *mark);
                self.buffer = r.new_source;
                self.selection = r.selection;
            }
            Step::ToggleBlock { range, kind, .. } => {
                let r = toggle_block(&self.buffer, *range, *kind);
                self.buffer = r.new_source;
                self.selection = r.selection;
            }
        }
    }
}

#[test]
fn session_replays_match() {
    let raw = include_str!("sessions.json");
    let cases: Vec<Case> = serde_json::from_str(raw).expect("sessions.json parses");
    assert!(
        cases.len() >= 10,
        "expected the full session set, got {}",
        cases.len()
    );

    let mut failures = Vec::new();
    for c in &cases {
        let mut s = Session {
            buffer: c.initial_source.clone(),
            selection: Range { start: 0, end: 0 },
        };
        for (i, step) in c.steps.iter().enumerate() {
            s.apply(step);
            let (want_source, want_selection) = step.expects();
            if let Some(want) = want_source {
                if &s.buffer != want {
                    failures.push(format!(
                        "  [{}] step {i} source\n    expected: {want:?}\n    got:      {:?}",
                        c.name, s.buffer
                    ));
                }
            }
            if let Some(want) = want_selection {
                if s.selection != *want {
                    failures.push(format!(
                        "  [{}] step {i} selection expected {want:?}, got {:?}",
                        c.name, s.selection
                    ));
                }
            }
        }
        if s.buffer != c.expect_source {
            failures.push(format!(
                "  [{}] final source\n    expected: {:?}\n    got:      {:?}",
                c.name, c.expect_source, s.buffer
            ));
        }
        if s.selection != c.expect_selection {
            failures.push(format!(
                "  [{}] final selection expected {:?}, got {:?}",
                c.name, c.expect_selection, s.selection
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "session replay mismatches:\n{}",
        failures.join("\n")
    );
}
