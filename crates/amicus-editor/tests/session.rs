//! The "no per-keystroke round trip" proof (ADR 0014 Phase-0 de-risking question).
//!
//! A `Surface` owns the live text buffer and only consults the stateless core on
//! *settle*, *cursor movement*, and *explicit format commands* — never on a plain
//! insert/delete. This replays a recorded keystroke/command stream and asserts the
//! core-call count stays off the per-keystroke hot path, the concrete proxy for
//! "typing feels instant".

use amicus_editor::{
    map_to_visual, offset_map, render_model, segment, toggle_inline, InlineMark, MapOpts, Range,
    RenderOpts, SegmentOpts,
};

/// A recorded editing event.
enum Event {
    /// A plain keystroke — must touch the buffer only, never the core.
    Insert(char),
    /// Backspace — buffer only.
    Delete,
    /// Move the caret to a source offset — translated via the offset map.
    Move(u32),
    /// An explicit format command over a range.
    Format(Range, InlineMark),
    /// Idle debounce fired — re-segment + re-render the (now-inactive) blocks.
    Settle,
}

/// A minimal editor surface that owns the buffer and counts core calls.
#[derive(Default)]
struct Surface {
    buffer: String,
    caret: u32,
    segment_calls: usize,
    map_calls: usize,
    toggle_calls: usize,
    render_calls: usize,
}

impl Surface {
    fn total_core_calls(&self) -> usize {
        self.segment_calls + self.map_calls + self.toggle_calls + self.render_calls
    }

    fn handle(&mut self, ev: Event) {
        match ev {
            Event::Insert(c) => {
                // Local mutation only — the whole point of the contract.
                let at = self.caret as usize;
                let mut chars: Vec<char> = self.buffer.chars().collect();
                chars.insert(at.min(chars.len()), c);
                self.buffer = chars.into_iter().collect();
                self.caret += 1;
            }
            Event::Delete => {
                if self.caret > 0 {
                    let at = self.caret as usize - 1;
                    let mut chars: Vec<char> = self.buffer.chars().collect();
                    chars.remove(at);
                    self.buffer = chars.into_iter().collect();
                    self.caret -= 1;
                }
            }
            Event::Move(pos) => {
                self.caret = pos;
                // Cursor movement consults the map on demand — cheap, not hot-path.
                let map = offset_map(&self.buffer, &MapOpts::default());
                let _visual_caret = map_to_visual(&map, self.caret);
                self.map_calls += 1;
            }
            Event::Format(range, mark) => {
                let r = toggle_inline(&self.buffer, range, mark);
                self.buffer = r.new_source;
                self.caret = r.selection.end;
                self.toggle_calls += 1;
            }
            Event::Settle => {
                let blocks = segment(&self.buffer, &SegmentOpts::default());
                self.segment_calls += 1;
                let chars: Vec<char> = self.buffer.chars().collect();
                for b in &blocks {
                    let src: String = chars
                        [b.source_range.start as usize..b.source_range.end as usize]
                        .iter()
                        .collect();
                    let _ = render_model(&src, &RenderOpts::default());
                    self.render_calls += 1;
                }
            }
        }
    }
}

#[test]
fn typing_never_calls_the_core() {
    let mut s = Surface::default();
    // Type a whole sentence: 27 keystrokes, zero core calls.
    for c in "the quick brown fox jumps..".chars() {
        s.handle(Event::Insert(c));
    }
    assert_eq!(
        s.total_core_calls(),
        0,
        "plain typing must not touch the core"
    );
    assert_eq!(s.buffer, "the quick brown fox jumps..");

    // A few backspaces — still no core calls.
    for _ in 0..2 {
        s.handle(Event::Delete);
    }
    assert_eq!(s.total_core_calls(), 0, "deletes must not touch the core");
    assert_eq!(s.buffer, "the quick brown fox jumps");
}

#[test]
fn core_calls_track_commands_not_keystrokes() {
    let mut s = Surface::default();
    let script = [
        Event::Insert('#'),
        Event::Insert(' '),
        Event::Insert('H'),
        Event::Insert('i'),
        Event::Settle,      // 1 segment + 1 render (one heading block)
        Event::Move(2),     // 1 map
        Event::Insert('t'), // hot path — no core
        Event::Insert('h'),
        Event::Insert('e'),
        Event::Insert('r'),
        Event::Insert('e'),
        Event::Move(2),                                              // 1 map
        Event::Format(Range { start: 2, end: 7 }, InlineMark::Bold), // 1 toggle
        Event::Settle,                                               // 1 segment + 1 render
    ];
    let keystrokes = script
        .iter()
        .filter(|e| matches!(e, Event::Insert(_) | Event::Delete))
        .count();
    for ev in script {
        s.handle(ev);
    }

    assert_eq!(s.segment_calls, 2, "segment runs once per settle");
    assert_eq!(s.map_calls, 2, "map runs once per cursor move");
    assert_eq!(s.toggle_calls, 1, "toggle runs once per format command");
    assert_eq!(s.render_calls, 2, "one render per block per settle");

    // The contract: core calls are bounded by COMMANDS (settle/move/format), and
    // are strictly fewer than the keystrokes that drove the session — never a
    // per-keystroke round trip.
    let command_driven = 2 + 2 + 1 + 2;
    assert_eq!(s.total_core_calls(), command_driven);
    assert!(
        s.total_core_calls() < keystrokes * 2,
        "core calls ({}) must not scale with keystrokes ({keystrokes})",
        s.total_core_calls()
    );

    // Sanity: the buffer is exactly what local edits + the format command produced.
    assert_eq!(s.buffer, "# **there**Hi");
}
