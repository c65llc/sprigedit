// Host-side glue around the wasm editor core (ADR 0014), shared by wiki, drafts
// and sosta so each only injects its own renderer. Keeps `@amicus/ui` free of a
// `@sprigedit/editor-wasm` dependency: the apps depend on THIS package for the
// `segment` adapter + eager init, and on `@amicus/ui` for `visualMode`.

import initEditorWasm, {
  segment as segmentWasm,
  analyzeDocument as analyzeDocumentWasm,
  offsetMap as offsetMapWasm,
  mapToSource as mapToSourceWasm,
  mapToVisual as mapToVisualWasm,
  selectionContext as selectionContextWasm,
  toggleBlock as toggleBlockWasm,
  firstLineTitle as firstLineTitleWasm,
  taskMarkerSpace as taskMarkerSpaceWasm,
  scratchFileStem as scratchFileStemWasm,
  toggleBlockWith as toggleBlockWithWasm,
  canonicaliseHeadings as canonicaliseHeadingsWasm,
  toggleInline as toggleInlineWasm,
  insertTemplate as insertTemplateWasm,
  highlightSpans as highlightSpansWasm,
  richProjection as richProjectionWasm,
  formatSource as formatSourceWasm,
  parseGfmTable as parseGfmTableWasm,
  serializeGfmTable as serializeGfmTableWasm,
  tableDisplayWidth as tableDisplayWidthWasm,
  tableNormalizeCellText as tableNormalizeCellTextWasm,
  tableSetCell as tableSetCellWasm,
  tableInsertRow as tableInsertRowWasm,
  tableDeleteRow as tableDeleteRowWasm,
  tableInsertColumn as tableInsertColumnWasm,
  tableDeleteColumn as tableDeleteColumnWasm,
  tableSetColumnAlign as tableSetColumnAlignWasm,
  tableMoveRow as tableMoveRowWasm,
  tableMoveColumn as tableMoveColumnWasm,
  isTaskLine as isTaskLineWasm,
  parseTaskList as parseTaskListWasm,
  toggleTaskLine as toggleTaskLineWasm,
  exportToDialect as exportToDialectWasm,
  footnoteIndex as footnoteIndexWasm,
  frontmatter as frontmatterWasm,
  sourceInkTable as sourceInkTableWasm,
  evenLines as evenLinesWasm,
  parseFenceBlock as parseFenceBlockWasm,
  setFenceLanguage as setFenceLanguageWasm,
  type BlockToggle,
  type DocumentAnalysis as CoreDocumentAnalysis,
  type DocumentAnalysisOpts,
  type FootnoteDefinition,
  type FootnoteReference,
  type Frontmatter,
  type SourceInkTable,
  type FrontmatterEntry,
  type FrontmatterValueKind,
  type FenceBlock as CoreFenceBlock,
  type EditResult,
  type EvenLine,
  type EvenLinesOpts,
  type LineEvenness,
  type MeasuredWord,
  type GfmTable,
  type InlineMark,
  type InsertTemplate,
  type Range,
  type SelectionContext,
  type TableAlign,
  type TaskListItem,
  type ExportDialect,
  type ExportOpts,
} from '@sprigedit/editor-wasm';
import {
  toCmBlocks,
  toCmRange,
  toCharRange,
  toCmSpans,
  toCmRichProjection,
  charToUtf16,
  type VisualBlock,
  type RichSpan,
  type RichBlockProjection,
} from './offset';

export {
  toCmBlocks,
  toCmRange,
  toCharRange,
  toCmSpans,
  toCmRichProjection,
  type CoreBlock,
  type CoreHighlightSpan,
  type CoreRichProjection,
  type CoreRichRun,
  type OffsetRange,
  type VisualBlock,
  type RichSpan,
  type RichSpanKind,
  type RichRun,
  type RichRunKind,
  type RichRunClass,
  type RichAffordance,
  type RichBlockProjection,
} from './offset';
export type {
  BlockToggle,
  EditResult,
  GfmTable,
  InlineMark,
  InsertTemplate,
  Range,
  SelectionContext,
  TableAlign,
  TaskListItem,
  ExportDialect,
  ExportOpts,
  WikilinkTarget,
  ImageMapping,
  ImageExportMode,
  SoftBreakPolicy,
  HeadingStyle,
  BlockToggleOpts,
} from '@sprigedit/editor-wasm';
import type { HeadingStyle } from '@sprigedit/editor-wasm';
export type {
  DocumentAnalysis as CoreDocumentAnalysis,
  DocumentOutline as CoreDocumentOutline,
  DocumentAnalysisOpts,
} from '@sprigedit/editor-wasm';

/**
 * The `<MarkdownEditor visual={…}>` options. Structurally identical to
 * `@amicus/ui`'s `VisualModeOptions`, redefined here so this package stays free
 * of a `@amicus/ui` dependency (structural typing keeps them interchangeable).
 */
export interface VisualModeOptions {
  /** Segment the document into block ranges (CM positions). */
  readonly segment: (source: string) => readonly VisualBlock[];
  /** Render one block's markdown source to sanitized HTML for its widget. */
  readonly renderBlock: (source: string) => string;
  /** Map a block's visual character offset to its source character offset (#451). */
  readonly mapToSource?: (blockSource: string, visualCharOffset: number) => number;
  /** Canonical fenced-block parsing and mutation, with ranges adapted to UTF-16. */
  readonly fence: {
    readonly parse: (blockSource: string) => EditorFenceBlock | null;
    readonly setLanguage: (blockSource: string, language: string) => string | null;
  };
}

export interface EditorFenceBlock {
  readonly info: string;
  readonly language: string;
  readonly openingRange: Range;
  readonly closingRange?: Range;
}

// --- Editor-core readiness (#735) ---
//
// The wasm core's ~224 KB fetch+instantiate used to be `await`ed on every tab's
// critical boot path (before leader/follower election and first paint), even on
// followers and sessions that never enter Visual/Rich mode. We now keep the
// load OFF the critical path — boots warm it post-paint via `warmEditorCore()`
// (requestIdleCallback) — and make the synchronous adapters readiness-aware so
// nothing crashes if a Visual-mode surface mounts before the warm-up resolves.
//
// `segmentForEditor` degrades to "no block widgets" (the whole document stays
// raw, editable source) until the core is ready; once it is, the host's existing
// idle "settle" — driven here by `onEditorCoreReady` — re-segments for real.

/** Whether the wasm core has finished loading (`initEditorCore` resolved, or the test-only sync init ran). */
let coreReady = false;
/** One-shot listeners fired the moment the core becomes ready (hosts use this to re-segment Visual mode). */
const readyListeners = new Set<() => void>();
/** The in-flight (or resolved) init promise — `initEditorCore` is a singleton so concurrent callers share one fetch. */
let initPromise: Promise<unknown> | null = null;

/** Flip the ready flag and drain the one-shot listeners. Idempotent. */
const markEditorCoreReady = (): void => {
  if (coreReady) return;
  coreReady = true;
  for (const listener of readyListeners) listener();
  readyListeners.clear();
};

/** @internal Used by the test-only synchronous bootstrap (`@sprigedit/editor/test-init`) to register readiness. */
export const __markEditorCoreReadyForTests = (): void => markEditorCoreReady();

/**
 * Load the wasm editor core (ADR 0014). Idempotent and a singleton: concurrent
 * and repeat callers share the same in-flight fetch, and the underlying wasm
 * `init` itself no-ops once instantiated. Resolves once the synchronous adapters
 * (`segment`, the toolbar/table ops, formatting) are safe to call.
 *
 * Per #735 this is NO LONGER awaited on the critical boot path — boots call
 * {@link warmEditorCore} post-paint instead. Visual/Rich-mode surfaces stay
 * correct via {@link isEditorCoreReady} / {@link onEditorCoreReady}.
 */
export const initEditorCore = (): Promise<unknown> => {
  initPromise ??= initEditorWasm()
    .then((value) => {
      markEditorCoreReady();
      return value;
    })
    .catch((err: unknown) => {
      // Don't memoize a permanently-rejected singleton: a transient fetch/cache
      // failure must not wedge the core off forever. Clear it so a later
      // initEditorCore()/warmEditorCore() can retry.
      initPromise = null;
      throw err;
    });
  return initPromise;
};

/** Whether the wasm editor core is loaded and its synchronous adapters are safe to call. */
export const isEditorCoreReady = (): boolean => coreReady;

/** Resolve once the editor core is ready (immediately if it already is); kicks off the load if it hasn't started. */
export const whenEditorCoreReady = (): Promise<void> =>
  coreReady ? Promise.resolve() : initEditorCore().then(() => undefined);

let analysisCache:
  { readonly source: string; readonly optsKey: string; readonly value: CoreDocumentAnalysis } | undefined;

/**
 * Build the core's coherent whole-document snapshot on the settle path.
 * Repeated consumers (grammar, outline, metadata, footnotes) share the most
 * recent result instead of each crossing into WASM and rescanning the source.
 */
export const analyzeDocumentForEditor = (source: string, opts: DocumentAnalysisOpts): CoreDocumentAnalysis | null => {
  if (!coreReady) return null;
  const optsKey = `${opts.marksNotation ? 'M' : '-'}${opts.inlineMath ? 'X' : '-'}${opts.softWrap ? 'W' : '-'}`;
  if (analysisCache?.source === source && analysisCache.optsKey === optsKey) return analysisCache.value;
  const value = analyzeDocumentWasm(source, opts);
  analysisCache = { source, optsKey, value };
  return value;
};

/**
 * Run `callback` once the editor core becomes ready: synchronously if it already
 * is, otherwise on the next readiness notification. Returns an unsubscribe so a
 * host can drop a pending listener on unmount. Visual/Rich-mode surfaces use
 * this to re-segment after a deferred warm-up resolves.
 */
export const onEditorCoreReady = (callback: () => void): (() => void) => {
  if (coreReady) {
    callback();
    return () => undefined;
  }
  readyListeners.add(callback);
  return () => {
    readyListeners.delete(callback);
  };
};

/** Bounded-backoff retry schedule (ms) for a transient warm-up failure (#799). */
const WARM_RETRY_DELAYS_MS = [500, 2000, 8000] as const;

/**
 * Warm the editor core OFF the critical boot path (#735): kick the load off
 * after first paint via `requestIdleCallback` (falling back to a short timeout),
 * so leader/follower election and first paint never block on the wasm fetch.
 * Safe to call from any boot; the underlying init is a singleton.
 *
 * A transient init rejection (e.g. a flaky fetch of the ~224 KB artifact) used
 * to wedge the session in degraded mode forever — `initEditorCore` resets its
 * singleton on reject, but nothing retried (#799). Warm now retries on a bounded
 * backoff so a transient failure self-heals; once it gives up, a Visual/Rich
 * host re-arming on mount can still kick a fresh load.
 */
export const warmEditorCore = (): void => {
  if (coreReady || initPromise !== null) return;
  const attempt = (retry: number): void => {
    // `initEditorCore` resets its singleton on reject, so a retry here re-enters
    // a fresh init; stop once the core is ready or the budget is spent.
    void initEditorCore().catch(() => {
      if (coreReady || retry >= WARM_RETRY_DELAYS_MS.length) return;
      if (typeof setTimeout === 'function') setTimeout(() => attempt(retry + 1), WARM_RETRY_DELAYS_MS[retry]);
    });
  };
  const start = (): void => attempt(0);
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, options: { timeout: number }) => void })
    .requestIdleCallback;
  // With a deadline: Chromium may never call back on a page that has gone quiet.
  if (typeof ric === 'function') ric(start, { timeout: 500 });
  else if (typeof setTimeout === 'function') setTimeout(start, 200);
  else start();
};

/**
 * Columns per tab for the core's structural passes — shared by `segment` and the
 * offset map so the two stay in lockstep. (Offset mapping is currently
 * tab-agnostic; segmentation uses it to measure list indentation.)
 */
const TAB_WIDTH = 4;

/**
 * Segment a document into Visual-mode block ranges in **CodeMirror (UTF-16)**
 * positions — the `segment` half of {@link VisualModeOptions}.
 *
 * Readiness-aware (#735): before the deferred core warm-up resolves this returns
 * NO blocks, so a Visual/Rich-mode surface that mounts early shows the whole
 * document as raw, editable source rather than crashing on an uninitialized
 * core. The host re-segments for real once {@link onEditorCoreReady} fires.
 */
export const segmentForEditor = (source: string): VisualBlock[] =>
  coreReady ? toCmBlocks(segmentWasm(source, { tabWidth: TAB_WIDTH }).blocks, source) : [];

/**
 * Map a **visual (rendered-text) character offset** within one block's source
 * back to its **source character offset**, via the core's source↔visual offset
 * map — so a click inside a Visual-mode widget lands on the exact source
 * character even when the rendered text dropped collapsed delimiters (#451).
 * Both offsets are **character** offsets (the core's contract); the UI converts
 * to/from CM UTF-16 positions at the DOM boundary.
 *
 * Readiness-aware (#735/#797): before the deferred core warm-up resolves this
 * returns the offset unchanged (identity) rather than calling an uninitialized
 * core — a click lands on the same offset, which is correct while no widget has
 * collapsed any delimiters yet.
 */
export const mapVisualToSource = (blockSource: string, visualCharOffset: number): number =>
  coreReady ? mapToSourceWasm(offsetMapWasm(blockSource, { tabWidth: TAB_WIDTH }), visualCharOffset) : visualCharOffset;

/**
 * Report the floating toolbar's state for a selection (#467): active inline
 * marks (bold / italic / strike / inline code / link) plus the block context
 * (heading level, quote, fence, list kind) of the range's **start line** —
 * the Trellis convention for multi-line selections. `range` is in **character**
 * offsets (the core's contract); the UI converts to/from CM UTF-16 positions
 * at the DOM boundary. Requires {@link initEditorCore}.
 */
/**
 * A neutral context returned while the core is still loading (#735): no active
 * marks, no block context. Keeps the floating toolbar inert — rather than
 * throwing on an uninitialized wasm core — until the warm-up resolves.
 */
const NEUTRAL_SELECTION_CONTEXT: SelectionContext = {
  bold: false,
  italic: false,
  strike: false,
  highlight: false,
  inlineCode: false,
  inLink: false,
  headingLevel: 0,
  inBlockQuote: false,
  inCodeFence: false,
  listKind: 'none',
};

export const selectionContext = (source: string, range: Range): SelectionContext =>
  coreReady ? selectionContextWasm(source, range) : NEUTRAL_SELECTION_CONTEXT;

/**
 * The exact mutation + new selection for a block-level toolbar command
 * (heading / bullet / ordered / task list / quote / code fence, #467). The
 * surface applies `newSource` and `selection` verbatim. Offsets are
 * **character** offsets, as with {@link selectionContext}. Inside an existing
 * code fence, heading/list/quote commands return the source unchanged.
 * Requires {@link initEditorCore}.
 */
export const toggleBlock = (source: string, range: Range, kind: BlockToggle): EditResult =>
  coreReady ? toggleBlockWasm(source, range, kind) : { newSource: source, selection: range };

/**
 * Normalise a document's headings to one spelling (design 036 · R19 · 2) — the
 * core's `canonicalise_headings`. The web spends it at the moments the ruling
 * names: OPEN (a document is normalised when it loads) and SAVE (before the
 * bytes go out); INSERT goes through the toggle's own style. Before the core
 * is ready the source comes back untouched — the app inits the core before it
 * renders, so a document the hook reads never sees that.
 */
export const canonicaliseHeadings = (source: string, style: HeadingStyle): string =>
  coreReady ? canonicaliseHeadingsWasm(source, style) : source;

/**
 * The first keystroke into a BLANK document opens its title (spec "first-line
 * title and scratch naming"): `x`
 * becomes `# x` with the caret after the `x` — or `null` when the surface
 * should insert `inserted` as it is. The core decides WHAT counts (a marker
 * character, a digit, whitespace, a selection and a non-blank document all
 * decline); the surface decides WHEN to ask — a keystroke or an IME commit,
 * never a paste — and only while its "title new documents" setting is on.
 * Offsets are **character** offsets, as with {@link toggleBlock}; convert with
 * {@link toCmRange}. Before the core is ready the answer is `null`: a plain
 * insertion, never a swallowed keystroke.
 */
export const firstLineTitle = (source: string, range: Range, inserted: string): EditResult | null =>
  coreReady ? (firstLineTitleWasm(source, range, inserted) ?? null) : null;

/** Core task-label input rule (#2953); offsets are Unicode scalars. */
export const taskMarkerSpace = (source: string, range: Range, inserted: string): EditResult | null =>
  coreReady ? (taskMarkerSpaceWasm(source, range, inserted) ?? null) : null;

/**
 * The file-name stem a scratch document earns from its first line (the same
 * spec), or `null` while it should keep its default name: `Some` only once
 * there is text beyond the first row — the frontmatter `title`, else the first
 * content line with its markup off, as words joined by `_`, cut at a word
 * boundary to 48 characters. No extension; the surface adds `.md` and handles
 * a collision. `null` before the core is ready.
 */
export const scratchFileStem = (source: string): string | null =>
  coreReady ? (scratchFileStemWasm(source) ?? null) : null;

/**
 * The exact mutation + new selection for an inline-mark toolbar command (bold /
 * italic / strike / inline code, #467). The surface applies `newSource` and
 * `selection` verbatim. Offsets are **character** offsets, as with
 * {@link selectionContext}. Requires {@link initEditorCore}.
 */
export const toggleInline = (source: string, range: Range, mark: InlineMark): EditResult =>
  coreReady ? toggleInlineWasm(source, range, mark) : { newSource: source, selection: range };

/**
 * The floating toolbar's core hooks (#468) in **CodeMirror (UTF-16)** offsets.
 * Structurally identical to `@amicus/ui`'s `FloatingToolbarOptions`, redefined
 * here so this package stays free of a `@amicus/ui` dependency (structural
 * typing keeps them interchangeable) — the same pattern as
 * {@link VisualModeOptions}.
 */
export interface ToolbarCoreOptions {
  /** Toolbar state for a CM selection range. */
  readonly selectionContext: (source: string, range: Range) => SelectionContext;
  /** Mutation + new CM selection for an inline-mark toggle. */
  readonly toggleInline: (source: string, range: Range, mark: InlineMark) => EditResult;
  /** Mutation + new CM selection for a block-level toggle. */
  readonly toggleBlock: (source: string, range: Range, kind: BlockToggle) => EditResult;
  /** Mutation + new CM selection for an insertion template (#1018). */
  readonly insertTemplate: (source: string, range: Range, template: InsertTemplate) => EditResult;
  /** Whether the core's synchronous hooks above are live (vs. degrading) (#1018/#735). */
  readonly isReady: () => boolean;
  /** Resolve once the core is ready, sharing the singleton warm (#1018/#735). */
  readonly whenReady: () => Promise<void>;
}

/** Re-base a core edit result's selection onto CM (UTF-16) positions in the NEW source. */
const toCmEditResult = (result: EditResult): EditResult => ({
  newSource: result.newSource,
  selection: toCmRange(result.selection, result.newSource),
});

/**
 * Build the `<MarkdownEditor toolbar={…}>` options (the floating toolbar's core
 * hooks, #468): `selection_context` / `toggle_inline` / `toggle_block` adapted
 * to **CodeMirror (UTF-16)** positions on both sides, so `@amicus/ui` never
 * handles the core's character-offset contract. Requires {@link initEditorCore}
 * by the time a hook is invoked (the object itself is safe to build eagerly).
 */
/**
 * Ambient inputs the toolbar reads at CALL time (design 036 · R19 · 2). A
 * getter, not a value: the heading spelling is a setting a reader flips in a
 * pane while the toolbar object stays the stable reference the editor holds,
 * so the toggle asks each time rather than being rebuilt.
 */
export interface ToolbarCoreConfig {
  /** The spelling the heading toggle writes; omit for ATX, today's behaviour. */
  readonly headingStyle?: () => HeadingStyle;
}

export const createToolbarCore = (config: ToolbarCoreConfig = {}): ToolbarCoreOptions => ({
  // Each hook degrades to a neutral/no-op result while the core is still loading
  // (#735) — the toolbar mounts in source mode before the warm-up resolves, so an
  // unguarded wasm call here would throw "wasm-bindgen not initialized".
  selectionContext: (source, range) =>
    coreReady ? selectionContextWasm(source, toCharRange(range, source)) : NEUTRAL_SELECTION_CONTEXT,
  toggleInline: (source, range, mark) =>
    coreReady
      ? toCmEditResult(toggleInlineWasm(source, toCharRange(range, source), mark))
      : { newSource: source, selection: range },
  // The heading toggle writes the host's spelling (036 · R19 · 2) — setext for
  // H1 and H2, ATX beyond, because setext has two levels — through the core's
  // `toggle_block_with`; without a host getter it is `toggle_block`, as ever.
  toggleBlock: (source, range, kind) =>
    coreReady
      ? toCmEditResult(
          config.headingStyle === undefined
            ? toggleBlockWasm(source, toCharRange(range, source), kind)
            : toggleBlockWithWasm(source, toCharRange(range, source), kind, { headingStyle: config.headingStyle() }),
        )
      : { newSource: source, selection: range },
  // #1018: link / image / table / thematic-break templates from the core's
  // `insert_template`. A `link`/`image` no-op (empty/multi-line) returns the
  // source unchanged through the splice, so the CM dispatch path swallows the
  // key — the same `newSource === source` sentinel the commands test.
  insertTemplate: (source, range, template) =>
    coreReady
      ? toCmEditResult(insertTemplateWasm(source, toCharRange(range, source), template))
      : { newSource: source, selection: range },
  // Readiness hooks so the dispatch layer can warm-then-insert a cold-core Insert
  // (Table / HR / Link / Image) instead of silently dropping it (#1018). Both ride
  // the singleton `initEditorCore`, so an on-demand warm here and the post-paint
  // idle `warmEditorCore` share one fetch and never double-initialize (#735).
  isReady: isEditorCoreReady,
  whenReady: whenEditorCoreReady,
});

/** Parse one fenced block through Rust and adapt its source ranges to UTF-16. */
export const parseFenceBlockForEditor = (blockSource: string): EditorFenceBlock | null => {
  if (!coreReady) return null;
  const parsed: CoreFenceBlock | undefined = parseFenceBlockWasm(blockSource);
  if (parsed === undefined) return null;
  return {
    info: parsed.info,
    language: parsed.language,
    openingRange: toCmRange(parsed.openingRange, blockSource),
    ...(parsed.closingRange === undefined ? {} : { closingRange: toCmRange(parsed.closingRange, blockSource) }),
  };
};

/** Replace only a fenced block's language token through the canonical Rust mutation. */
export const setFenceLanguageForEditor = (blockSource: string, language: string): string | null =>
  coreReady ? (setFenceLanguageWasm(blockSource, language) ?? null) : null;

/**
 * Build the `<MarkdownEditor visual={…}>` options from an app's sanitized block
 * renderer. The `segment` + `mapToSource` sides are shared (both ride the core);
 * only `renderBlock` (the app's sigils + renderer + sanitizer) differs per app.
 */
export const createVisualMode = (renderBlock: (source: string) => string): VisualModeOptions => ({
  segment: segmentForEditor,
  renderBlock,
  mapToSource: mapVisualToSource,
  fence: {
    parse: parseFenceBlockForEditor,
    setLanguage: setFenceLanguageForEditor,
  },
});

/**
 * The `<MarkdownEditor rich={…}>` options (#626): Visual mode's dependencies
 * plus the per-block span classifier. Structurally identical to `@amicus/ui`'s
 * `RichModeOptions`, redefined here so this package stays free of a
 * `@amicus/ui` dependency — the same pattern as {@link VisualModeOptions}.
 */
/**
 * A facet token resolved to its presentation label (#1098). Structurally
 * identical to `@amicus/ui`'s `FacetResolution`, redefined here so this package
 * stays free of a `@amicus/ui` dependency.
 */
export interface FacetResolution {
  /** The marker name shown after the sigil (`due` / `defer` / `estimate` / `energy`). */
  readonly marker: string;
  /** The resolved, formatted value (`Fri` / `1h30m` / `low`). */
  readonly value: string;
}

export interface RichModeOptions extends VisualModeOptions {
  /**
   * Build one block's seamless rich projection (#1032), in CM (UTF-16) offsets —
   * the single source of truth for the conceal policy. `null` before the core is
   * ready (the block renders as plain source until the settle path re-projects).
   */
  readonly richProjection: (blockSource: string, blockStart: number) => RichBlockProjection | null;
  /**
   * A summary of every projection input that is not the block's own text
   * (design 014) — see `@amicus/ui`'s `RichModeOptions.grammarKey`.
   */
  readonly grammarKey?: () => string;
  /** The footnote reference at a document offset — see `@amicus/ui`. */
  readonly noteAt?: (docText: string, pos: number) => ReturnType<typeof noteAtOffset>;
  /**
   * Resolve a task-capture facet token (`!fri`) to its presentation label (#1098)
   * — `{ marker: 'due', value: 'Fri' }` — so the pill reads `!due Fri`. Injected
   * by the host (the capture grammar lives in the app, not this package); `null`
   * for an unresolved token. Omitted by every non-capture surface.
   */
  readonly resolveFacet?: (token: string) => FacetResolution | null;
}

/**
 * Classify one block's source through the core's `highlight_spans` (#471),
 * converted to **CodeMirror (UTF-16)** offsets relative to the block start —
 * the `highlight` half of {@link RichModeOptions}. Rich mode memoizes per
 * block source, so this runs once per distinct block.
 *
 * Readiness-aware (#735/#797): before the deferred core warm-up resolves this
 * returns NO spans, so a Rich-mode block that mounts early renders as plain,
 * unhighlighted source rather than crashing on an uninitialized core. The host
 * re-highlights once {@link onEditorCoreReady} fires (via the settle path).
 */
export const highlightBlock = (blockSource: string, grammar: DocumentGrammar = {}): RichSpan[] =>
  coreReady ? toCmSpans(highlightSpansWasm(blockSource, highlightOpts(grammar)).spans, blockSource) : [];

/**
 * Build the seamless-WYSIWYG rich projection for one block (#1032) through the
 * core's `rich_projection`, converted to **block-relative CodeMirror (UTF-16)**
 * source offsets — the per-block conceal/substitute presentation the seamless
 * Visual-mode extension drives its decorations from. The single source of truth
 * for the conceal policy (web + native share the Rust core). Memoized per block
 * source by the extension, so this runs once per distinct block.
 *
 * Readiness-aware (#735/#797): returns `null` before the deferred core warm-up
 * resolves, so a seamless block that mounts early renders as plain, editable
 * source rather than crashing on an uninitialized core; the host re-projects once
 * {@link onEditorCoreReady} fires (via the settle path).
 */
export const richProjectionForBlock = (
  blockSource: string,
  taskCapture = false,
  grammar: DocumentGrammar = {},
): RichBlockProjection | null =>
  coreReady
    ? toCmRichProjection(
        richProjectionWasm(blockSource, {
          tabWidth: TAB_WIDTH,
          taskCapture,
          ...highlightOpts(grammar),
          footnoteLabels: [...(grammar.footnoteLabels ?? [])],
          // Design 014 · 1's `Metadata · N keys` micro-label stays on the web.
          // Design 018 · S2 · 4 retires it on Sprig Edit's macOS window, where
          // the sticky header's state line carries the count (and the door to
          // the fields) — the web has neither yet, and a block of YAML with no
          // label and no pane reads as the document's first sentence.
          frontmatterLabel: true,
        }),
        blockSource,
      )
    : null;

/**
 * The document-level inputs the 014 grammars need, which a per-block projection
 * cannot work out for itself (design 014 · wave 1).
 *
 * Two of the three are the author's decision rather than the parser's, and the
 * third is a fact about position: `docStart` is what lets a leading `---` be
 * frontmatter instead of a thematic break, and `footnoteLabels` is what lets
 * `[^method]` render as `2` — a footnote being the one construct where two
 * distant parts of one document refer to each other.
 *
 * Every field is optional and every default is off, so a surface that has not
 * adopted the pass behaves exactly as it did.
 */
export interface DocumentGrammar {
  /** Treat `^raised^` and `~lowered~` as notation. Off by default. */
  readonly marksNotation?: boolean;
  /** Treat `$…$` inside a sentence as math. Off by default — `$` is money. */
  readonly inlineMath?: boolean;
  /**
   * Render a newline inside a paragraph as the soft break CommonMark says it
   * is — one space — rather than as a line break. Off by default (design
   * 029 · F2, #2674): decision 13 set `breaks: true` suite-wide, so leaving it
   * off is what read mode and both exports already do. The reader who
   * hard-wraps their markdown at 80 columns turns it on.
   */
  readonly softWrap?: boolean;
  /** Whether this source begins at the document's first character. */
  readonly docStart?: boolean;
  /** Every footnote label in document order — see {@link footnoteIndexFor}. */
  readonly footnoteLabels?: readonly string[];
}

const highlightOpts = (g: DocumentGrammar) => ({
  marksNotation: g.marksNotation ?? false,
  inlineMath: g.inlineMath ?? false,
  // Inert in the scanner by design (#2674) — source mode shows the author's
  // line discipline unchanged. It rides in the same bundle so a surface states
  // the document's grammar once, and `rich_projection` is what spends it.
  softWrap: g.softWrap ?? false,
  docStart: g.docStart ?? false,
});

/**
 * The document's whole footnote picture — labels in document order, every
 * reference with its ordinal, every definition in the order the file states
 * them. Offsets are **character** offsets, as the core reports them.
 *
 * Recompute on settle and feed `labels` back through
 * {@link DocumentGrammar.footnoteLabels}: the ordinals are a projection, so
 * they follow the document rather than being written into it.
 */
export const footnoteIndexFor = (
  source: string,
): { labels: string[]; references: FootnoteReference[]; definitions: FootnoteDefinition[] } =>
  coreReady ? footnoteIndexWasm(source) : { labels: [], references: [], definitions: [] };

/**
 * The document's frontmatter as an ordered, span-carrying view, or `null` when
 * it has none — the model behind the Document inspector (design 014 · 1).
 */
export const frontmatterFor = (source: string): Frontmatter | null =>
  (coreReady ? frontmatterWasm(source) : undefined) ?? null;

export type { FootnoteDefinition, FootnoteReference, Frontmatter, FrontmatterEntry, FrontmatterValueKind };

/**
 * The suite's Source-ink table — every role's ink at FULL and QUIET, as
 * Daylight token NAMES (036 · R18; `crates/amicus-editor/src/source_ink.rs`).
 * `null` until the core is ready: the web paints from this table written out
 * to `@amicus/ui`'s `source-ink-table.generated.json` (synchronous at load),
 * which `source-ink.test.ts` regenerates from here as a file snapshot.
 */
export const sourceInkTable = (): SourceInkTable | null => (coreReady ? sourceInkTableWasm() : null);

export type { SourceInkTable };

/**
 * The footnote reference at a document offset, with everything the peek needs:
 * the author's own label, the ordinal a reader sees, and the DEFINITION's text
 * span — which is the only span an edit in the peek may rewrite.
 *
 * Offsets are converted from the core's character offsets to CodeMirror UTF-16,
 * the same conversion every other adapter here makes.
 */
const noteAtOffset = (
  docText: string,
  pos: number,
): {
  label: string;
  ordinal: number;
  total: number;
  refStart: number;
  refEnd: number;
  textStart: number | null;
  textEnd: number | null;
  text: string;
} | null => {
  if (!coreReady) return null;
  const index = footnoteIndexWasm(docText);
  const map = charToUtf16(docText);
  const at = (charOffset: number): number => map[Math.min(charOffset, map.length - 1)] as number;
  const ref = index.references.find((r) => pos >= at(r.range.start) && pos <= at(r.range.end));
  if (ref === undefined) return null;
  const def = index.definitions.find((d) => d.label === ref.label);
  return {
    label: ref.label,
    ordinal: ref.ordinal,
    total: index.labels.length,
    refStart: at(ref.range.start),
    refEnd: at(ref.range.end),
    // The MARKER is apparatus; only the text after it is the note. Editing the
    // marker would rename a label the author chose.
    textStart: def === undefined ? null : at(def.marker.end),
    textEnd: def === undefined ? null : at(def.range.end),
    text: def?.text ?? '',
  };
};

/**
 * Build the `<MarkdownEditor rich={…}>` options from an app's sanitized block
 * renderer: {@link createVisualMode}'s shared core hooks plus
 * {@link highlightBlock}. One injected renderer drives both modes, so an app
 * wires Rich mode with the exact object shape it already builds for Visual.
 */
export const createRichMode = (
  renderBlock: (source: string) => string,
  options: {
    readonly taskCapture?: boolean;
    /**
     * The task quick-add field's facet-label resolver (#1098): maps a token
     * (`!fri`) to its presentation label (`{ marker: 'due', value: 'Fri' }`) so
     * the inline pill reads `!due Fri`. Pass alongside `taskCapture: true`; every
     * other surface omits it (no facet pills there).
     */
    readonly resolveFacet?: (token: string) => FacetResolution | null;
    /**
     * The document's live grammar (design 014), read at projection time rather
     * than captured, so the options object stays referentially stable — a new
     * object would re-segment the live document on every settings change.
     *
     * Omit it and every 014 grammar stays off, which is exactly how a surface
     * that has not adopted the pass should behave.
     */
    readonly grammar?: () => DocumentGrammar;
  } = {},
): RichModeOptions => ({
  ...createVisualMode(renderBlock),
  // The task quick-add field (#1075) opts into facet pills by passing
  // `taskCapture: true`; every other surface (wiki, edit, drafts) leaves it off,
  // so a stray `!`/`*emphasis*` in prose is never styled as a facet.
  richProjection: (blockSource: string, blockStart: number) =>
    richProjectionForBlock(blockSource, options.taskCapture ?? false, {
      ...(options.grammar?.() ?? {}),
      docStart: blockStart === 0,
    }),
  ...(options.grammar !== undefined ? { grammarKey: () => grammarKey(options.grammar?.() ?? {}) } : {}),
  // The label states a fact, so the fact comes from the core (design 014 · 1).
  // A footnote is the one construct whose two ends live in different blocks, so
  // the resolver reads the WHOLE document — and reads it through the core, so
  // the ordinal the peek shows is the one the projection substituted.
  noteAt: (docText: string, pos: number) => noteAtOffset(docText, pos),
  ...(options.resolveFacet !== undefined ? { resolveFacet: options.resolveFacet } : {}),
});

/**
 * Build the `<Markdown evenLines={…}>` options: the core's line breaker, at one
 * strength. Build it once, at module scope; a new object sets the page again.
 *
 * Until the core is ready the text keeps the browser's own wrapping. Asking for
 * lines starts the load, since a page that only reads may never warm it.
 */
export const createEvenLines = (level: LineEvenness = 'natural') => ({
  breakLines: (words: readonly MeasuredWord[], column: Omit<EvenLinesOpts, 'level'>): readonly EvenLine[] | null =>
    coreReady ? evenLinesWasm({ words: [...words] }, { ...column, level }).lines : null,
  onReady: (callback: () => void): (() => void) => {
    warmEditorCore();
    return onEditorCoreReady(callback);
  },
});

/**
 * A {@link DocumentGrammar} reduced to a cache key: cheap to compute, and equal
 * exactly when two grammars would project identically.
 *
 * The footnote labels go in whole rather than as a count, because their ORDER
 * is what determines the ordinals — moving a reference changes every number
 * after it while the count stays the same.
 */
const grammarKey = (g: DocumentGrammar): string =>
  // `W` is `softWrap` (#2674). It belongs here for the same reason the other
  // two do, and for one more: it is the only grammar that changes a block's
  // LINE STRUCTURE, so a stale hit does not merely mis-tint a run — it leaves
  // the paragraph broken at every seam after the reader has just turned the
  // preference on, which reads as a switch that did nothing.
  `${g.marksNotation === true ? 'M' : '-'}${g.inlineMath === true ? 'X' : '-'}${g.softWrap === true ? 'W' : '-'} ${(g.footnoteLabels ?? []).join('')}`;

/**
 * The result of {@link formatDocument} in **CodeMirror (UTF-16)** terms.
 * Structurally identical to `@amicus/ui`'s `FormatDocumentResult`, redefined
 * here so this package stays free of a `@amicus/ui` dependency — the same
 * pattern as {@link VisualModeOptions}.
 */
export interface FormatDocumentResult {
  /** The full canonically formatted source. */
  readonly newSource: string;
  /**
   * Map a caret from a CM (UTF-16) position in the ORIGINAL source to its CM
   * position in {@link newSource}, so the surface can keep the caret visually
   * stable across the format.
   */
  readonly caretMap: (pos: number) => number;
}

/**
 * Format a whole document into the canonical markdown style through the core's
 * `format_source` (#629). The wasm result is in **character** offsets
 * (original→formatted via its `OffsetMap`); this wrapper converts both sides so
 * the caret mapping is CM (UTF-16) → CM (UTF-16) — the same boundary convention
 * as {@link createToolbarCore}. Formatting is idempotent, so an already
 * canonical document returns `newSource` equal to its input (the surface's
 * no-op signal). Requires {@link initEditorCore}.
 */
export const formatDocument = (source: string): FormatDocumentResult => {
  // Identity format while the core is still loading (#735): return the source
  // unchanged with an identity caret map rather than calling an uninitialized core.
  if (!coreReady) return { newSource: source, caretMap: (pos) => pos };
  const result = formatSourceWasm(source, { tabWidth: TAB_WIDTH });
  return {
    newSource: result.newSource,
    caretMap: (pos) => {
      const charPos = toCharRange({ start: pos, end: pos }, source).start;
      const formattedChar = mapToVisualWasm(result.map, charPos);
      return toCmRange({ start: formattedChar, end: formattedChar }, result.newSource).start;
    },
  };
};

// --- GFM table model (#722) ---
//
// Thin bridge over the shared Rust model in `crates/amicus-editor` (the `table`
// module, exposed through `@sprigedit/editor-wasm`). These replace the former
// hand-kept TypeScript and Swift copies in the host apps; see
// ADR 0017 decision 3. The wasm boundary returns `GfmTable | undefined` for the
// fallible ops; we normalize `undefined` → `null` so the signatures match the
// previous `gfm-table.ts` contract that `@amicus/ui`'s table widget consumes.
//
// No CM (UTF-16) ↔ character conversion is needed here: the table model carries
// plain cell strings + whole tables, not offsets. The surface parses a block's
// source, mutates the model, and serializes it back over the block's range.
//
// Readiness-aware (#735/#797): every op short-circuits to a neutral value when
// the deferred core warm-up hasn't resolved — `null` for the fallible model ops
// (the same "not applicable" signal callers already handle out of range), the
// identity/empty value for the pure helpers — rather than calling an
// uninitialized core. Today these are only reachable downstream of the guarded
// `segment` (no table widget without blocks), but guarding each keeps any future
// direct caller (paste, a new toolbar) safe in the boot window.

/** Normalize the wasm `T | undefined` fallible-op result to the `T | null` contract. */
const orNull = <T>(value: T | undefined): T | null => value ?? null;

/**
 * Parse one block's source as a GFM pipe table, or `null` when it isn't one
 * (see the Rust `table::parse`); `null` before the core is ready (#797).
 */
export const parseGfmTable = (source: string): GfmTable | null =>
  coreReady ? orNull(parseGfmTableWasm(source)) : null;

/**
 * Serialize a table to its canonical GFM source (see the Rust
 * `table::serialize`); the empty string before the core is ready (#797).
 */
export const serializeGfmTable = (table: GfmTable): string => (coreReady ? serializeGfmTableWasm(table) : '');

/** Terminal-style display width of `text` — the pipe-alignment metric; `0` before the core is ready (#797). */
export const displayWidth = (text: string): number => (coreReady ? tableDisplayWidthWasm(text) : 0);

/** Normalize an in-flight cell edit to trimmed single-line text; identity before the core is ready (#797). */
export const normalizeCellText = (text: string): string => (coreReady ? tableNormalizeCellTextWasm(text) : text);

/** Replace one cell's text (normalized); `null` out of range or before the core is ready (#797). */
export const setCell = (table: GfmTable, row: number, col: number, text: string): GfmTable | null =>
  coreReady ? orNull(tableSetCellWasm(table, row, col, text)) : null;

/** Insert an empty body row at grid `index`; `null` out of range or before the core is ready (#797). */
export const insertRow = (table: GfmTable, index: number): GfmTable | null =>
  coreReady ? orNull(tableInsertRowWasm(table, index)) : null;

/** Delete the body row at grid `index` (never the header); `null` out of range or before the core is ready (#797). */
export const deleteRow = (table: GfmTable, index: number): GfmTable | null =>
  coreReady ? orNull(tableDeleteRowWasm(table, index)) : null;

/** Insert an empty, unaligned column at `index`; `null` out of range or before the core is ready (#797). */
export const insertColumn = (table: GfmTable, index: number): GfmTable | null =>
  coreReady ? orNull(tableInsertColumnWasm(table, index)) : null;

/** Delete the column at `index`; `null` out of range, if it's the last, or before the core is ready (#797). */
export const deleteColumn = (table: GfmTable, index: number): GfmTable | null =>
  coreReady ? orNull(tableDeleteColumnWasm(table, index)) : null;

/** Set one column's alignment (the divider colons); `null` out of range or before the core is ready (#797). */
export const setColumnAlign = (table: GfmTable, index: number, align: TableAlign): GfmTable | null =>
  coreReady ? orNull(tableSetColumnAlignWasm(table, index, align)) : null;

/** Move a body row from `from` to `to`; `null` out of range or before the core is ready (#797). */
export const moveRow = (table: GfmTable, from: number, to: number): GfmTable | null =>
  coreReady ? orNull(tableMoveRowWasm(table, from, to)) : null;

/** Move a column from `from` to `to`; `null` out of range or before the core is ready (#797). */
export const moveColumn = (table: GfmTable, from: number, to: number): GfmTable | null =>
  coreReady ? orNull(tableMoveColumnWasm(table, from, to)) : null;

// --- Export-to-dialect (#1631/#1633, B5) ---

/** The neutral (all-defaults) export options: no wikilink resolver, keep-ref
 *  images, dialect-default soft breaks, HTML fragment (no standalone wrapper). */
export const defaultExportOpts = (): ExportOpts => ({
  wikilinks: [],
  imageMode: 'keepRef',
  imageMap: [],
  softBreaks: 'dialectDefault',
  standalone: false,
});

/**
 * Serialize a document into a target dialect (B5, #1633) through the shared
 * Rust serializer — the same engine the native shells call over UniFFI, so web
 * and native export byte-identically. Degrades per the B5 mapping (decision
 * 11): wikilinks resolve through `opts.wikilinks` (unresolved stay `[[…]]`
 * verbatim in markdown / plain text in HTML), tables + strikethrough become
 * inline-HTML islands in strict CommonMark, task markers stay literal text
 * there, soft breaks harden per policy, images rewrite per `opts.imageMode`.
 * Hashtags/@mentions/facets are never rewritten.
 *
 * Async: export is a user-invoked command, so this awaits the core warm-up
 * (sharing the singleton load) instead of degrading like the per-keystroke
 * adapters — a cold-core export must still produce real output.
 */
export const exportDocument = async (
  source: string,
  dialect: ExportDialect,
  opts: Partial<ExportOpts> = {},
): Promise<string> => {
  await whenEditorCoreReady();
  return exportToDialectWasm(source, dialect, { ...defaultExportOpts(), ...opts });
};

// --- GFM task-list model (#689, unified in #1127) ---
//
// The shared line probe / block detection / checkbox toggle that `task-list.ts`
// in `@amicus/ui` re-exports verbatim (replacing its former hand-rolled copy).
// Bridged to the Rust `task_list` module via `@sprigedit/editor-wasm`, exactly like
// the GFM table model. Before the core is ready these no-op the same way the
// table helpers do (#797): a non-task answer / unchanged source.

/** Whether `line` is a GFM task-list line; `false` before the core is ready. */
export const isTaskLine = (line: string): boolean => (coreReady ? isTaskLineWasm(line) : false);

/**
 * Parse a block source as a GFM task list, or `null` when it isn't one (every
 * non-blank line must be a task line); `null` before the core is ready.
 */
export const parseTaskList = (source: string): TaskListItem[] | null =>
  coreReady ? (parseTaskListWasm(source).items ?? null) : null;

/**
 * Toggle the `index`-th task line's checkbox in `source`, returning the new
 * block source; the unchanged source before the core is ready.
 */
export const toggleTaskLine = (source: string, index: number): string =>
  coreReady ? toggleTaskLineWasm(source, index) : source;
