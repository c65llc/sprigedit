//! The `DocumentSession` seam (ADR 0014 decision 4) — the **only** stateful part
//! of the editor crate.
//!
//! The analysis functions in [`crate`] are pure (text in → values out) and never
//! own the document. A [`DocumentSession`] is the thin boundary that *does* hold
//! the live body and advance it, kept separate so the storage/merge substrate can
//! change underneath without touching any editing surface:
//!
//! - **Today** ([`PlainTextSession`]): the body is "a string the surface holds,"
//!   reconciled by the #306 whole-record LWW merge — no behaviour change.
//! - **When ADR 0013 triggers:** a Loro `Text`-backed session implements the same
//!   trait, exporting/importing Loro's binary updates as opaque byte payloads
//!   (ADR 0013 decision 3). Because the analysis core is stateless and the session
//!   is a separate seam, **Loro slots in as a Layer-1-internal change with no edit
//!   surface touched.**
//!
//! The contract is deliberately three coarse operations — **load / apply /
//! snapshot** — plus read accessors:
//!
//! - [`DocumentSession::apply`] advances state by a [`Edit`] (a char-range splice,
//!   the universal edit unit: `String` surgery now, Loro `Text.splice` later).
//! - [`DocumentSession::snapshot`] exports a persistable [`Snapshot`] — a
//!   **self-describing, opaque byte payload** so today's plain UTF-8 body and a
//!   future Loro blob are stored the same way and told apart on load.
//! - [`PlainTextSession::open`] / [`PlainTextSession::load`] construct a session
//!   from raw text or restore it from a [`Snapshot`].
//!
//! ## Not crossed in Phase 0
//! The session is an internal Rust seam (`rlib`); it carries **no** wasm/UniFFI
//! derives. The crossing — how a surface drives the session across the worker /
//! UniFFI boundary — is intentionally not frozen here (ADR 0014 decision 3); it
//! lands with the surface that drives it (Phase 1+), so the binding ABI isn't
//! committed before there's a consumer.

use serde::{Deserialize, Serialize};

use crate::Range;

/// A single text edit: replace the source characters in `range` with `insert`.
///
/// A splice is the universal edit unit. A plain insert is an empty `range`
/// (`start == end`) with non-empty `insert`; a plain delete is a non-empty
/// `range` with empty `insert`. Offsets are **character** offsets, per the crate
/// discipline, so the same edit replays identically across the wasm / UniFFI
/// boundary and maps directly onto Loro `Text::splice` later.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Edit {
    /// The half-open character range `[start, end)` replaced by `insert`.
    pub range: Range,
    /// The text spliced in where `range` was.
    pub insert: String,
}

/// The result of [`DocumentSession::apply`]: where the caret should land and the
/// revision the session advanced to.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct EditOutcome {
    /// The caret/selection after the splice — collapsed at the end of the
    /// inserted text. The surface uses it to place the caret.
    pub selection: Range,
    /// The session's revision after applying the edit (see
    /// [`DocumentSession::revision`]).
    pub revision: u64,
}

/// How a [`Snapshot`]'s bytes are encoded.
///
/// The tag lets a persisted blob describe itself, so the ADR 0013 migration can
/// tell a future Loro snapshot apart from today's plain-text body without an
/// out-of-band column. Today there is one known variant; Loro adds its own
/// (e.g. `loroSnapshot`) without changing the [`Snapshot`] shape.
///
/// Serialized **as its string tag** (`#[serde(from/into = "String")]`) rather
/// than a closed enum, so a snapshot written by a *newer* build with an unknown
/// tag still deserializes here — landing in [`SnapshotFormat::Other`] — instead
/// of failing to parse. That is what lets [`PlainTextSession::load`] reject it
/// with a typed [`SessionError::UnsupportedFormat`] (carrying the real tag)
/// across the Loro migration, rather than erroring out at deserialization.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(from = "String", into = "String")]
pub enum SnapshotFormat {
    /// The bytes are the document body as UTF-8 — today's whole-record body.
    PlainTextUtf8,
    /// A tag this build does not recognise, preserved verbatim so the snapshot
    /// round-trips and `load` can report the actual format it couldn't read.
    Other(String),
}

/// The wire tag for [`SnapshotFormat::PlainTextUtf8`].
const PLAIN_TEXT_UTF8_TAG: &str = "plainTextUtf8";

impl From<String> for SnapshotFormat {
    fn from(tag: String) -> Self {
        match tag.as_str() {
            PLAIN_TEXT_UTF8_TAG => SnapshotFormat::PlainTextUtf8,
            _ => SnapshotFormat::Other(tag),
        }
    }
}

impl From<SnapshotFormat> for String {
    fn from(format: SnapshotFormat) -> Self {
        match format {
            SnapshotFormat::PlainTextUtf8 => PLAIN_TEXT_UTF8_TAG.to_owned(),
            SnapshotFormat::Other(tag) => tag,
        }
    }
}

/// A persistable export of a session's state: a **self-describing, opaque byte
/// payload**.
///
/// The surface treats `bytes` as opaque and round-trips it through storage; only
/// the matching [`DocumentSession`] impl interprets it. Today the bytes are the
/// UTF-8 body; a Loro session would fill them with `LoroDoc::export(...)`. Keeping
/// the persisted form opaque from day one is what holds the surface contract
/// stable across the Loro swap.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// How `bytes` is encoded.
    pub format: SnapshotFormat,
    /// The opaque payload — interpreted only by the session impl that wrote it.
    pub bytes: Vec<u8>,
}

/// Why restoring a [`Snapshot`] failed.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum SessionError {
    /// The snapshot's [`SnapshotFormat`] is one this session impl can't read
    /// (e.g. a Loro blob handed to [`PlainTextSession`]). Carries the format name.
    UnsupportedFormat(String),
    /// The payload was the right format but malformed (e.g. non-UTF-8 bytes).
    InvalidPayload(String),
}

impl std::fmt::Display for SessionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SessionError::UnsupportedFormat(fmt) => write!(f, "unsupported snapshot format: {fmt}"),
            SessionError::InvalidPayload(why) => write!(f, "invalid snapshot payload: {why}"),
        }
    }
}

impl std::error::Error for SessionError {}

/// The stateful document seam over the stateless core.
///
/// An impl owns the live body and advances it via [`apply`](Self::apply); the
/// surface reads [`text`](Self::text) back to feed the pure analysis functions
/// (`segment`, `offset_map`, …). Construction (load-from-snapshot / open-from-text)
/// is impl-specific — see [`PlainTextSession::open`] / [`PlainTextSession::load`].
pub trait DocumentSession {
    /// The current materialized body — the input to the stateless analysis
    /// functions. Cheap (`&str`), so the surface can re-`segment`/`offset_map`
    /// on settle without copying the body across the seam.
    fn text(&self) -> &str;

    /// A monotonic local revision, starting at 0 and incremented on every
    /// successful [`apply`](Self::apply). It identifies *this* session's edit
    /// count; it is **not** a cross-peer version (Loro's version vector replaces
    /// it when concurrent merge becomes real).
    fn revision(&self) -> u64;

    /// Apply a splice, advancing the body and the revision. Out-of-range offsets
    /// are clamped to the body (mirroring `toggle_inline`), so a stale edit can
    /// never panic the session.
    fn apply(&mut self, edit: &Edit) -> EditOutcome;

    /// Export the current state as a persistable [`Snapshot`].
    fn snapshot(&self) -> Snapshot;
}

/// The plain-text [`DocumentSession`] for today: the body is a `String`, snapshots
/// are its UTF-8 bytes, and there is no concurrent-merge machinery (the #306
/// whole-record LWW merge reconciles divergence at the storage layer). This is the
/// impl Loro replaces — not augments — when ADR 0013 triggers.
#[derive(Clone, PartialEq, Eq, Debug, Default)]
pub struct PlainTextSession {
    text: String,
    revision: u64,
}

impl PlainTextSession {
    /// Open a fresh session over `text` — the common path: load a record's body
    /// into the editor. The revision starts at 0.
    pub fn open(text: &str) -> Self {
        Self {
            text: text.to_owned(),
            revision: 0,
        }
    }

    /// Restore a session from a persisted [`Snapshot`]. Fails if the snapshot is
    /// not a [`SnapshotFormat::PlainTextUtf8`] payload or its bytes are not valid
    /// UTF-8. The revision resets to 0 — a snapshot is a fresh starting point, not
    /// a resumed edit count.
    pub fn load(snapshot: &Snapshot) -> Result<Self, SessionError> {
        match &snapshot.format {
            SnapshotFormat::PlainTextUtf8 => {
                let text = String::from_utf8(snapshot.bytes.clone())
                    .map_err(|e| SessionError::InvalidPayload(e.to_string()))?;
                Ok(Self { text, revision: 0 })
            }
            // A snapshot written by a newer session (e.g. a Loro blob) — readable
            // enough to reject cleanly with the tag, not a hard parse failure.
            SnapshotFormat::Other(tag) => Err(SessionError::UnsupportedFormat(tag.clone())),
        }
    }
}

/// Byte index of the `char_off`-th character in `s`, or `s.len()` when `char_off`
/// is at/past the end. Used to translate the crate's character offsets into the
/// byte range `str::replace_range` needs (always on a char boundary).
fn byte_index(s: &str, char_off: usize) -> usize {
    s.char_indices()
        .nth(char_off)
        .map_or(s.len(), |(byte, _)| byte)
}

impl DocumentSession for PlainTextSession {
    fn text(&self) -> &str {
        &self.text
    }

    fn revision(&self) -> u64 {
        self.revision
    }

    fn apply(&mut self, edit: &Edit) -> EditOutcome {
        // Offsets are characters; translate the clamped char range to byte
        // indices and splice in place. This avoids rebuilding the whole body as
        // a `Vec<char>` per edit — the cost that bites once a surface drives the
        // session on the keystroke path.
        let char_len = self.text.chars().count();
        let start_char = (edit.range.start as usize).min(char_len);
        let end_char = (edit.range.end as usize).clamp(start_char, char_len);

        let byte_start = byte_index(&self.text, start_char);
        let byte_end = byte_index(&self.text, end_char);
        self.text.replace_range(byte_start..byte_end, &edit.insert);
        self.revision += 1;

        let caret = (start_char + edit.insert.chars().count()) as u32;
        EditOutcome {
            selection: Range {
                start: caret,
                end: caret,
            },
            revision: self.revision,
        }
    }

    fn snapshot(&self) -> Snapshot {
        Snapshot {
            format: SnapshotFormat::PlainTextUtf8,
            bytes: self.text.as_bytes().to_vec(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{offset_map, segment, MapOpts, SegmentOpts};

    /// A plain insert at the caret: empty range, non-empty insert.
    fn insert_at(at: u32, s: &str) -> Edit {
        Edit {
            range: Range { start: at, end: at },
            insert: s.to_owned(),
        }
    }

    #[test]
    fn open_exposes_the_body_and_starts_at_revision_zero() {
        let s = PlainTextSession::open("hello");
        assert_eq!(s.text(), "hello");
        assert_eq!(s.revision(), 0);
    }

    #[test]
    fn apply_inserts_and_advances_the_caret_and_revision() {
        let mut s = PlainTextSession::open("hi");
        let out = s.apply(&insert_at(2, " there"));
        assert_eq!(s.text(), "hi there");
        assert_eq!(s.revision(), 1);
        // caret collapses at the end of the inserted run (2 + len(" there") = 8)
        assert_eq!(out.selection, Range { start: 8, end: 8 });
        assert_eq!(out.revision, 1);
    }

    #[test]
    fn apply_replaces_a_range() {
        let mut s = PlainTextSession::open("the quick fox");
        // replace "quick" [4,9) with "slow"
        let out = s.apply(&Edit {
            range: Range { start: 4, end: 9 },
            insert: "slow".to_owned(),
        });
        assert_eq!(s.text(), "the slow fox");
        assert_eq!(out.selection, Range { start: 8, end: 8 });
    }

    #[test]
    fn apply_deletes_with_an_empty_insert() {
        let mut s = PlainTextSession::open("abcXYZdef");
        let out = s.apply(&Edit {
            range: Range { start: 3, end: 6 },
            insert: String::new(),
        });
        assert_eq!(s.text(), "abcdef");
        assert_eq!(out.selection, Range { start: 3, end: 3 });
    }

    #[test]
    fn apply_uses_character_offsets_not_bytes() {
        // "é€" is 2 chars but 5 UTF-8 bytes; inserting at char-offset 1 must land
        // between them, not mid-byte.
        let mut s = PlainTextSession::open("é€");
        s.apply(&insert_at(1, "X"));
        assert_eq!(s.text(), "éX€");
    }

    #[test]
    fn apply_clamps_out_of_range_offsets() {
        let mut s = PlainTextSession::open("hi");
        // both offsets past the end → clamp to [2,2), an append
        let out = s.apply(&Edit {
            range: Range { start: 5, end: 9 },
            insert: "!".to_owned(),
        });
        assert_eq!(s.text(), "hi!");
        assert_eq!(out.selection, Range { start: 3, end: 3 });
    }

    #[test]
    fn revision_is_monotonic_across_edits() {
        let mut s = PlainTextSession::open("");
        for (i, c) in "abc".chars().enumerate() {
            let out = s.apply(&insert_at(i as u32, &c.to_string()));
            assert_eq!(out.revision, i as u64 + 1);
        }
        assert_eq!(s.revision(), 3);
        assert_eq!(s.text(), "abc");
    }

    #[test]
    fn snapshot_round_trips_through_load() {
        let mut s = PlainTextSession::open("# Title\n\nbody **bold**");
        s.apply(&insert_at(s.text().chars().count() as u32, " more"));
        let snap = s.snapshot();
        assert_eq!(snap.format, SnapshotFormat::PlainTextUtf8);

        let restored = PlainTextSession::load(&snap).expect("plain-text snapshot loads");
        assert_eq!(restored.text(), s.text());
        // a snapshot is a fresh starting point — the edit count does not resume
        assert_eq!(restored.revision(), 0);
    }

    #[test]
    fn snapshot_bytes_are_the_utf8_body() {
        let s = PlainTextSession::open("héllo");
        assert_eq!(s.snapshot().bytes, "héllo".as_bytes());
    }

    #[test]
    fn load_rejects_non_utf8_payloads() {
        let bad = Snapshot {
            format: SnapshotFormat::PlainTextUtf8,
            bytes: vec![0xff, 0xfe, 0xfd],
        };
        let err = PlainTextSession::load(&bad).expect_err("invalid UTF-8 must fail");
        assert!(matches!(err, SessionError::InvalidPayload(_)));
    }

    #[test]
    fn plain_text_format_serializes_as_its_string_tag() {
        let snap = PlainTextSession::open("hi").snapshot();
        let json = serde_json::to_string(&snap).expect("serializes");
        assert!(json.contains(r#""format":"plainTextUtf8""#), "got {json}");
        // …and round-trips back to the typed variant.
        let back: Snapshot = serde_json::from_str(&json).expect("deserializes");
        assert_eq!(back.format, SnapshotFormat::PlainTextUtf8);
    }

    #[test]
    fn load_rejects_an_unknown_future_format_with_its_tag() {
        // A snapshot a newer build (e.g. a Loro session) wrote, read by this one:
        // it must still deserialize, then be rejected with the actual tag — not
        // fail to parse, which would defeat the typed UnsupportedFormat error.
        let json = r#"{"format":"loroSnapshot","bytes":[1,2,3]}"#;
        let snap: Snapshot = serde_json::from_str(json).expect("unknown format still deserializes");
        assert_eq!(
            snap.format,
            SnapshotFormat::Other("loroSnapshot".to_owned())
        );

        let err = PlainTextSession::load(&snap).expect_err("unknown format is rejected");
        assert_eq!(
            err,
            SessionError::UnsupportedFormat("loroSnapshot".to_owned())
        );
    }

    #[test]
    fn the_session_drives_the_stateless_core() {
        // The architectural point: the session owns state; the pure functions read
        // its text back. Build a heading via the session, then segment + map it.
        let mut s = PlainTextSession::open("");
        for (i, c) in "# Hi".chars().enumerate() {
            s.apply(&insert_at(i as u32, &c.to_string()));
        }
        let blocks = segment(s.text(), &SegmentOpts::default());
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].kind, crate::BlockKind::Heading);

        // offset_map round-trips on the session's current body.
        let map = offset_map(s.text(), &MapOpts::default());
        assert_eq!(map.source_len, 4);
    }
}
