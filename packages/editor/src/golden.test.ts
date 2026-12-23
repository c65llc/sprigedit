// Replays the amicus-editor golden vectors (`crates/amicus-editor/tests/vectors.json`)
// against the SHIPPED wasm binding (`@sprigedit/editor-wasm`) — the wasm half of the
// cross-platform conformance contract (ADR 0012 decision 4, #313). The Rust side
// replays the same file in `crates/amicus-editor/tests/golden.rs`; this suite proves
// the wasm marshalling (tsify-next typed boundary) returns identical values, char
// offsets included.
//
// The amicus-editor fixtures predate the unified `{name, op, input, expect}` schema
// (the suite's conformance docs), so this mirrors `golden.rs`'s op-specific
// fields directly instead of going through `@amicus/core/conformance`'s registry.
// Unlike the browser path (async `init()` fetching the .wasm via `import.meta.url`),
// node can instantiate the committed artifact synchronously via `initSync` + bytes.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  initSync,
  segment,
  offsetMap,
  mapToVisual,
  mapToSource,
  toggleInline,
  toggleBlock,
  listContinuation,
  firstLineTitle,
  taskMarkerSpace,
  scratchFileStem,
  insertTemplate,
  selectionContext,
  highlightSpans,
  richProjection,
  sourceToRich,
  richToSource,
  formatSource,
  canonicaliseHeadings,
  parseGfmTable,
  serializeGfmTable,
  parsePpBlock,
  ppBlockFallback,
  isTaskLine,
  parseTaskList,
  toggleTaskLine,
  type BlockToggle,
  type GfmTable,
  type HeadingStyle,
  type InlineMark,
  type InsertTemplate,
  type Range,
} from '@sprigedit/editor-wasm';

// Repo root is three levels up (src → editor → packages → root).
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

initSync({ module: readFileSync(resolve(repoRoot, 'packages/editor-wasm/pkg/amicus_editor_bg.wasm')) });

/** One golden vector in the amicus-editor (pre-#313-schema) shape. */
interface EditorCase {
  readonly name: string;
  readonly op: string;
  readonly source: string;
  /** segment + highlightSpans + selectionContext */
  readonly expect?: unknown;
  /** offsetMap */
  readonly visual?: string;
  /** toggleInline + toggleBlock + selectionContext */
  readonly range?: Range;
  readonly mark?: InlineMark;
  /** toggleBlock */
  readonly kind?: BlockToggle;
  readonly expectSource?: string;
  readonly expectSelection?: Range;
  /** insertTemplate */
  readonly template?: InsertTemplate;
  /** formatSource (optional caret pin) */
  readonly caret?: number;
  readonly expectCaret?: number;
  /** canonicaliseHeadings (036 · R19): the target style; reuses `expectSource` */
  readonly style?: HeadingStyle;
  /** parseGfmTable: `expect` is the model, or `expectNull` true */
  readonly expectNull?: boolean;
  /** richProjection: concealed text, affordance, and per-run kind/class */
  readonly expectText?: string;
  readonly expectAffordance?: string;
  readonly expectRuns?: ReadonlyArray<{ kind: string; class: string; text?: string }>;
  /** toggleTaskLine: the task-line index to flip (also reuses `expectSource`) */
  readonly index?: number;
  // firstLineTitle: the keystroke's text (reuses range / expectSource /
  // expectSelection / expectNull).
  readonly inserted?: string;
  /**
   * The grammar switches this case needs on (#2674). Absent — the corpus's
   * normal state — means every switch off, so a vector authored before this
   * existed replays unchanged.
   */
  readonly opts?: {
    readonly softWrap?: boolean;
    readonly marksNotation?: boolean;
    readonly inlineMath?: boolean;
    readonly docStart?: boolean;
  };
}

const cases = JSON.parse(
  readFileSync(resolve(repoRoot, 'crates/amicus-editor/tests/vectors.json'), 'utf8'),
) as EditorCase[];

// Canonical JSON form (keys sorted, `undefined` dropped) — the same structural
// value-equality `serde_json::Value` gives the Rust replay, mirrored from
// `@amicus/core/conformance`. An absent optional (e.g. a span with no
// `headingLevel`) matches whether the binding omits the key or leaves it undefined.
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      const v = obj[key];
      if (v !== undefined) out[key] = canonical(v);
    }
    return out;
  }
  return value;
};

// The historical vectors pin character ranges. The Rust boundary now also
// exposes precomputed UTF-16 ranges for native/web consumers; those additive
// fields have dedicated adapter/property tests and are intentionally omitted
// from this legacy corpus comparison, matching golden.rs.
const withoutUtf16Ranges = (value: unknown): unknown => {
  if (!Array.isArray(value)) return value;
  const items: unknown[] = value;
  return items.map((item): unknown => {
    if (item === null || typeof item !== 'object') return item;
    const copy = { ...(item as Record<string, unknown>) };
    delete copy.sourceUtf16;
    delete copy.rangeUtf16;
    return copy;
  });
};

const TAB_WIDTH = 4;
/**
 * The golden corpus predates design 014 and pins the DEFAULT grammar, which is
 * the point: turning notation or inline math on must be a decision, never a
 * side effect. Cases for the new grammars carry their own opts.
 */
const GRAMMAR_OFF = {
  marksNotation: false,
  inlineMath: false,
  softWrap: false,
  docStart: false,
} as const;
const charCount = (s: string): number => [...s].length;

describe('amicus-editor golden vectors replay clean on the wasm binding', () => {
  it('carries the full vector set', () => {
    // Mirrors the floor `golden.rs` asserts, so a dropped fixture fails here too.
    expect(cases.length).toBeGreaterThanOrEqual(281);
  });

  for (const c of cases) {
    it(c.name, () => {
      switch (c.op) {
        case 'segment': {
          const got = segment(c.source, { tabWidth: TAB_WIDTH }).blocks;
          expect(canonical(withoutUtf16Ranges(got))).toEqual(canonical(c.expect));
          break;
        }
        case 'offsetMap': {
          const map = offsetMap(c.source, { tabWidth: TAB_WIDTH });
          const chars = [...c.source];
          const visual = map.segments
            .filter((s) => s.visible)
            .map((s) => chars.slice(s.source.start, s.source.end).join(''))
            .join('');
          expect(visual).toBe(c.visual);
          expect(map.visualLen).toBe(charCount(c.visual ?? ''));
          // Round-trip identity on every VISIBLE source offset.
          for (const s of map.segments) {
            if (!s.visible) continue;
            for (let off = s.source.start; off < s.source.end; off++) {
              expect(mapToSource(map, mapToVisual(map, off))).toBe(off);
            }
          }
          // Document edges.
          expect(mapToVisual(map, map.sourceLen)).toBe(map.visualLen);
          expect(mapToSource(map, map.visualLen)).toBe(map.sourceLen);
          break;
        }
        case 'toggleInline': {
          if (c.range === undefined || c.mark === undefined) throw new Error('toggleInline case missing range/mark');
          const r = toggleInline(c.source, c.range, c.mark);
          expect(r.newSource).toBe(c.expectSource);
          expect(canonical(r.selection)).toEqual(canonical(c.expectSelection));
          break;
        }
        case 'selectionContext': {
          if (c.range === undefined) throw new Error('selectionContext case missing range');
          const got = selectionContext(c.source, c.range);
          expect(canonical(got)).toEqual(canonical(c.expect));
          break;
        }
        case 'toggleBlock': {
          if (c.range === undefined || c.kind === undefined) throw new Error('toggleBlock case missing range/kind');
          const r = toggleBlock(c.source, c.range, c.kind);
          expect(r.newSource).toBe(c.expectSource);
          expect(canonical(r.selection)).toEqual(canonical(c.expectSelection));
          break;
        }
        case 'listContinuation': {
          if (c.range === undefined) throw new Error('listContinuation case missing range');
          const r = listContinuation(c.source, c.range);
          if (c.expectNull === true) {
            // `null` is the fall-through — the surface inserts its own newline
            // — and is a DIFFERENT answer from "source unchanged".
            expect(r).toBeUndefined();
            break;
          }
          if (r === undefined) throw new Error('listContinuation returned no edit');
          expect(r.newSource).toBe(c.expectSource);
          expect(canonical(r.selection)).toEqual(canonical(c.expectSelection));
          break;
        }
        case 'firstLineTitle': {
          if (c.range === undefined || c.inserted === undefined) {
            throw new Error('firstLineTitle case missing range/inserted');
          }
          const r = firstLineTitle(c.source, c.range, c.inserted);
          if (c.expectNull === true) {
            // `null` is "insert it as it is" — a DIFFERENT answer from an
            // unchanged source, as with listContinuation.
            expect(r).toBeUndefined();
            break;
          }
          if (r === undefined) throw new Error('firstLineTitle returned no edit');
          expect(r.newSource).toBe(c.expectSource);
          expect(canonical(r.selection)).toEqual(canonical(c.expectSelection));
          break;
        }
        case 'scratchFileStem': {
          const stem = scratchFileStem(c.source);
          if (c.expectNull === true) {
            expect(stem).toBeUndefined();
            break;
          }
          expect(stem).toBe(c.expect);
          break;
        }
        case 'insertTemplate': {
          if (c.range === undefined || c.template === undefined)
            throw new Error('insertTemplate case missing range/template');
          const r = insertTemplate(c.source, c.range, c.template);
          expect(r.newSource).toBe(c.expectSource);
          expect(canonical(r.selection)).toEqual(canonical(c.expectSelection));
          break;
        }
        case 'highlightSpans': {
          const spans = highlightSpans(c.source, GRAMMAR_OFF).spans;
          expect(canonical(withoutUtf16Ranges(spans))).toEqual(canonical(c.expect));
          // Facade invariants (empty source yields no spans): sorted, contiguous, total
          // coverage == the source's CHAR count (not UTF-16 length).
          let pos = 0;
          for (const s of spans) {
            expect(s.range.start).toBe(pos);
            expect(s.range.end).toBeGreaterThan(s.range.start);
            pos = s.range.end;
          }
          expect(pos).toBe(charCount(c.source));
          break;
        }
        case 'canonicaliseHeadings': {
          if (c.style === undefined) throw new Error('canonicaliseHeadings case missing style');
          const got = canonicaliseHeadings(c.source, c.style);
          expect(got).toBe(c.expectSource);
          // idempotence is part of the contract for every vector
          expect(canonicaliseHeadings(got, c.style)).toBe(got);
          break;
        }
        case 'formatSource': {
          const r = formatSource(c.source, { tabWidth: TAB_WIDTH });
          expect(r.newSource).toBe(c.expectSource);
          // idempotence is part of the contract for every vector
          expect(formatSource(r.newSource, { tabWidth: TAB_WIDTH }).newSource).toBe(r.newSource);
          // the original→formatted map partitions both texts
          let sPos = 0;
          let vPos = 0;
          for (const s of r.map.segments) {
            expect(s.source.start).toBe(sPos);
            expect(s.visual.start).toBe(vPos);
            sPos = s.source.end;
            vPos = s.visual.end;
          }
          expect(sPos).toBe(charCount(c.source));
          expect(vPos).toBe(charCount(r.newSource));
          if (c.caret !== undefined && c.expectCaret !== undefined) {
            expect(mapToVisual(r.map, c.caret)).toBe(c.expectCaret);
          }
          break;
        }
        case 'parseGfmTable': {
          const table = parseGfmTable(c.source);
          if (c.expectNull) {
            expect(table).toBeUndefined();
          } else {
            expect(canonical(table)).toEqual(canonical(c.expect));
          }
          break;
        }
        case 'serializeGfmTable': {
          // parse → serialize → expect canonical source; then parse∘serialize
          // identity + serialize idempotence (the binding-replayed contract).
          const table = parseGfmTable(c.source);
          expect(table).not.toBeUndefined();
          const out = serializeGfmTable(table as GfmTable);
          expect(out).toBe(c.expectSource);
          const reparsed = parseGfmTable(out);
          expect(canonical(reparsed)).toEqual(canonical(table));
          expect(serializeGfmTable(reparsed as GfmTable)).toBe(out);
          break;
        }
        case 'richProjection': {
          const p = richProjection(c.source, {
            tabWidth: TAB_WIDTH,
            taskCapture: false,
            ...GRAMMAR_OFF,
            // A case may raise one switch for itself (#2674 authored the first).
            marksNotation: c.opts?.marksNotation ?? false,
            inlineMath: c.opts?.inlineMath ?? false,
            softWrap: c.opts?.softWrap ?? false,
            docStart: c.opts?.docStart ?? false,
            footnoteLabels: [],
          });
          if (c.expectText !== undefined) expect(p.text).toBe(c.expectText);
          if (c.expectAffordance !== undefined) expect(p.affordance).toBe(c.expectAffordance);
          if (c.expectRuns !== undefined) {
            expect(p.runs.length).toBe(c.expectRuns.length);
            p.runs.forEach((run, i) => {
              const er = c.expectRuns?.[i];
              expect(run.kind).toBe(er?.kind);
              expect(run.class).toBe(er?.class);
              expect(run.text ?? undefined).toBe(er?.text);
            });
          }
          // Invariants: source runs partition [0, sourceLen), rich runs partition
          // [0, richLen), copied/substituted slices rebuild text.
          const chars = [...c.source];
          let sPos = 0;
          let rPos = 0;
          let rebuilt = '';
          for (const run of p.runs) {
            expect(run.source.start).toBe(sPos);
            expect(run.rich.start).toBe(rPos);
            sPos = run.source.end;
            rPos = run.rich.end;
            if (run.kind === 'copied') rebuilt += chars.slice(run.source.start, run.source.end).join('');
            else if (run.kind === 'substituted') rebuilt += run.text ?? '';
          }
          expect(sPos).toBe(p.sourceLen);
          expect(rPos).toBe(p.richLen);
          expect(rebuilt).toBe(p.text);
          // Round-trip identity on every caret-occupiable (copied) source offset.
          for (const run of p.runs) {
            if (run.kind !== 'copied') continue;
            for (let off = run.source.start; off < run.source.end; off++) {
              expect(richToSource(p, sourceToRich(p, off))).toBe(off);
            }
          }
          break;
        }
        case 'isTaskLine': {
          expect(isTaskLine(c.source)).toBe(c.expect as boolean);
          break;
        }
        case 'parseTaskList': {
          // `expect` is the `TaskListItem[]`, or `null` (the wasm `items` field).
          expect(canonical(parseTaskList(c.source).items ?? null)).toEqual(canonical(c.expect ?? null));
          break;
        }
        case 'toggleTaskLine': {
          if (c.index === undefined) throw new Error('toggleTaskLine case missing index');
          expect(toggleTaskLine(c.source, c.index)).toBe(c.expectSource);
          break;
        }
        case 'parsePpBlock': {
          // `expect` is the serialized `PpBlock`, or `null` for a non-/malformed
          // pp-block (B3 #1625). `Option<PpBlock>` crosses wasm as `undefined`.
          const parsed = parsePpBlock(c.source) ?? null;
          expect(canonical(parsed)).toEqual(canonical(c.expect ?? null));
          expect(ppBlockFallback(c.source) ?? null).toEqual(parsed === null ? null : parsed.fallback);
          break;
        }
        default:
          throw new Error(`golden vectors: no runner for op ${JSON.stringify(c.op)}`);
      }
    });
  }
});

describe('task-marker-space portable vectors (#2953)', () => {
  const vectors = JSON.parse(
    readFileSync(resolve(repoRoot, 'crates/amicus-editor/tests/task-marker-space-vectors.json'), 'utf8'),
  ) as readonly Omit<EditorCase, 'op'>[];
  for (const c of vectors) {
    it(c.name, () => {
      if (c.range === undefined || c.inserted === undefined) throw new Error('Missing typing input');
      const result = taskMarkerSpace(c.source, c.range, c.inserted);
      if (c.expectNull) expect(result ?? null).toBeNull();
      else expect(result).toEqual({ newSource: c.expectSource, selection: c.expectSelection });
    });
  }
});
