// Shared plumbing between Visual mode (block-hybrid, visual-mode.ts) and Rich
// mode (live-preview, rich-mode.ts): the rendered-block widget, the DOM
// click→offset math, and the block-range bookkeeping both StateFields use.
// Extracted from visual-mode.ts when Rich mode landed (#626) so the two modes
// share one implementation of everything that is not mode policy.

import { EditorView, WidgetType } from '@codemirror/view';
import { StateEffect } from '@codemirror/state';
import type { ChangeDesc, Text, Transaction } from '@codemirror/state';
import type { FenceChromeHost } from './fence-chrome';
import { enhanceRenderedMarkdown } from './rendered-content';

// The modes' per-block render memoization. Re-exported from its own module so
// code-highlight.ts can share one cache implementation without an import cycle.
export { BoundedCache } from './bounded-cache';

/**
 * Force a fresh whole-document re-segmentation on the next transaction — the
 * "settle"/idle-debounce signal. Dispatch as `{ effects: settleVisualMode.of() }`.
 *
 * It lives HERE, not in `visual-mode.ts`, even though its name says otherwise:
 * Rich mode, the floating toolbar and the editor wrapper all dispatch it, and
 * while it sat in `visual-mode.ts` those three live imports pinned that whole
 * module into every bundle. #2435 needs Block to actually LEAVE the release
 * build, so the one symbol the rest of the editor needs moved to the shared
 * plumbing and `visual-mode.ts` became reachable only from Block's own branch.
 * The name is kept for continuity — it is dispatched by that identifier in half
 * a dozen places, and renaming it would obscure a mechanical move.
 */
export const settleVisualMode = StateEffect.define<void>();

/** A block's half-open range in the document, in CodeMirror positions. */
export interface VisualBlock {
  /** Block start (a line start), in CM document positions. */
  readonly start: number;
  /** Block end (a line end), in CM document positions. */
  readonly end: number;
  /**
   * The block's structural kind (033 · finding 10) — what decides whether the
   * caret-block boundary is drawn round it.
   *
   * Optional HERE and required in `@sprigedit/editor`'s own `VisualBlock`, which
   * is where blocks are really made: a hand-built fixture may leave it out, and
   * absent means "not a container", so the box is not drawn. A missing kind can
   * therefore lose a boundary but can never invent one.
   */
  readonly kind?: 'heading' | 'paragraph' | 'list' | 'code' | 'table' | 'quote' | 'ppBlock';
}

/**
 * The mode-level seam behind a code block's chrome (design 015 · 2).
 *
 * It takes the `view` that `FenceChromeHost` cannot: a mode extension is shared
 * across every view it is installed in, so it has no single view to close over,
 * while a widget's `toDOM` is handed exactly the right one. {@link BlockWidget}
 * binds the two together. Same shape as the table/task-list `replaceSource`
 * seam, for the same reason.
 */
export interface BlockFenceHost {
  readonly setLanguage: (view: EditorView, dom: HTMLElement, info: string) => void;
  readonly deleteBlock: (view: EditorView, dom: HTMLElement) => void;
}

/** A block widget showing host-rendered (sanitized) HTML for a rendered block. */
export class BlockWidget extends WidgetType {
  constructor(
    readonly html: string,
    readonly source: string,
    /** Editing seam for any code fence inside (design 015 · 2). Mode-stable, so
     *  it is deliberately not part of {@link eq} — only the source can change
     *  what this widget should show. */
    readonly fenceHost?: BlockFenceHost,
  ) {
    super();
  }

  // CM6 reuses the existing DOM node when widgets compare equal, so an unchanged
  // block is never re-rendered into the DOM even when the decoration set rebuilds.
  override eq(other: BlockWidget): boolean {
    return other.source === this.source;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('div');
    el.className = 'cm-visual-block';
    // audited-sink: `this.html` is host-rendered, DOMPurify-sanitized block HTML (#763).
    el.innerHTML = this.html;
    const host = this.fenceHost;
    const bound: FenceChromeHost | undefined =
      host === undefined
        ? undefined
        : {
            setLanguage: (dom, info) => host.setLanguage(view, dom, info),
            deleteBlock: (dom) => host.deleteBlock(view, dom),
          };
    // Display-only DOM enhancement (#572/#573): syntax-highlight code fences
    // (async — grammars lazy-load) and decorate images. The source text the
    // widget replaces is untouched, so round-trip stays lossless — the fence
    // host is the one thing here that writes, and it writes through the
    // document, never into this DOM.
    void enhanceRenderedMarkdown(el, bound);
    return el;
  }

  // Don't swallow events — the mode's `mousedown` handler maps a click on
  // this widget to its document position to activate the block (reveal source).
  override ignoreEvent(): boolean {
    return false;
  }
}

/**
 * The block a widget's DOM stands for, or null when it can't be resolved.
 *
 * `posAtDOM` gives the widget's document position, which IS its block's start —
 * match that first, and fall back to *strict* half-open containment. The
 * inclusive check is deliberately not used: it would match a previous adjacent
 * block whose exclusive end equals this start.
 */
export const blockAtDom = (view: EditorView, blocks: readonly VisualBlock[], dom: HTMLElement): VisualBlock | null => {
  if (!view.contentDOM.contains(dom)) return null; // widget already detached
  const start = view.posAtDOM(dom);
  return blocks.find((b) => b.start === start) ?? blocks.find((b) => start >= b.start && start < b.end) ?? null;
};

/**
 * The document range a "delete this block" gesture should actually remove: the
 * block, plus the separator that followed it.
 *
 * Taking only `[start, end)` leaves the blank line that separated the block from
 * the next one stacked on top of the one before it, so deleting a fence from
 * between two paragraphs leaves a visible hole where it used to be. We take the
 * block's own line terminator and at most ONE blank line after it — never a run,
 * because extra blank lines are the author's and ADR 0014 says we keep what we
 * did not write. A block at the very end of the document has no separator after
 * it, so it takes the one before it instead.
 */
export const blockDeletionRange = (doc: Text, block: VisualBlock): { from: number; to: number } => {
  const at = (pos: number): string => (pos >= 0 && pos < doc.length ? doc.sliceString(pos, pos + 1) : '');
  let to = block.end;
  if (at(to) === '\n') to += 1;
  if (at(to) === '\n') to += 1;
  if (to > block.end) return { from: block.start, to };
  // Nothing followed — reach backwards for the separator that preceded it.
  let from = block.start;
  if (at(from - 1) === '\n') from -= 1;
  if (at(from - 1) === '\n') from -= 1;
  return { from, to };
};

/**
 * The mode-agnostic implementation of a code block's chrome seam. `blocksOf`
 * is the only thing the two modes don't share — each keeps its own StateField.
 */
export const createBlockFenceHost = (
  blocksOf: (view: EditorView) => readonly VisualBlock[],
  setFenceLanguage?: (blockSource: string, language: string) => string | null,
): BlockFenceHost => ({
  setLanguage: (view, dom, info) => {
    if (setFenceLanguage === undefined) return;
    const block = blockAtDom(view, blocksOf(view), dom);
    if (block === null) return;
    const source = view.state.doc.sliceString(block.start, block.end);
    const rewritten = setFenceLanguage(source, info);
    if (rewritten === null || rewritten === source) return;
    view.dispatch({ changes: { from: block.start, to: block.end, insert: rewritten } });
  },
  deleteBlock: (view, dom) => {
    const block = blockAtDom(view, blocksOf(view), dom);
    if (block === null) return;
    const { from, to } = blockDeletionRange(view.state.doc, block);
    // Land the caret where the block was, so the next keystroke goes somewhere
    // predictable rather than wherever the selection happened to be.
    view.dispatch({ changes: { from, to }, selection: { anchor: from } });
    view.focus();
  },
});

/** The block index whose range contains `pos` (inclusive of edges), or -1. */
export const activeIndex = (blocks: readonly VisualBlock[], pos: number): number =>
  blocks.findIndex((b) => pos >= b.start && pos <= b.end);

/** Map cached block ranges through a document change (no re-segmentation). */
export const mapBlocks = (blocks: readonly VisualBlock[], changes: ChangeDesc): VisualBlock[] =>
  blocks
    .map((b) => ({ start: changes.mapPos(b.start, 1), end: changes.mapPos(b.end, -1) }))
    .filter((b) => b.end > b.start);

/**
 * True when `changes` replaces the entire pre-change document (`lengthBefore`),
 * e.g. select-all → paste/retype. Mapped block ranges are meaningless after
 * such an edit — one stale block can survive spanning the whole new doc — so
 * the mode fields re-segment instead of mapping (#1981).
 */
export const replacesWholeDoc = (changes: ChangeDesc, lengthBefore: number): boolean => {
  let full = false;
  changes.iterChangedRanges((fromA, toA) => {
    if (fromA === 0 && toA === lengthBefore) full = true;
  });
  return full;
};

/**
 * Does this transaction need the WHOLE document re-segmented, rather than the
 * cached block ranges mapped through it?
 *
 * {@link replacesWholeDoc} answers the mechanical half. The empty-document case
 * is the subtle one, because two very different events wear the same shape —
 * over an empty doc, *any* insert is formally a whole-document replacement:
 *
 *  - **The first keystroke into an empty buffer.** Segmenting here mints a
 *    one-character block that later keystrokes only map, and that stale
 *    marker-only block's replace widget at the caret edge desyncs CodeMirror's
 *    DOM reconciliation and corrupts the document (#1981, pinned by the edit
 *    seamless e2e). Block-less typing must stay raw until the idle settle.
 *  - **A document ARRIVING** — a file opened, a paste, a programmatic set.
 *
 * That second case used to be unreachable: the cold open carried a sample
 * document, so a file always replaced a non-empty buffer. Since the sample was
 * retired (013 · 1a) an empty buffer is the NORMAL thing a document opens into,
 * and excluding it meant an opened file rendered as raw markdown — every `#`
 * and `---` on screen — until something else happened to re-segment it. The
 * user-visible tell was that switching modes and back "fixed" it.
 *
 * Typing is the one case to exclude, and CodeMirror names it: `input.type`.
 * Everything else arriving into an empty document is content, and content needs
 * blocks.
 */
export const needsWholeDocSegment = (tr: Transaction): boolean => {
  if (!replacesWholeDoc(tr.changes, tr.startState.doc.length)) return false;
  if (tr.startState.doc.length > 0) return true;
  return !tr.isUserEvent('input.type');
};

/**
 * The UTF-16 text offset, within `el`'s rendered text, of the character at
 * viewport coordinates (x, y) — or null when the platform exposes no
 * coordinate→caret primitive (e.g. jsdom under test).
 *
 * Walks `el`'s text nodes to sum the characters preceding the hit node. Because
 * a block's rendered text drops collapsed markdown (a `# ` heading prefix,
 * `**bold**` markers), adding this offset to the block start lands the caret
 * exactly on the clicked character for plain prose and at most a few characters
 * early inside marked-up blocks — strictly closer than the block start either way.
 */
export const caretTextOffset = (el: Element, x: number, y: number): number | null => {
  const doc = el.ownerDocument;
  // Read unbound on purpose: it is feature-DETECTED below and then invoked as
  // `fromPoint.call(doc, …)`, which supplies the receiver the rule wants.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const fromPoint = (
    doc as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    }
  ).caretPositionFromPoint;
  let node: Node | null;
  let nodeOffset: number;
  if (typeof fromPoint === 'function') {
    const hit = fromPoint.call(doc, x, y);
    if (hit === null) return null;
    ({ offsetNode: node, offset: nodeOffset } = hit);
  } else if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y);
    if (range === null) return null;
    node = range.startContainer;
    nodeOffset = range.startOffset;
  } else {
    return null;
  }
  if (!el.contains(node)) return null;
  let offset = 0;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
    if (n === node) return offset + nodeOffset;
    offset += n.textContent?.length ?? 0;
  }
  return offset;
};

/**
 * The character index in `text` at UTF-16 code-unit offset `utf16Offset` — the
 * inverse needed to feed a DOM offset (UTF-16, from {@link caretTextOffset}) to
 * the core's character-offset `mapToSource`. Identity for BMP text; differs only
 * where surrogate pairs precede the offset.
 */
export const charIndexAtUtf16 = (text: string, utf16Offset: number): number => {
  let chars = 0;
  let u16 = 0;
  for (const ch of text) {
    if (u16 >= utf16Offset) break;
    u16 += ch.length; // 2 for a surrogate pair, else 1
    chars += 1;
  }
  return chars;
};

/**
 * The UTF-16 code-unit offset in `text` at character index `charIndex` — converts
 * the core's source character offset back to a CM position before offsetting from
 * the block start. Identity for BMP text (cf. `charToUtf16` in `@sprigedit/editor`).
 */
export const utf16AtCharIndex = (text: string, charIndex: number): number => {
  let chars = 0;
  let u16 = 0;
  for (const ch of text) {
    if (chars >= charIndex) break;
    u16 += ch.length;
    chars += 1;
  }
  return u16;
};

/**
 * Resolve the document position a click inside a rendered block maps to.
 * `start` is the block start (`posAtDOM`, layout-free and current after edits);
 * `offset` is the clicked character within the widget's rendered text, as a
 * UTF-16 code-unit offset, or null when no coordinate→caret primitive exists.
 *
 *   - null offset → the block start (jsdom under test, or a miss).
 *   - no `mapToSource` → the rendered-text approximation: the offset added
 *     straight to the block start (exact for plain prose, a few chars early
 *     inside marked-up blocks, since rendered text drops delimiters).
 *   - `mapToSource` present → translate the visual offset to the precise source
 *     offset through the core's offset map (#451): visual UTF-16 → visual char,
 *     map to source char, then source char → UTF-16 before adding to the start.
 */
export const widgetClickAnchor = (
  view: EditorView,
  widget: Element,
  blocks: readonly VisualBlock[],
  start: number,
  offset: number | null,
  mapToSource: ((blockSource: string, visualCharOffset: number) => number) | undefined,
): number => {
  const docLen = view.state.doc.length;
  if (offset === null) return start;
  // The widget's document position IS its block's start (`posAtDOM`), so match
  // that exactly first; fall back to *strict* half-open containment. An
  // inclusive check would match a *previous* adjacent block whose exclusive end
  // equals this start, mapping the click against the wrong block's source.
  const block = blocks.find((b) => b.start === start) ?? blocks.find((b) => start >= b.start && start < b.end);
  const blockStart = block?.start ?? start;
  const approx = Math.min(blockStart + offset, docLen);
  if (mapToSource === undefined || block === undefined) return approx;
  const blockSource = view.state.doc.sliceString(block.start, block.end);
  const visualChar = charIndexAtUtf16(widget.textContent ?? '', offset);
  const sourceChar = mapToSource(blockSource, visualChar);
  return Math.min(blockStart + utf16AtCharIndex(blockSource, sourceChar), docLen);
};
