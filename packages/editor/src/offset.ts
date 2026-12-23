// The character→UTF-16 offset adapter, shared by every app that wires Visual
// mode (#410 / ADR 0014). Pure — no wasm, no DOM — so it's unit-tested directly.
//
// `@sprigedit/editor-wasm` `segment()` reports **character** offsets; CodeMirror
// positions are **UTF-16 code-unit** offsets. They coincide for BMP text and
// diverge only on astral characters (emoji, etc.).

/**
 * A block's half-open range in **CodeMirror (UTF-16)** positions. Structurally
 * identical to `@amicus/ui`'s `VisualBlock`, defined here so this package needs
 * no dependency on the React UI library (structural typing keeps them
 * interchangeable at the `<MarkdownEditor visual={…}>` boundary).
 */
export interface VisualBlock {
  /** Block start, in CM document positions. */
  readonly start: number;
  /** Block end, in CM document positions. */
  readonly end: number;
  /**
   * The block's structural kind, carried straight through from the core.
   *
   * Added by 033 · finding 10: the caret-block boundary is now drawn for the
   * kinds whose extent is AMBIGUOUS rather than for every kind, and the web had
   * no way to ask. Required here, where the blocks are really produced, so the
   * answer cannot go missing on the one path that matters.
   */
  readonly kind: CoreBlock['kind'];
}

/** A block's character-offset range as the editor core reports it. */
export interface CoreBlock {
  readonly sourceRange: { readonly start: number; readonly end: number };
  /**
   * The core's `BlockKind`, restated here rather than imported so this module
   * stays pure (no wasm import) — the same reason `OffsetRange` is redefined
   * below. The wasm facade's union is the authority; a drift shows up as a type
   * error at the call site in `index.ts`.
   */
  readonly kind: 'heading' | 'paragraph' | 'list' | 'code' | 'table' | 'quote' | 'ppBlock';
}

/**
 * A half-open `[start, end)` offset range — character offsets on the core side,
 * UTF-16 code units on the CodeMirror side. Structurally identical to the wasm
 * facade's `Range`, redefined here so this module stays pure (no wasm import).
 */
export interface OffsetRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Per-character-index → UTF-16-code-unit-offset table for `source`. The last
 * entry is the total UTF-16 length.
 */
export const charToUtf16 = (source: string): number[] => {
  const map: number[] = [];
  let u16 = 0;
  for (const ch of source) {
    map.push(u16);
    u16 += ch.length; // 1 for BMP, 2 for a surrogate pair
  }
  map.push(u16);
  return map;
};

/**
 * Convert editor-core character-offset block ranges to CodeMirror (UTF-16)
 * positions — the `segment` half of `VisualModeOptions`.
 */
export const toCmBlocks = (blocks: readonly CoreBlock[], source: string): VisualBlock[] => {
  const map = charToUtf16(source); // always ≥1 entry (the trailing length)
  // `map` is non-empty and the index is clamped into range, so the lookup is
  // total — the cast documents that for `noUncheckedIndexedAccess` (block
  // offsets are never negative).
  const at = (charOffset: number): number => map[Math.min(charOffset, map.length - 1)] as number;
  return blocks.map((b) => ({ start: at(b.sourceRange.start), end: at(b.sourceRange.end), kind: b.kind }));
};

/**
 * Convert a core **character**-offset range to a CodeMirror (**UTF-16**) range —
 * how a `selection`/`toggle_*` result maps back onto the live editor. Offsets
 * are clamped to the source length (the core never reports out-of-range values;
 * clamping just keeps the function total).
 */
export const toCmRange = (range: OffsetRange, source: string): OffsetRange => {
  const map = charToUtf16(source);
  const at = (charOffset: number): number => map[Math.min(Math.max(charOffset, 0), map.length - 1)] as number; // total (see toCmBlocks)
  return { start: at(range.start), end: at(range.end) };
};

/**
 * Convert a CodeMirror (**UTF-16**) range to core **character** offsets — how a
 * live CM selection feeds `selection_context`/`toggle_*`. An offset that lands
 * mid-surrogate-pair (CM never produces one) rounds up to the next character
 * boundary; out-of-range offsets clamp to the source length.
 */
export const toCharRange = (range: OffsetRange, source: string): OffsetRange => {
  let chars = 0;
  let u16 = 0;
  let start = -1;
  let end = -1;
  for (const ch of source) {
    if (start < 0 && u16 >= range.start) start = chars;
    if (end < 0 && u16 >= range.end) end = chars;
    if (start >= 0 && end >= 0) break;
    u16 += ch.length; // 1 for BMP, 2 for a surrogate pair
    chars += 1;
  }
  // Anything unresolved sits at (or past) the end of the source.
  return { start: start < 0 ? chars : start, end: end < 0 ? chars : end };
};

/**
 * The token classification of one highlight span — structurally identical to
 * `@sprigedit/editor-wasm`'s `HighlightClass` AND `@amicus/ui`'s `RichSpanKind`,
 * redefined here so this module stays pure (no wasm import) while remaining
 * assignable at both boundaries (the same convention as {@link VisualBlock}).
 */
export type RichSpanKind =
  | 'headingMarker'
  | 'headingText'
  | 'boldDelimiter'
  | 'boldContent'
  | 'italicDelimiter'
  | 'italicContent'
  | 'strikeDelimiter'
  | 'strikeContent'
  | 'linkBracket'
  | 'linkText'
  | 'linkUrl'
  | 'wikilinkBracket'
  | 'wikilinkTarget'
  | 'wikilinkText'
  | 'inlineCodeDelimiter'
  | 'codeFence'
  | 'codeContent'
  | 'quoteMarker'
  | 'quoteText'
  | 'listMarker'
  | 'horizontalRule'
  | 'tablePipe'
  | 'tableSeparator'
  | 'tableHeaderCell'
  | 'tableCell'
  | 'hashtag'
  // design 014 — marks, footnotes, frontmatter, math
  | 'markDelimiter'
  | 'highlightContent'
  | 'superscriptContent'
  | 'subscriptContent'
  | 'footnoteRef'
  | 'footnoteDefMarker'
  | 'frontmatterFence'
  | 'frontmatterKey'
  | 'frontmatterValue'
  | 'mathDelimiter'
  | 'mathContent'
  | 'bodyText';

/** One classified span as the editor core reports it (character offsets). */
export interface CoreHighlightSpan {
  readonly range: { readonly start: number; readonly end: number };
  readonly kind: RichSpanKind;
  /** Heading level 1–6 when `kind` is `'headingText'`. */
  readonly headingLevel?: number;
}

/**
 * One classified span in **CodeMirror (UTF-16)** offsets — the shape Rich
 * mode's `highlight` hook consumes. Structurally identical to `@amicus/ui`'s
 * `RichSpan` (see {@link VisualBlock} on why it's redefined here).
 */
export interface RichSpan {
  readonly start: number;
  readonly end: number;
  readonly kind: RichSpanKind;
  readonly headingLevel?: number;
}

/**
 * Convert editor-core character-offset highlight spans to CodeMirror (UTF-16)
 * positions — the `highlight` half of Rich mode (#626), the same conversion as
 * {@link toCmBlocks}. Classification and heading level pass through untouched.
 */
export const toCmSpans = (spans: readonly CoreHighlightSpan[], source: string): RichSpan[] => {
  const map = charToUtf16(source);
  // Total for the same reason as toCmBlocks: non-empty map, clamped index.
  const at = (charOffset: number): number => map[Math.min(charOffset, map.length - 1)] as number;
  return spans.map((s) => ({
    start: at(s.range.start),
    end: at(s.range.end),
    kind: s.kind,
    ...(s.headingLevel !== undefined ? { headingLevel: s.headingLevel } : {}),
  }));
};

// --- Seamless WYSIWYG rich projection (#1032) ---
//
// The seamless "Visual" mode's per-block conceal/substitute presentation, the
// single source of truth lifted into the Rust core (`rich_projection`). The web
// (CM6) buffer IS the raw markdown source, so the surface drives off each run's
// **source** range (block-relative CM UTF-16) — replace/atomic decorations for
// concealed/substituted runs, mark decorations styled by `class` for copied runs.
// The core's `rich` offsets (the concealed-text coordinates) matter only to the
// native surface whose storage buffer is the concealed text, so they're dropped
// in the CM conversion.

/** How a run's source slice relates to its rich presentation (core enum mirror). */
export type RichRunKind = 'copied' | 'concealed' | 'substituted';

/** A run's presentation/styling class (core `RichClass` mirror). */
export type RichRunClass =
  | 'plain'
  | 'boldContent'
  | 'italicContent'
  | 'strikeContent'
  | 'codeContent'
  | 'linkText'
  | 'wikilinkText'
  | 'quoteText'
  | 'headingText'
  | 'orderedMarker'
  | 'taskMarker'
  | 'quoteBar'
  | 'bulletMarker'
  | 'rule'
  | 'facetPill'
  | 'hashtag'
  // design 014 — the reader's pen, notation, footnote ordinals, inline TeX
  | 'highlightMark'
  | 'superscript'
  | 'subscript'
  | 'footnoteRef'
  | 'footnoteMarker'
  | 'mathInline'
  // design 016 · 4 — the micro-label a frontmatter block presents as, so the
  // reading column shows metadata's NAME rather than metadata's YAML.
  | 'frontmatterLabel'
  // design 029 · F2 (#2674) — the single space a paragraph-internal newline
  // becomes under `softWrap`. In the prose it IS a space, so most surfaces
  // style it exactly as `'plain'`; it has a class of its own so a projected
  // break can be told apart from one the author typed.
  | 'softBreak';

/** A block-level affordance overriding seamless concealment (core enum mirror).
 * `'ppBlock'` (B3 #1627) is a typed `pp-block` fence: Wiki renders its
 * WikiBlock widget; every other surface treats it like `'codeFence'`. */
export type RichAffordance = 'none' | 'table' | 'codeFence' | 'image' | 'ppBlock' | 'frontmatter' | 'mathBlock';

/** One rich-projection run as the core reports it (character offsets). */
export interface CoreRichRun {
  readonly source: { readonly start: number; readonly end: number };
  /**
   * The run's source span in **UTF-16 code units**, emitted by the core (#1815)
   * so the CM6 surface consumes it directly instead of re-deriving the
   * char→UTF-16 map. Coincides with {@link source} for BMP text.
   */
  readonly sourceUtf16: { readonly start: number; readonly end: number };
  readonly rich: { readonly start: number; readonly end: number };
  readonly kind: RichRunKind;
  readonly class: RichRunClass;
  readonly text?: string;
  readonly headingLevel?: number;
}

/** A block's rich projection as the core reports it (character offsets). */
export interface CoreRichProjection {
  readonly text: string;
  readonly runs: readonly CoreRichRun[];
  readonly sourceLen: number;
  readonly richLen: number;
  readonly affordance: RichAffordance;
}

/**
 * One rich-projection run in **block-relative CodeMirror (UTF-16)** source
 * offsets — the shape the seamless Visual-mode extension consumes (the CM
 * extension adds the block start). The `rich` offsets are intentionally dropped
 * (web edits the raw source buffer; see the module note above).
 */
export interface RichRun {
  readonly start: number;
  readonly end: number;
  readonly kind: RichRunKind;
  readonly class: RichRunClass;
  readonly text?: string;
  readonly headingLevel?: number;
}

/** A block's rich projection in block-relative CM (UTF-16) source offsets. */
export interface RichBlockProjection {
  readonly text: string;
  readonly runs: readonly RichRun[];
  readonly affordance: RichAffordance;
}

/**
 * Adapt a core rich projection's runs to **block-relative CodeMirror (UTF-16)**
 * source offsets, keeping kind / class / substitution text / heading level. The
 * core now emits each run's `sourceUtf16` span (#1815), so this reads it directly
 * — no char→UTF-16 map is re-derived here (the `blockSource` param is retained
 * for signature stability but no longer needed).
 */
export const toCmRichProjection = (projection: CoreRichProjection, _blockSource?: string): RichBlockProjection => {
  return {
    text: projection.text,
    affordance: projection.affordance,
    runs: projection.runs.map((r) => ({
      start: r.sourceUtf16.start,
      end: r.sourceUtf16.end,
      kind: r.kind,
      class: r.class,
      ...(r.text !== undefined ? { text: r.text } : {}),
      ...(r.headingLevel !== undefined ? { headingLevel: r.headingLevel } : {}),
    })),
  };
};
