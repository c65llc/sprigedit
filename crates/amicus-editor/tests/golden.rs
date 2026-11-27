//! Replays the language-neutral golden vectors (`tests/vectors.json`) against the
//! Rust core. The SAME file is the cross-platform conformance contract: the web
//! (wasm), Apple (Swift), and Android (Kotlin) bindings each replay it and assert
//! identical results (ADR 0012 / ADR 0014 decision: one shared test suite).

use amicus_editor::{
    canonicalise_headings, first_line_title, format_source, highlight_spans, insert_template,
    is_task_line, list_continuation, map_to_source, map_to_visual, offset_map, parse_gfm_table,
    parse_pp_block, parse_task_list, pp_block_fallback, rich_projection, rich_to_source,
    scratch_file_stem, segment, selection_context, serialize_gfm_table, source_to_rich,
    toggle_block, toggle_inline, toggle_task_line, BlockToggle, FormatOpts, HeadingStyle,
    HighlightOpts, InlineMark, InsertTemplate, MapOpts, OffsetMap, Range, RichOpts, RichRunKind,
    SegmentOpts,
};
use serde_json::Value;

/// A compact expectation for one [`richProjection`] run: its kind + class (the
/// offsets are pinned by the contiguity/coverage invariants and round-trip check,
/// so vectors stay hand-authorable) plus any substitution text.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExpectRun {
    kind: String,
    class: String,
    #[serde(default)]
    text: Option<String>,
}

/// The optional per-case grammar switches (#2674). The corpus pins the DEFAULT
/// grammar — a case that needs one turned on says so, and every field is off
/// when absent, so a vector authored before this existed replays unchanged.
#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct CaseOpts {
    #[serde(default)]
    soft_wrap: bool,
    #[serde(default)]
    marks_notation: bool,
    #[serde(default)]
    inline_math: bool,
    #[serde(default)]
    doc_start: bool,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    op: String,
    source: String,
    // segment + highlightSpans + selectionContext
    expect: Option<Value>,
    // offsetMap
    visual: Option<String>,
    // toggleInline + toggleBlock + selectionContext
    range: Option<Range>,
    mark: Option<InlineMark>,
    // toggleBlock
    kind: Option<BlockToggle>,
    expect_source: Option<String>,
    expect_selection: Option<Range>,
    // insertTemplate
    template: Option<InsertTemplate>,
    // formatSource (optional caret pin)
    caret: Option<u32>,
    expect_caret: Option<u32>,
    // canonicaliseHeadings: the target style (also reuses `expectSource`).
    style: Option<HeadingStyle>,
    // parseGfmTable: `expect` is the model object, or `expectNull: true`.
    // serializeGfmTable: parse then serialize, compare to `expectSource`.
    #[serde(default)]
    expect_null: bool,
    // richProjection: the concealed text, the affordance, and per-run kind/class.
    expect_text: Option<String>,
    expect_affordance: Option<String>,
    expect_runs: Option<Vec<ExpectRun>>,
    // toggleTaskLine: the task-line index to flip (also reuses `expectSource`).
    index: Option<i32>,
    // firstLineTitle: the keystroke's text (reuses `range`, `expectSource`,
    // `expectSelection`, `expectNull`).
    inserted: Option<String>,
    // richProjection: the grammar switches this case needs on (all off when
    // absent — see `CaseOpts`).
    #[serde(default)]
    opts: CaseOpts,
}

/// Reconstruct the visual projection from a map's visible runs.
fn visual_of(map: &OffsetMap, source: &str) -> String {
    let chars: Vec<char> = source.chars().collect();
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

/// The original cross-language vectors pin character ranges. UTF-16 ranges
/// are an additive binding field and have dedicated tests; omit them here so
/// existing clients can adopt the new field without rewriting the historical
/// corpus in lockstep.
fn without_utf16_ranges(mut value: Value) -> Value {
    if let Value::Array(items) = &mut value {
        for item in items {
            if let Value::Object(object) = item {
                object.remove("sourceUtf16");
                object.remove("rangeUtf16");
            }
        }
    }
    value
}

#[test]
fn golden_vectors_match() {
    let raw = include_str!("vectors.json");
    let cases: Vec<Case> = serde_json::from_str(raw).expect("vectors.json parses");
    assert!(
        cases.len() >= 281,
        "expected the full vector set, got {}",
        cases.len()
    );

    let mut failures = Vec::new();
    for c in &cases {
        match c.op.as_str() {
            "segment" => {
                let got = without_utf16_ranges(
                    serde_json::to_value(segment(&c.source, &SegmentOpts::default()))
                        .expect("blocks serialize"),
                );
                let want = c.expect.as_ref().expect("segment case has `expect`");
                if &got != want {
                    failures.push(format!(
                        "  [{}] segment {:?}\n    expected: {want}\n    got:      {got}",
                        c.name, c.source
                    ));
                }
            }
            "offsetMap" => {
                let map = offset_map(&c.source, &MapOpts::default());
                let want = c.visual.as_ref().expect("offsetMap case has `visual`");
                let got = visual_of(&map, &c.source);
                if &got != want {
                    failures.push(format!(
                        "  [{}] visual {:?}\n    expected: {want:?}\n    got:      {got:?}",
                        c.name, c.source
                    ));
                }
                if map.visual_len as usize != want.chars().count() {
                    failures.push(format!(
                        "  [{}] visual_len {} != {}",
                        c.name,
                        map.visual_len,
                        want.chars().count()
                    ));
                }
                // Round-trip identity on every VISIBLE source offset.
                for seg in &map.segments {
                    if !seg.visible {
                        continue;
                    }
                    for off in seg.source.start..seg.source.end {
                        let rt = map_to_source(&map, map_to_visual(&map, off));
                        if rt != off {
                            failures.push(format!("  [{}] round-trip off {off} → {rt}", c.name));
                        }
                    }
                }
                // Document edges.
                assert_eq!(map_to_visual(&map, map.source_len), map.visual_len);
                assert_eq!(map_to_source(&map, map.visual_len), map.source_len);
            }
            "toggleInline" => {
                let r = toggle_inline(
                    &c.source,
                    c.range.expect("toggleInline case has `range`"),
                    c.mark.expect("toggleInline case has `mark`"),
                );
                let ws = c.expect_source.as_ref().expect("has expectSource");
                let wsel = c.expect_selection.expect("has expectSelection");
                if &r.new_source != ws || r.selection != wsel {
                    failures.push(format!(
                        "  [{}] toggle {:?}\n    expected: {ws:?} sel {wsel:?}\n    got:      {:?} sel {:?}",
                        c.name, c.source, r.new_source, r.selection
                    ));
                }
            }
            "selectionContext" => {
                let got = serde_json::to_value(selection_context(
                    &c.source,
                    c.range.expect("selectionContext case has `range`"),
                ))
                .expect("context serializes");
                let want = c
                    .expect
                    .as_ref()
                    .expect("selectionContext case has `expect`");
                if &got != want {
                    failures.push(format!(
                        "  [{}] selectionContext {:?}\n    expected: {want}\n    got:      {got}",
                        c.name, c.source
                    ));
                }
            }
            // The ⏎ rule. `expectNull` is the fall-through — the surface inserts
            // its own newline — and is the reason this op reuses that flag
            // rather than an "unchanged source" sentinel: "no opinion" and "no
            // change" are different answers here.
            "listContinuation" => {
                let r = list_continuation(
                    &c.source,
                    c.range.expect("listContinuation case has `range`"),
                );
                match (r, c.expect_null) {
                    (None, true) => {}
                    (None, false) => failures.push(format!(
                        "  [{}] listContinuation {:?}\n    expected: {:?}\n    got:      null",
                        c.name, c.source, c.expect_source
                    )),
                    (Some(r), true) => failures.push(format!(
                        "  [{}] listContinuation {:?}\n    expected: null\n    got:      {:?}",
                        c.name, c.source, r.new_source
                    )),
                    (Some(r), false) => {
                        let ws = c.expect_source.as_ref().expect("has expectSource");
                        let wsel = c.expect_selection.expect("has expectSelection");
                        if &r.new_source != ws || r.selection != wsel {
                            failures.push(format!(
                                "  [{}] listContinuation {:?}\n    expected: {ws:?} sel {wsel:?}\n    got:      {:?} sel {:?}",
                                c.name, c.source, r.new_source, r.selection
                            ));
                        }
                    }
                }
            }
            "toggleBlock" => {
                let r = toggle_block(
                    &c.source,
                    c.range.expect("toggleBlock case has `range`"),
                    c.kind.expect("toggleBlock case has `kind`"),
                );
                let ws = c.expect_source.as_ref().expect("has expectSource");
                let wsel = c.expect_selection.expect("has expectSelection");
                if &r.new_source != ws || r.selection != wsel {
                    failures.push(format!(
                        "  [{}] toggleBlock {:?}\n    expected: {ws:?} sel {wsel:?}\n    got:      {:?} sel {:?}",
                        c.name, c.source, r.new_source, r.selection
                    ));
                }
            }
            "insertTemplate" => {
                let r = insert_template(
                    &c.source,
                    c.range.expect("insertTemplate case has `range`"),
                    c.template.expect("insertTemplate case has `template`"),
                );
                let ws = c.expect_source.as_ref().expect("has expectSource");
                let wsel = c.expect_selection.expect("has expectSelection");
                if &r.new_source != ws || r.selection != wsel {
                    failures.push(format!(
                        "  [{}] insertTemplate {:?}\n    expected: {ws:?} sel {wsel:?}\n    got:      {:?} sel {:?}",
                        c.name, c.source, r.new_source, r.selection
                    ));
                }
            }
            "highlightSpans" => {
                let spans = highlight_spans(&c.source, &HighlightOpts::default());
                let got =
                    without_utf16_ranges(serde_json::to_value(&spans).expect("spans serialize"));
                let want = c.expect.as_ref().expect("highlightSpans case has `expect`");
                if &got != want {
                    failures.push(format!(
                        "  [{}] highlightSpans {:?}\n    expected: {want}\n    got:      {got}",
                        c.name, c.source
                    ));
                }
                // Facade invariants (empty source yields no spans): sorted, contiguous,
                // total coverage == the source's char count.
                let mut pos = 0u32;
                for s in &spans {
                    if s.range.start != pos || s.range.end <= s.range.start {
                        failures.push(format!(
                            "  [{}] non-contiguous span {}..{} (expected start {pos})",
                            c.name, s.range.start, s.range.end
                        ));
                    }
                    pos = s.range.end;
                }
                if pos as usize != c.source.chars().count() {
                    failures.push(format!(
                        "  [{}] coverage {} != char count {}",
                        c.name,
                        pos,
                        c.source.chars().count()
                    ));
                }
            }
            "canonicaliseHeadings" => {
                let style = c.style.expect("canonicaliseHeadings case has `style`");
                let got = canonicalise_headings(&c.source, style);
                let ws = c.expect_source.as_ref().expect("has expectSource");
                if &got != ws {
                    failures.push(format!(
                        "  [{}] canonicaliseHeadings {:?} → {style:?}\n    expected: {ws:?}\n    got:      {got:?}",
                        c.name, c.source
                    ));
                }
                // idempotence is part of the contract for EVERY vector
                let again = canonicalise_headings(&got, style);
                if again != got {
                    failures.push(format!(
                        "  [{}] not idempotent: {got:?} → {again:?}",
                        c.name
                    ));
                }
            }
            "formatSource" => {
                let r = format_source(&c.source, &FormatOpts::default());
                let ws = c.expect_source.as_ref().expect("has expectSource");
                if &r.new_source != ws {
                    failures.push(format!(
                        "  [{}] formatSource {:?}\n    expected: {ws:?}\n    got:      {:?}",
                        c.name, c.source, r.new_source
                    ));
                }
                // idempotence is part of the contract for EVERY vector
                let again = format_source(&r.new_source, &FormatOpts::default());
                if again.new_source != r.new_source {
                    failures.push(format!(
                        "  [{}] not idempotent: {:?} → {:?}",
                        c.name, r.new_source, again.new_source
                    ));
                }
                // map invariants: segments partition original AND formatted
                let (mut s_pos, mut v_pos) = (0u32, 0u32);
                for seg in &r.map.segments {
                    if seg.source.start != s_pos || seg.visual.start != v_pos {
                        failures.push(format!("  [{}] non-contiguous format map", c.name));
                        break;
                    }
                    s_pos = seg.source.end;
                    v_pos = seg.visual.end;
                }
                if s_pos != r.map.source_len || v_pos != r.map.visual_len {
                    failures.push(format!("  [{}] format map does not cover", c.name));
                }
                if s_pos as usize != c.source.chars().count()
                    || v_pos as usize != r.new_source.chars().count()
                {
                    failures.push(format!("  [{}] format map lengths wrong", c.name));
                }
                // optional caret pin
                if let (Some(caret), Some(want)) = (c.caret, c.expect_caret) {
                    let got = map_to_visual(&r.map, caret);
                    if got != want {
                        failures.push(format!(
                            "  [{}] caret {caret} → {got} (expected {want})",
                            c.name
                        ));
                    }
                }
            }
            "parseGfmTable" => {
                let table = parse_gfm_table(&c.source);
                if c.expect_null {
                    if table.is_some() {
                        failures.push(format!(
                            "  [{}] parseGfmTable {:?} expected null, got a table",
                            c.name, c.source
                        ));
                    }
                } else {
                    let got = serde_json::to_value(&table).expect("table serializes");
                    let want = c.expect.as_ref().expect("parseGfmTable case has `expect`");
                    if &got != want {
                        failures.push(format!(
                            "  [{}] parseGfmTable {:?}\n    expected: {want}\n    got:      {got}",
                            c.name, c.source
                        ));
                    }
                }
            }
            "serializeGfmTable" => {
                // parse → serialize → expect canonical source; then assert
                // parse ∘ serialize identity + serialize idempotence (the
                // contract every binding replays).
                let table = parse_gfm_table(&c.source).expect("serializeGfmTable source parses");
                let out = serialize_gfm_table(&table);
                let want = c
                    .expect_source
                    .as_ref()
                    .expect("serializeGfmTable case has `expectSource`");
                if &out != want {
                    failures.push(format!(
                        "  [{}] serializeGfmTable {:?}\n    expected: {want:?}\n    got:      {out:?}",
                        c.name, c.source
                    ));
                }
                let reparsed = parse_gfm_table(&out).expect("serialized output reparses");
                if reparsed != table {
                    failures.push(format!("  [{}] parse∘serialize not identity", c.name));
                }
                let again = serialize_gfm_table(&reparsed);
                if again != out {
                    failures.push(format!("  [{}] serialize not idempotent", c.name));
                }
            }
            "richProjection" => {
                let p = rich_projection(
                    &c.source,
                    &RichOpts {
                        soft_wrap: c.opts.soft_wrap,
                        marks_notation: c.opts.marks_notation,
                        inline_math: c.opts.inline_math,
                        doc_start: c.opts.doc_start,
                        ..RichOpts::default()
                    },
                );
                // The concealed/substituted presentation text.
                if let Some(t) = &c.expect_text {
                    if &p.text != t {
                        failures.push(format!(
                            "  [{}] richProjection text\n    expected: {t:?}\n    got:      {:?}",
                            c.name, p.text
                        ));
                    }
                }
                // The block-level affordance (none/table/codeFence/image).
                if let Some(a) = &c.expect_affordance {
                    let got = serde_json::to_value(p.affordance).expect("affordance serializes");
                    if got != Value::String(a.clone()) {
                        failures.push(format!(
                            "  [{}] richProjection affordance expected {a:?}, got {got}",
                            c.name
                        ));
                    }
                }
                // Per-run kind + class + substitution text (offsets pinned below).
                if let Some(runs) = &c.expect_runs {
                    if runs.len() != p.runs.len() {
                        failures.push(format!(
                            "  [{}] richProjection run count {} != {}",
                            c.name,
                            p.runs.len(),
                            runs.len()
                        ));
                    } else {
                        for (i, (er, run)) in runs.iter().zip(&p.runs).enumerate() {
                            let gk = serde_json::to_value(run.kind).expect("kind serializes");
                            let gc = serde_json::to_value(run.class).expect("class serializes");
                            if gk != Value::String(er.kind.clone())
                                || gc != Value::String(er.class.clone())
                                || run.text != er.text
                            {
                                failures.push(format!(
                                    "  [{}] richProjection run {i}\n    expected: {} {} {:?}\n    got:      {gk} {gc} {:?}",
                                    c.name, er.kind, er.class, er.text, run.text
                                ));
                            }
                        }
                    }
                }
                // Invariants: source runs partition [0, source_len), rich runs
                // partition [0, rich_len), copied/substituted slices rebuild text.
                let chars: Vec<char> = c.source.chars().collect();
                let (mut s_pos, mut r_pos) = (0u32, 0u32);
                let mut rebuilt = String::new();
                for run in &p.runs {
                    if run.source.start != s_pos || run.rich.start != r_pos {
                        failures.push(format!("  [{}] richProjection non-contiguous run", c.name));
                        break;
                    }
                    s_pos = run.source.end;
                    r_pos = run.rich.end;
                    match run.kind {
                        RichRunKind::Copied => {
                            for i in run.source.start..run.source.end {
                                rebuilt.push(chars[i as usize]);
                            }
                        }
                        RichRunKind::Concealed => {}
                        RichRunKind::Substituted => {
                            rebuilt.push_str(run.text.as_deref().unwrap_or(""))
                        }
                    }
                }
                if s_pos != p.source_len || r_pos != p.rich_len {
                    failures.push(format!("  [{}] richProjection runs do not cover", c.name));
                }
                if rebuilt != p.text {
                    failures.push(format!(
                        "  [{}] richProjection text != rebuilt runs",
                        c.name
                    ));
                }
                // Round-trip identity on every caret-occupiable (copied) offset.
                for run in &p.runs {
                    if run.kind != RichRunKind::Copied {
                        continue;
                    }
                    for off in run.source.start..run.source.end {
                        let rt = rich_to_source(&p, source_to_rich(&p, off));
                        if rt != off {
                            failures.push(format!(
                                "  [{}] richProjection round-trip {off} → {rt}",
                                c.name
                            ));
                        }
                    }
                }
            }
            "isTaskLine" => {
                let got = is_task_line(&c.source);
                let want = c
                    .expect
                    .as_ref()
                    .and_then(Value::as_bool)
                    .expect("isTaskLine case has a boolean `expect`");
                if got != want {
                    failures.push(format!(
                        "  [{}] isTaskLine {:?} expected {want}, got {got}",
                        c.name, c.source
                    ));
                }
            }
            "parseTaskList" => {
                // `expect` is the `TaskListItem[]` array, or JSON `null` (which
                // serde reads back into `c.expect == None`).
                let got =
                    serde_json::to_value(parse_task_list(&c.source)).expect("items serialize");
                let want = c.expect.clone().unwrap_or(Value::Null);
                if got != want {
                    failures.push(format!(
                        "  [{}] parseTaskList {:?}\n    expected: {want}\n    got:      {got}",
                        c.name, c.source
                    ));
                }
            }
            "toggleTaskLine" => {
                let index = c.index.expect("toggleTaskLine case has `index`");
                let out = toggle_task_line(&c.source, index);
                let want = c
                    .expect_source
                    .as_ref()
                    .expect("toggleTaskLine case has `expectSource`");
                if &out != want {
                    failures.push(format!(
                        "  [{}] toggleTaskLine {:?} @ {index}\n    expected: {want:?}\n    got:      {out:?}",
                        c.name, c.source
                    ));
                }
            }
            "parsePpBlock" => {
                // `expect` is the serialized `PpBlock` record, or JSON `null`
                // for a non-/malformed pp-block (the parseTaskList convention).
                let parsed = parse_pp_block(&c.source);
                let got = serde_json::to_value(&parsed).expect("pp-block serializes");
                let want = c.expect.clone().unwrap_or(Value::Null);
                if got != want {
                    failures.push(format!(
                        "  [{}] parsePpBlock {:?}\n    expected: {want}\n    got:      {got}",
                        c.name, c.source
                    ));
                }
                // `pp_block_fallback` must mirror the parsed block's fallback.
                let fb = pp_block_fallback(&c.source);
                if fb != parsed.map(|b| b.fallback) {
                    failures.push(format!("  [{}] ppBlockFallback != parse fallback", c.name));
                }
            }
            "firstLineTitle" => {
                let r = first_line_title(
                    &c.source,
                    c.range.expect("firstLineTitle case has `range`"),
                    c.inserted
                        .as_deref()
                        .expect("firstLineTitle case has `inserted`"),
                );
                match (r, c.expect_null) {
                    (None, true) => {}
                    (None, false) => failures.push(format!(
                        "  [{}] firstLineTitle {:?}\n    expected: {:?}\n    got:      null",
                        c.name, c.source, c.expect_source
                    )),
                    (Some(r), true) => failures.push(format!(
                        "  [{}] firstLineTitle {:?}\n    expected: null\n    got:      {:?}",
                        c.name, c.source, r.new_source
                    )),
                    (Some(r), false) => {
                        let ws = c.expect_source.as_ref().expect("has expectSource");
                        let wsel = c.expect_selection.expect("has expectSelection");
                        if &r.new_source != ws || r.selection != wsel {
                            failures.push(format!(
                                "  [{}] firstLineTitle {:?}\n    expected: {ws:?} sel {wsel:?}\n    got:      {:?} sel {:?}",
                                c.name, c.source, r.new_source, r.selection
                            ));
                        }
                    }
                }
            }
            "scratchFileStem" => {
                let got = scratch_file_stem(&c.source);
                let want = if c.expect_null {
                    None
                } else {
                    Some(
                        c.expect
                            .as_ref()
                            .and_then(Value::as_str)
                            .expect("scratchFileStem case has a string `expect`")
                            .to_string(),
                    )
                };
                if got != want {
                    failures.push(format!(
                        "  [{}] scratchFileStem {:?}\n    expected: {want:?}\n    got:      {got:?}",
                        c.name, c.source
                    ));
                }
            }
            other => failures.push(format!("  [{}] unknown op {other:?}", c.name)),
        }
    }

    assert!(
        failures.is_empty(),
        "golden vector mismatches:\n{}",
        failures.join("\n")
    );
}
