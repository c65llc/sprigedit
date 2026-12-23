// Rich mode = the seamless WYSIWYG "Visual" mode (#1032, evolved from the
// #626 live-preview mode). Markdown stays the single document model; this is a
// decoration layer over the same buffer that CONCEALS every syntax marker in
// EVERY block — including the one being edited — so markers never become visible
// while typing (Notion / Bear / Typora "seamless"), the departure from the old
// reveal-on-caret behavior.
//
// The conceal/substitute policy is NOT decided here: it lives in the shared Rust
// core (`amicus-editor`'s `rich_projection`), injected as `opts.richProjection`
// (the host's `richProjectionForBlock`). Native (TextKit 2) consumes the same
// projection, so web ↔ native stay byte-identical (golden-vector pinned). This
// module only turns the projection's runs into CM6 decorations:
//   - `concealed` run → a replace decoration (zero width) + an ATOMIC range, so
//     the caret skips the marker and can never land inside it.
//   - `substituted` run → a replace decoration rendering the stand-in glyph
//     (`▎ ` quote bar, `– ` bullet, the drawn rule) + an ATOMIC range.
//   - `copied` run → a mark decoration styled by its class (bold / italic /
//     strike / code chip / link / heading), plus the line-level treatments
//     (heading scale, quote line, list/hr line) the layout needs.
//   - Tables reuse the interactive TableWidget; code fences and image-only
//     paragraphs keep a block-granularity raw escape hatch (the hybrid policy:
//     no honest place to type fence content / image syntax seamlessly).
//
// Round-trip is lossless by construction: decorations never rewrite source; only
// typing and the shared core commands do. A delete `transactionFilter` expands a
// backspace that touches a concealed/substituted marker to delete the whole
// marker (the "remove the bold-ness" gesture), independent of CM's built-ins.
//
// Hot-path discipline (ADR 0014): `richProjection` runs per block and is
// memoized by block source, so a keystroke re-projects ONE small block; cursor
// motion rebuilds decorations purely from caches. An EDIT re-segments — see the
// `update` branch for why mapping the ranges instead left typed markdown
// unprojected, and `caretLineFullyReplaced` for the rule that makes segmenting
// per keystroke safe.

import { EditorView, Decoration, WidgetType, keymap } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import { StateField, RangeSet, RangeValue, EditorState, Annotation, Prec } from '@codemirror/state';
import type { EditorState as CmEditorState, Extension, Line, Range as CmRange, Transaction } from '@codemirror/state';
import { parseGfmTable, type GfmTable } from './gfm-table';
import { TableWidget, inlineCellHtml, type TableWidgetHost } from './table-widget';
import { settleVisualMode } from './visual-shared';
import type { VisualModeOptions } from './visual-mode';
import {
  BlockWidget,
  BoundedCache,
  activeIndex,
  createBlockFenceHost,
  caretTextOffset,
  widgetClickAnchor,
} from './visual-shared';
import type { BlockFenceHost, VisualBlock } from './visual-shared';
import { isTaskLine } from './task-list';
import { RichTaskCheckboxWidget } from './task-list-widget';
import { linkPopover, findLinkAtCaret, openLinkPopoverEffect, type LinkAtCaret } from './link-popover';
import { mountFenceControls } from './fence-chrome';
import { imagePopover, findImageInBlock, openImagePopoverEffect, type ImageAtCaret } from './image-popover';
import { footnotePeek, openFootnotePeekEffect, type NoteAtCaret } from './footnote-peek';
import { MathIsland } from './math-render';
import { mathBlockBody } from './math-source';
import './gutter-band.css';
import './editor.css';

/**
 * The `- [ ] ` / `- [x] ` marker prefix length + checked state of a task line —
 * or the bare `- [ ]` that ends its line, an empty item as on GitHub (D-97).
 * The core's `isTaskLine` is the authority; this only sizes the prefix the
 * checkbox widget replaces.
 */
const TASK_MARKER = /^(\s*[-*+] )\[([ xX])\](?: |$)/;

// --- The rich projection shape (structurally identical to the core's, redefined
// here so the editor stays decoupled from `@sprigedit/editor-wasm` — the same
// convention as the former `RichSpan`). ---

/** How a run's source slice relates to its rich presentation. */
export type RichRunKind = 'copied' | 'concealed' | 'substituted';

/** A run's presentation/styling class (the core's `RichClass`). */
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
  | 'frontmatterLabel'
  // design 029 · F2 (#2674) — the single space a paragraph-internal newline
  // becomes under `softWrap`. It IS a space in the prose, so it takes no class
  // of its own here; the union carries it so the core's taxonomy and this one
  // stay in step.
  | 'softBreak';

/** A block-level affordance overriding seamless concealment. `'ppBlock'` (B3
 * #1627) is a typed `pp-block` fence — widget-rendered exactly like a code
 * fence; what the widget SHOWS is the host's `renderBlock`, so Wiki (whose
 * renderer intercepts pp-block fences) shows the WikiBlock and Edit (no
 * interceptor, #1629) shows a plain code fence. */
export type RichAffordance = 'none' | 'table' | 'codeFence' | 'image' | 'ppBlock' | 'frontmatter' | 'mathBlock';

/**
 * One rich-projection run in **block-relative CodeMirror (UTF-16)** source
 * offsets (the host adapter converts from the core's character offsets and drops
 * the core's `rich` offsets — the web edits the raw source buffer).
 */
export interface RichRun {
  readonly start: number;
  readonly end: number;
  readonly kind: RichRunKind;
  readonly class: RichRunClass;
  /** The stand-in text for a `substituted` run. */
  readonly text?: string;
  /** Heading level 1–6 when `class` is `'headingText'`. */
  readonly headingLevel?: number;
}

/** A block's seamless presentation: its concealed text + run table + affordance. */
export interface RichBlockProjection {
  readonly text: string;
  readonly runs: readonly RichRun[];
  readonly affordance: RichAffordance;
}

/**
 * A facet token resolved to its presentation label (#1098): the normalized
 * marker (`!fri` → marker `due`) and the formatted value (`Fri`). The sigil maps
 * structurally to the marker name; the value comes from the host's capture
 * parser + date/duration formatters. `null` when the token does not resolve to a
 * real facet (`!nope`), so the pill falls back to the raw, editable token.
 */
export interface FacetResolution {
  /** The marker name shown after the sigil (`due` / `defer` / `estimate` / `energy`). */
  readonly marker: string;
  /** The resolved, formatted value (`Fri` / `1h30m` / `low`). */
  readonly value: string;
}

/** Rich-mode dependencies: Visual mode's, plus the per-block projector. */
export interface RichModeOptions extends VisualModeOptions {
  /**
   * Build one block's seamless rich projection (the core's `rich_projection` per
   * block, offsets converted to CM positions) — the single source of truth for
   * the conceal policy. `null` before the wasm core is ready (the block then
   * renders as plain, editable source until the settle path re-projects).
   */
  readonly richProjection: (blockSource: string, blockStart: number) => RichBlockProjection | null;
  /**
   * A summary of every projection input that is NOT the block's own text
   * (design 014) — the notation and inline-math switches, and the document's
   * footnote order. Changes whenever they do, and only then.
   *
   * Rich mode memoizes projections per block, so without this a preference the
   * reader just changed would appear to do nothing until they typed. The host
   * owns the value because the host owns the state; the editor only needs it
   * to be cheap and to differ when the grammar differs.
   */
  readonly grammarKey?: () => string;
  /**
   * The footnote reference containing a document offset, resolved against the
   * whole document (design 014 · 2). Injected by the host because a footnote is
   * the one construct whose two ends live in different blocks — the answer
   * cannot come from the block the caret is in.
   *
   * Omit and references stay inert: a surface that has not adopted footnotes
   * shows them exactly as it did.
   */
  readonly noteAt?: (docText: string, pos: number) => NoteAtCaret | null;
  /**
   * Resolve a task-capture facet token (`!fri`, `*low`) to its presentation
   * label (#1098), so the pill reads `!due Fri` / `*low` instead of the raw
   * token. Injected by the host (the resolution lives in the app's capture
   * grammar, never in the editor); omitted by every non-capture surface, where
   * `facetPill` runs never occur anyway. When provided, a resolving facet pill
   * conceals its raw source and renders the resolved label as a widget — except
   * while the caret is inside it, when the raw token is revealed for editing
   * (the same reveal-for-edit hybrid links/fences use).
   */
  readonly resolveFacet?: (token: string) => FacetResolution | null;
}

/** Copied-run class → the `cm-rich-*` mark class applied live. */
const CONTENT_CLASS: Partial<Record<RichRunClass, string>> = {
  boldContent: 'cm-rich-strong',
  italicContent: 'cm-rich-em',
  strikeContent: 'cm-rich-del',
  codeContent: 'cm-rich-code',
  linkText: 'cm-rich-link',
  // A `[[id|Title]]` wikilink (#2065): the core conceals the brackets, the pipe
  // and the raw id, and hands back the Title (or the bare id) as this class — so
  // it wears the same link dress. Following one is still Cmd/Ctrl+click
  // (`link-click.ts`), which reads the SOURCE buffer and so is unaffected by the
  // concealment.
  wikilinkText: 'cm-rich-link',
  quoteText: 'cm-rich-quotetext',
  // A task-capture facet token (`!due`/`>defer`/`~estimate`/`*energy`) rendered
  // as an inline accent-tint pill (#1075). Only present when the host projects
  // with `taskCapture` (the task quick-add field); the whole token is a copied
  // run, so it stays editable — the class only paints the pill.
  facetPill: 'cm-rich-facet',
  // A `#hashtag` (#2001): the whole `#tag` is a copied run tinted in
  // `--hashtag-ink`, so Edit's seamless view reads the same as Sosta rows, Sosta
  // search and Wiki read — one suite-wide tag style.
  hashtag: 'cm-rich-hashtag',
  // A `==highlight==` (design 014 · 4): an ochre wash on the words themselves,
  // no border and no ring. A border would make it an object, and a highlight is
  // not an object — it is a mark the reader left on their own prose.
  highlightMark: 'cm-rich-mark',
  // `^raised^` / `~lowered~`. Body face at body ink: a raised character in this
  // editor already means "go and read the note", so notation that borrowed the
  // accent would advertise a destination it does not have.
  superscript: 'cm-rich-sup',
  subscript: 'cm-rich-sub',
  // Inline `$…$`. Written when no TeX runtime was staged, when this class WAS
  // the render — the author's own characters in the maths face. Design 014 · 3
  // wave 3 staged one (KaTeX here, SwiftMath on Apple, CSharpMath on Windows),
  // so the formula is now drawn by `MathInlineWidget` and this class dresses
  // the TeX only where the widget stands down: with the caret inside it, where
  // the source is what you are editing. Still the honest fallback, just for a
  // narrower case than it used to be.
  mathInline: 'cm-rich-math',
  // Only reached by a surface that renders the frontmatter block as a RUN.
  // This one replaces it with `FrontmatterLabelWidget` — a label AND a door —
  // so the class is here for completeness of the map, not for the web.
  frontmatterLabel: 'ed-fm-label',
};

/**
 * The head standing in for a concealed opening fence line (` ```ts `).
 *
 * Visual mode is pure WYSIWYG: entering a code block must not spill ``` markers
 * into the document. The language is real information the reader wants, though,
 * so the delimiter is replaced rather than simply deleted — and it carries the
 * same word the RENDERED block's label shows, so crossing in and out of the
 * block is visually stable.
 *
 * It used to be an inert chip, and *absent entirely* on a fence with no info
 * string — which meant the one block that most needed a way to name itself was
 * the one block with nothing on screen to click (design 015 · 2). Now the head
 * is always there and carries the same two controls the rendered block's head
 * does: the language picker, and delete.
 */
class FenceHeadWidget extends WidgetType {
  constructor(
    readonly info: string,
    readonly host: BlockFenceHost,
  ) {
    super();
  }

  override eq(other: FenceHeadWidget): boolean {
    return other.info === this.info;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-rich-fence-head';
    const head = document.createElement('span');
    head.className = 'au-md-fence__head cm-rich-fence-head__bar';
    el.appendChild(head);
    mountFenceControls(head, el, this.info, {
      setLanguage: (dom, info) => this.host.setLanguage(view, dom, info),
      deleteBlock: (dom) => this.host.deleteBlock(view, dom),
    });
    return el;
  }

  override ignoreEvent(event: Event): boolean {
    // The controls own their own presses (they act on mousedown and swallow
    // it); everything else falls through so a click on the head's empty space
    // still places the caret, exactly as clicking the delimiter line used to.
    const target = event.target instanceof Element ? event.target : null;
    return target?.closest('.au-md-fence__pick, .au-md-fence__delete, .au-md-fence__menu') !== null;
  }
}

/** A widget rendering a substituted marker glyph (`▎ ` / `– ` / the rule). */
/**
 * **The ghost item** — the next list item, offered before it exists.
 *
 * Replaces the caret boundary on the one kind that still took one (033). A
 * border stated where the list ended; this states where it ends AND offers the
 * thing the reader came to do, which is strictly more. It also answers S4 · 5's
 * original worry better than S4 · 5 did: rather than describing the ambiguity
 * about what ⏎ will make, it shows the outcome before you commit to it.
 *
 * **It costs the document nothing.** The ghost is a decoration on the BLANK
 * LINE the page already has between the list and the next block — the row the
 * next item would occupy if you typed it. So:
 *
 *   · nothing moves when the caret enters or leaves the list, which is the
 *     ruled behaviour (015 · 2, quoted by S4 · 5: "a block you are in is the
 *     same size as one you are not") that a real inserted row would break;
 *   · the caret can enter it because it is a real, empty line — no phantom
 *     cursor position, no provisional insert to unwind;
 *   · leaving without typing removes NOTHING, because nothing was added. The
 *     decoration goes and the document was never touched, so undo never sees it.
 *
 * Typing is what manifests the item, and that is the input handler below.
 */
class GhostItemWidget extends WidgetType {
  constructor(readonly marker: string) {
    super();
  }

  override eq(other: GhostItemWidget): boolean {
    return other.marker === this.marker;
  }

  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-rich-ghost-marker';
    // A TASK ghost draws the box rather than spelling `[ ]`, for the same reason
    // a real task line does (#689): the brackets are markup the projection
    // conceals, and a ghost that shows them would be offering the reader
    // different words from the ones they are about to get. Found by a test —
    // the suite asserts no `[ ]` reaches the rendered text, and the first draft
    // of this widget put it back.
    const task = /^(\s*)([-*+]) \[ \] $/.exec(this.marker);
    if (task !== null) {
      el.textContent = `${task[1] ?? ''}${task[2] ?? '-'} `;
      const box = document.createElement('span');
      box.className = 'cm-rich-ghost-box';
      box.setAttribute('aria-hidden', 'true');
      el.appendChild(box);
    } else {
      el.textContent = this.marker;
    }
    // Announced, unlike every other stand-in in this projection: a reader who
    // cannot see the faint marker still needs to know the row they have
    // arrived in becomes a list item if they type in it.
    el.setAttribute('aria-label', GHOST_LABEL);
    return el;
  }

  override ignoreEvent(): boolean {
    // A click here must reach the editor and place the caret on the line the
    // ghost decorates — that IS the affordance, and intercepting it would make
    // the marker a button that does something subtly different.
    return false;
  }
}

/**
 * The ghost's word, on every home (033 · #2757).
 *
 * `Add item` says what happens; `New list item` describes a thing that is not
 * there. It is vocabulary, so it is Daylight's and must not diverge — the row
 * carries it, not this file.
 */
const GHOST_LABEL = 'Add item';

/**
 * Make the offered item real — **one ordinary edit** (033 · #2755).
 *
 * This is the whole of what "the ghost is a CONTROL, not a caret position"
 * buys. There is no provisional row to insert and unwind, so there is nothing
 * to keep out of undo, nothing to un-dirty, and no autosave to race: the three
 * problems that question was made of are answered by never creating the state
 * that caused them. One transaction, one undo step, one dirty document.
 */
const manifestGhostAt = (view: EditorView, at: number, marker: string): void => {
  view.dispatch({
    changes: { from: at, insert: `\n${marker}` },
    selection: { anchor: at + 1 + marker.length },
    userEvent: 'input',
    scrollIntoView: true,
  });
  view.focus();
};

/**
 * The ghost where there is **no line to decorate** — a block widget under the
 * list's last line (033 · #2755).
 *
 * {@link GhostItemWidget} handles the case the prototype was built for: a blank
 * line already follows the list, so the row exists, the caret can be in it
 * because it IS a line, and typing manifests the item. That is free, and it
 * stays. But it is one of three cases, and the other two are the ones a reader
 * writing a list is actually in — **the end of the document**, and a next block
 * with no blank line before it. Neither has a row to decorate.
 *
 * So this draws one, and because a block widget cannot hold a caret it does not
 * pretend to: it is a **button**. Activating it inserts the item and puts the
 * caret in the real thing. `↓` is unaffected and never lands here, which is the
 * property that mattered — **navigation must not mutate the document.**
 *
 * A keyboard reader loses nothing by that: ⏎ already makes the next item, in
 * every mode including Source, ruled since the core shipped and asserted
 * through the surface on three homes (#2765). This is for the pointer, and for
 * anyone driving the accessibility tree.
 */
class GhostRowWidget extends WidgetType {
  constructor(
    readonly marker: string,
    readonly at: number,
  ) {
    super();
  }

  override eq(other: GhostRowWidget): boolean {
    return other.marker === this.marker && other.at === this.at;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('div');
    el.className = 'cm-rich-ghost-row';
    // A button, and it says so — this is the shape #2757 ruled the ghost should
    // have for a screen reader. It is only in the DOM while the caret is at the
    // end of its list, which is what makes "announced on arrival only" a
    // property of WHEN IT EXISTS rather than a live region to manage.
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', GHOST_LABEL);

    const glyph = document.createElement('span');
    glyph.className = 'cm-rich-ghost-marker';
    const task = /^(\s*)([-*+]) \[ \] $/.exec(this.marker);
    if (task !== null) {
      glyph.textContent = `${task[1] ?? ''}${task[2] ?? '-'} `;
      const box = document.createElement('span');
      box.className = 'cm-rich-ghost-box';
      box.setAttribute('aria-hidden', 'true');
      glyph.appendChild(box);
    } else {
      glyph.textContent = this.marker;
    }
    el.appendChild(glyph);

    // `mousedown`, not `click`: the caret moves on mousedown, so waiting for
    // click would let the editor place a selection somewhere first and then
    // fight the one this dispatch sets.
    el.addEventListener('mousedown', (event) => {
      event.preventDefault();
      manifestGhostAt(view, this.at, this.marker);
    });
    return el;
  }

  override ignoreEvent(): boolean {
    // The opposite of `GhostItemWidget`'s answer, and for the opposite reason.
    // That one decorates a real line and WANTS the click to place a caret
    // there. This one has no line behind it, so a click that reached the editor
    // would place the caret at whatever position is nearest — which is the end
    // of the item above, silently doing nothing the reader asked for.
    return true;
  }
}

/**
 * What the next item's marker would be, derived from the list's LAST line.
 *
 * Read off the source rather than asked of the core: this runs on every
 * selection change, and the answer is one regex on one line. An ordered list
 * increments; a task list continues UNCHECKED (⏎ after a finished task must not
 * pre-tick the next one — the same rule `list_continuation` states); everything
 * else repeats its own bullet, so a `*` list does not sprout a `-`.
 */
const ghostMarkerFor = (state: CmEditorState, block: VisualBlock): string | null =>
  markerAfter(state.doc.lineAt(Math.max(block.start, block.end - 1)).text);

/** {@link ghostMarkerFor}'s rule, over one line — shared verbatim with the
 * input handler, so what the ghost SHOWS and what typing MAKES cannot drift. */
const markerAfter = (last: string): string | null => {
  // **An EMPTY item offers nothing**, because ⏎ there does not make an item —
  // it OUTDENTS, deleting the marker the caret sits behind
  // (`list_continuation`'s `outdent_empty_item`). Offering `Add item` under a
  // row that is already an empty item would be the ghost advertising an
  // outcome the key it stands for would not produce, which is the one thing
  // this pattern promises it cannot do.
  //
  // Found while propagating to the native homes (#2755): they derive the
  // marker by ASKING the core what ⏎ would insert, so the case fell out for
  // free there and the divergence here became visible by contrast. Measured on
  // this surface before it was written down — `- alpha\n- ` with the caret at
  // the end offered a `- ` ghost.
  if (/^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s*)?$/.test(last)) return null;
  const task = /^(\s*)([-*+])\s+\[[ xX]\]\s/.exec(last);
  if (task !== null) return `${task[1] ?? ''}${task[2] ?? '-'} [ ] `;
  const ordered = /^(\s*)(\d{1,9})([.)])\s/.exec(last);
  if (ordered !== null) {
    const next = Number.parseInt(ordered[2] ?? '1', 10) + 1;
    return `${ordered[1] ?? ''}${next}${ordered[3] ?? '.'} `;
  }
  const bullet = /^(\s*)([-*+])\s/.exec(last);
  if (bullet !== null) return `${bullet[1] ?? ''}${bullet[2] ?? '-'} `;
  return null;
};

class RichMarkWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly cls: string,
    /** Extra attributes on the span — the reference's anchor id (036 · R14). */
    readonly attrs?: Readonly<Record<string, string>>,
  ) {
    super();
  }

  override eq(other: RichMarkWidget): boolean {
    return other.text === this.text && other.cls === this.cls && sameAttrs(other.attrs, this.attrs);
  }

  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = this.cls;
    el.textContent = this.text;
    for (const [name, value] of Object.entries(this.attrs ?? {})) el.setAttribute(name, value);
    // The stand-in stands in for source the user can't edit through; keep it out
    // of the accessibility tree (the surrounding text carries the meaning).
    el.setAttribute('aria-hidden', 'true');
    return el;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/**
 * The one space a paragraph-internal newline becomes under `softWrap` (design
 * 029 · F2, #2674) — the seam that lets a source hard-wrapped at 80 columns
 * fill the measure instead of keeping the author's ragged right.
 *
 * **Why this is not the generic `substituted` path.** The core hands this run
 * over as `kind: 'substituted'`, and every other substituted run below is a
 * `RichMarkWidget` plus an `atomicMarker`. Reusing that here would have been
 * one line and wrong three times over:
 *
 *  1. **Atomic is for apparatus, not for prose.** `atomicRanges` exists so the
 *     caret can never land inside a marker the reader cannot edit — a `**`, a
 *     quote bar, a footnote ordinal. This newline is not apparatus: on screen
 *     it IS the word space between "also the" and "one we", and a word space
 *     the arrow keys refuse to cross is a broken line, not a seamless one. It
 *     is the same concern `rich_projection`'s `fence_runs` states from the
 *     other end — a line break the projection swallows outright makes the
 *     block impossible to leave by arrowing. So: no `atomicMarker`. Because
 *     the run is exactly one character wide, one arrow press crosses it, which
 *     is what crossing a space costs anywhere else.
 *  2. **`SUBSTITUTE_CLASS` has no entry for it**, so it would fall through to
 *     `cm-rich-syntax` — the dim syntax tint. A word space is not syntax and
 *     must not be tinted; it inherits the prose face and says nothing.
 *  3. **It has to be a wrap opportunity.** This is the whole feature: the join
 *     exists so the browser can re-break the paragraph at the measure, and the
 *     likeliest place it will want to break is here. So the widget's DOM is a
 *     plain inline `<span>` whose only content is a real U+0020 — inline
 *     layout does not care about element boundaries, so the space is a break
 *     opportunity in the surrounding inline formatting context exactly as any
 *     other space is. `cm-rich-softbreak` pins `display: inline` and leaves
 *     `white-space` inherited from `.cm-content` (`break-spaces` under
 *     `EditorView.lineWrapping`) so the space can hang at a break.
 *
 * And unlike {@link RichMarkWidget} it is **not** `aria-hidden`: the mark
 * widgets stand in for source a screen reader has no use for, but this one is
 * the only thing separating two words. Hidden, the line reads "also theone we".
 */
class SoftBreakWidget extends WidgetType {
  override eq(): boolean {
    return true; // every soft break is the same space — never re-render one
  }

  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-rich-softbreak';
    el.textContent = ' ';
    return el;
  }

  override ignoreEvent(): boolean {
    return false; // a click in the space places the caret, like any prose
  }
}

/**
 * The resolved facet pill (#1098): the dimmed marker (`!due`) + the formatted
 * value (`Fri`), as one inline accent-tint pill. Stands in for the raw token
 * source while the caret is outside it; clicking/arrowing into it reveals the raw
 * `!fri` for editing (the run becomes a plain `cm-rich-facet` mark). Mirrors the
 * native `FacetChip` two-tone treatment.
 */
class FacetPillWidget extends WidgetType {
  constructor(
    readonly sigil: string,
    readonly marker: string,
    readonly value: string,
  ) {
    super();
  }

  override eq(other: FacetPillWidget): boolean {
    return other.sigil === this.sigil && other.marker === this.marker && other.value === this.value;
  }

  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-rich-facet cm-rich-facet--resolved';
    const markerEl = document.createElement('span');
    markerEl.className = 'cm-rich-facet-marker';
    markerEl.textContent = `${this.sigil}${this.marker}`;
    const valueEl = document.createElement('span');
    valueEl.className = 'cm-rich-facet-value';
    valueEl.textContent = ` ${this.value}`;
    el.append(markerEl, valueEl);
    // The raw token under the pill carries the meaning to the a11y tree; the
    // pill is a visual stand-in (the surrounding line text reads naturally).
    el.setAttribute('aria-hidden', 'true');
    return el;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

const sameAttrs = (
  a: Readonly<Record<string, string>> | undefined,
  b: Readonly<Record<string, string>> | undefined,
): boolean => {
  const ka = Object.keys(a ?? {});
  const kb = Object.keys(b ?? {});
  return ka.length === kb.length && ka.every((k) => a?.[k] === b?.[k]);
};

/** The id the FIRST reference to `label` carries — the return link's target. */
const referenceAnchorId = (label: string): string => `fnref-${label}`;

/** A definition's opening: `[^label]:` at the block's start. */
const FOOTNOTE_DEFINITION = /^\[\^([^\]]+)\]:/;
/** A reference's whole token, `[^label]`, as the run covers it. */
const FOOTNOTE_REFERENCE = /^\[\^([^\]]+)\]$/;

/**
 * Where the FIRST reference to a note is (design 036 · R14) — the position the
 * note's `↩` navigates to — as a CodeMirror (UTF-16) offset, or `null` when
 * nothing cites the note. A reference is `[^label]` NOT followed by `:`; the
 * colon is what makes the definition, and the definition is where the reader
 * already is. The label is matched as text, never as a pattern.
 */
export const footnoteReferencePos = (doc: string, label: string): number | null => {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`\\[\\^${escaped}\\](?!:)`).exec(doc);
  return match === null ? null : match.index;
};

/**
 * The way back (design 036 · R14): a `↩` at a note's end, an in-page link to
 * the reference that cited it (the first, when there are several). A real
 * anchor — `href` to the reference's id — so assistive tech reads it as the
 * in-page link it is, and a `data-fnlabel` for the handler; the navigation
 * itself is dispatched on the view (`returnOnClick`), because CodeMirror
 * virtualises the DOM and a reference three screens up has no element for the
 * browser to jump to — but it has a position the view can scroll to.
 */
class FootnoteReturnWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly ordinal: string,
  ) {
    super();
  }

  override eq(other: FootnoteReturnWidget): boolean {
    return other.label === this.label && other.ordinal === this.ordinal;
  }

  toDOM(): HTMLElement {
    const el = document.createElement('a');
    el.className = 'cm-rich-fnreturn';
    el.setAttribute('href', `#${referenceAnchorId(this.label)}`);
    el.setAttribute('data-fnlabel', this.label);
    el.setAttribute('aria-label', `Back to reference ${this.ordinal}`);
    el.textContent = '↩';
    return el;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** Substituted-run class → the glyph widget's span class. */
const SUBSTITUTE_CLASS: Partial<Record<RichRunClass, string>> = {
  quoteBar: 'cm-rich-quotebar',
  bulletMarker: 'cm-rich-bullet',
  rule: 'cm-rich-rule',
  // A footnote reference, substituted by its ordinal (design 014 · 2): raised,
  // accent, Geist Mono, no underline. Distinct from a link by colour AND by
  // shape, because it moves you INSIDE this file rather than out of it — and
  // distinct from a superscript by all three, because notation is text and a
  // reference is a destination.
  footnoteRef: 'cm-rich-fnref',
  // The hanging ordinal a definition's `[^label]: ` becomes, right-aligned in
  // the same 28px marker slot a list bullet uses so the note's prose keeps the
  // one left edge the whole page shares.
  footnoteMarker: 'cm-rich-fnmarker',
};

/**
 * The one trace frontmatter leaves in the reading column (design 014 · 1): a
 * mono micro-label at the sheet head, in the suite's metadata voice so it can
 * never be read as the document's first sentence.
 *
 * It replaces the whole block. Before this, both `---` fences drew a thematic
 * rule and the keys fell through as body text, so a document with metadata
 * opened with a horizontal line, six lines of what read as prose, and another
 * horizontal line, before its real title.
 *
 * It is a label and a door — never an editor. Clicking it asks the host to open
 * the Document inspector, which is where the typed fields live; the label
 * itself states only the fact.
 */
class FrontmatterLabelWidget extends WidgetType {
  /** The label's words come from the CORE (`RichClass.frontmatterLabel`), not
   *  from here: two surfaces composing the same sentence is how one product
   *  ends up saying it two ways, which is the whole subject of design 016. */
  constructor(readonly label: string) {
    super();
  }

  override eq(other: FrontmatterLabelWidget): boolean {
    return other.label === this.label;
  }

  toDOM(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'ed-fm-label';
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    el.title = 'Document metadata';
    // The core states it as `Metadata · 3 keys`; the two halves are styled
    // apart here because the word and the count are different weights of the
    // same voice, and splitting on the separator is cheaper than making the
    // core emit two runs for one label.
    const [word, ...rest] = this.label.split(' · ');
    const name = document.createElement('span');
    name.className = 'ed-fm-label__name';
    name.textContent = word ?? 'Metadata';
    el.append(name);
    if (rest.length > 0) {
      const count = document.createElement('span');
      count.className = 'ed-fm-label__count';
      count.textContent = ` · ${rest.join(' · ')}`;
      el.append(count);
    }
    const open = (): void => {
      el.dispatchEvent(new CustomEvent('au-open-frontmatter', { bubbles: true }));
    };
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      open();
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
    return el;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/**
 * A rendered display formula (design 014 · 3, wave 3), on the 012
 * signature-block chrome with the pass's two deltas: the render is centred, and
 * the head names the notation — `TeX` — rather than a language, because that is
 * the truth about the characters underneath whichever spelling the author used.
 *
 * The widget keeps ONE `MathIsland` across rebuilds so the failure rules can
 * hold: `eq` is true whenever the block's TeX is unchanged, and when it does
 * change the island is updated rather than replaced, which is what preserves
 * the last good render and its height.
 */
class MathBlockWidget extends WidgetType {
  private island: MathIsland | null = null;

  constructor(readonly source: string) {
    super();
  }

  override eq(other: MathBlockWidget): boolean {
    return other.source === this.source;
  }

  toDOM(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'ed-mathblock';
    const head = document.createElement('span');
    head.className = 'ed-mathblock__head';
    head.textContent = 'TeX';
    const island = new MathIsland(mathBlockBody(this.source), true);
    this.island = island;
    el.append(head, island.dom);
    void island.renderNow();
    return el;
  }

  override destroy(): void {
    this.island?.dispose();
    this.island = null;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/**
 * One inline formula, rendered on the prose baseline at text size.
 *
 * A separate widget from the block one because the two have opposite
 * constraints: a display formula owns its own box and may scroll inside it,
 * while an inline formula must not change the line's height, baseline or wrap.
 * It also gets no fault strip — there is no room for one in a sentence, so a
 * formula that will not parse simply dims and keeps its characters.
 */
class MathInlineWidget extends WidgetType {
  private island: MathIsland | null = null;

  constructor(readonly tex: string) {
    super();
  }

  override eq(other: MathInlineWidget): boolean {
    return other.tex === this.tex;
  }

  toDOM(): HTMLElement {
    const island = new MathIsland(this.tex, false);
    this.island = island;
    void island.renderNow();
    return island.dom;
  }

  override destroy(): void {
    this.island?.dispose();
    this.island = null;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/**
 * Is `text` (one line, or the head of one) nothing but block-prefix markers —
 * indentation, `>`, a bullet, an ordinal, `#`s, a task box — with or without
 * the space that would commit the last of them?
 *
 * The language is `^[ \t]*(?:(?:>|[-*+]|[0-9]{1,9}[.)]|#{1,6}|\[[ xX]\])[ \t]*)+$`,
 * but it is SCANNED once, left to right, never handed to a regex engine: that
 * pattern backtracks catastrophically (`#{1,6}` inside `(…)+` splits a run of
 * `#`s exponentially many ways — the Apple shell's security review, 043 · #2).
 * Every token is decided by its first character, so one pass is the whole
 * answer. The macOS/iOS twin is `ProjectedBlock.isPrefixRun`
 * (BlockProjection.swift); the two are pinned to the same cases.
 */
export const isBlockPrefixRun = (text: string): boolean => {
  let i = 0;
  let sawToken = false;
  const n = text.length;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 0x20 || c === 0x09) {
      i++;
    } else if (c === 0x3e || c === 0x2d || c === 0x2a || c === 0x2b) {
      sawToken = true; // > - * +
      i++;
    } else if (c === 0x23) {
      sawToken = true; // any run of `#` is #{1,6} tokens back to back
      while (i < n && text.charCodeAt(i) === 0x23) i++;
    } else if (c >= 0x30 && c <= 0x39) {
      let digits = 0;
      while (i < n && text.charCodeAt(i) >= 0x30 && text.charCodeAt(i) <= 0x39) {
        if (++digits > 9) return false;
        i++;
      }
      const close = text.charCodeAt(i);
      if (close !== 0x2e && close !== 0x29) return false; // . or )
      sawToken = true;
      i++;
    } else if (c === 0x5b) {
      const box = text.charCodeAt(i + 1);
      if (box !== 0x20 && box !== 0x78 && box !== 0x58) return false; // ' ' x X
      if (text.charCodeAt(i + 2) !== 0x5d) return false; // ]
      sawToken = true;
      i += 3;
    } else {
      return false;
    }
  }
  return sawToken;
};

/**
 * A line that is nothing but block prefixes, the last COMMITTED by the space
 * that ends it — `# `…`###### `, `- `/`* `/`+ `, `1. `/`1) `, `- [ ] `, `> `,
 * nested or indented (043 · #2, D-385 as amended).
 */
const isCommittedPrefixLine = (text: string): boolean => text.endsWith(' ') && isBlockPrefixRun(text);

/**
 * The caret's line, when this projection would leave it with **no real text** —
 * every run on it concealed or substituted — or `null`.
 *
 * Such a line keeps its markers VISIBLE while the caret is on it
 * (2026-09-01; spec "typing markdown in Visual mode").
 * Two reasons, and the second is why it is not merely a nicety:
 *
 *  1. **You cannot see what you are typing.** The A1 ruling — a bare `#`
 *     concealed itself under the reader's finger — generalized from headings to
 *     every marker. `>`, `> `, `- `, `# ` and `---` are all whole-line markers.
 *  2. **It corrupts the document.** With every run replaced, the line has no
 *     real text for the browser's native input to anchor to, and CodeMirror
 *     misattributes the next character: typing `> quoted` into an empty document
 *     produced `` ` quoted>` ``, the marker migrated to the end. Deterministic in
 *     Chromium, invisible to jsdom — only Sprig Edit's `seamless.spec.ts` e2e
 *     catches it. It is latent without this rule too: clicking into an existing
 *     lone `>` line and typing reaches the same state.
 *
 * A **substituted** run is not text. `▎`, `– ` and the drawn rule are stand-in
 * glyphs this module draws, not characters the document holds, so a line of
 * nothing but those is exactly the dangerous case.
 *
 * The rule itself lives in the core as `fully_replaced_lines`
 * (`crates/amicus-editor/src/rich_projection.rs`), which is what the four native
 * shells call. It is restated here rather than imported for the reason stated at
 * the top of this file: the editor redefines the projection shape structurally
 * so it does not depend on `@sprigedit/editor-wasm`. The two are pinned to the same
 * answers by this module's tests and the core's.
 */
const caretLineFullyReplaced = (
  state: CmEditorState,
  block: VisualBlock,
  projection: RichBlockProjection,
  caret: number,
  isActive: boolean,
): { from: number; to: number; committed: boolean } | null => {
  if (!isActive) return null;
  if (caret < block.start || caret > block.end) return null;
  const line = state.doc.lineAt(caret);
  const from = Math.max(line.from, block.start);
  const to = Math.min(line.to, block.end);
  if (to <= from) return null; // an empty line has nothing to replace
  const hasRealText = projection.runs.some(
    (run) =>
      run.kind === 'copied' &&
      run.class !== 'softBreak' &&
      block.start + run.start < to &&
      block.start + run.end > from,
  );
  if (hasRealText) return null;
  // **A COMMITTED prefix is not typed blind** (2026-10-18; design 043 ·
  // #2; D-385 as amended). Once its trailing space commits it, the prefix
  // takes the presentation the settled projection draws — concealed `# `, the
  // `–` bullet, the quote bar — with the caret still on the line. What still
  // reveals is the UNCOMMITTED marker (`#`, `>`, `-`) and what the settled
  // projection leaves literal on purpose: a thematic break is a rule, not a
  // prefix, so a `rule` run keeps the reveal.
  //
  // Reason 2 above — native input with nothing to anchor to — is real, and
  // it was measured again for this ruling: a STAND-IN glyph (`– `, `▎ `) that
  // replaces the end of the caret's line leaves the browser's caret BEFORE an
  // uneditable span, and Chromium types there — `> -` became `- >`. A
  // CONCEALED run is safe: its anchor is hidden (`ConcealedMarkerWidget`), and
  // the caret sits after it. So a committed line is drawn by `blockDecorations`
  // with every marker CONCEALED and each stand-in as a separate point widget
  // in front of it — the screen the settled projection draws, the DOM the
  // browser can type against. `committed: true` asks for exactly that.
  // Pinned in Chromium and Gecko by Sprig Edit's `committed-prefix.spec.ts` e2e.
  const isRule = projection.runs.some(
    (run) => run.class === 'rule' && block.start + run.start < to && block.start + run.end > from,
  );
  const committed = !isRule && isCommittedPrefixLine(state.doc.sliceString(from, to));
  return { from, to, committed };
};

/**
 * Marks the prefix Backspace's own deletion (043 · #2) so the delete filter
 * does not widen it to the whole atomic marker — deleting just the committing
 * space is the point.
 */
const prefixBackspaceEdit = Annotation.define<boolean>();

/** The atomic-range marker value — its presence is all `atomicRanges` needs. */
class AtomicMarker extends RangeValue {}
const atomicMarker = new AtomicMarker();

/**
 * A concealed marker has no interactive content. Leave its empty anchor
 * editable on Gecko so CodeMirror's workaround for uneditable widgets does not
 * move the DOM caret back into the preceding text (#2940). The atomic range
 * still owns cursor traversal; the widget contributes no text to the document.
 *
 * `editable` and `isHidden` are the pinned CM view's internal WidgetType hooks
 * (also used by its BreakWidget). Real-browser source assertions cover this
 * integration: an empty default replacement silently corrupts trailing prose
 * on Gecko. Other engines need the default uneditable boundary.
 */
class ConcealedMarkerWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    return document.createElement('span');
  }
  get isHidden(): boolean {
    return true;
  }
  get editable(): boolean {
    return typeof navigator !== 'undefined' && /gecko\/\d/i.test(navigator.userAgent);
  }
  override ignoreEvent(): boolean {
    return false;
  }
}
const concealedMarkerWidget = new ConcealedMarkerWidget();

// Block-affordance classification is OWNED by the Rust core (#1230): its
// `rich_projection` ships the affordance, so Rich mode never re-scans markdown
// with a second, inevitably drifting host grammar.

/**
 * Is this block a footnote definition? True when its projection opens with the
 * hanging ordinal a `[^label]: ` becomes.
 *
 * Asked of the PROJECTION rather than the source, so it agrees with the core
 * about what a definition is — and answers `false` before the core is ready,
 * which is right: a Notes edge over unprojected raw text would be chrome
 * announcing a region that is not rendered yet.
 */
const isNoteBlock = (projection: RichBlockProjection | null): boolean =>
  projection?.runs[0]?.class === 'footnoteMarker';

/**
 * Whether a block takes the hybrid widget escape hatch (code fence / image /
 * pp-block): rendered as a widget when the caret is outside, raw source when
 * inside. Before the deferred core is ready there are no core-segmented blocks,
 * so the safe fallback is raw source rather than a second parser.
 */
const isWidgetBlock = (projection: RichBlockProjection | null): boolean =>
  projection?.affordance === 'codeFence' || projection?.affordance === 'image' || projection?.affordance === 'ppBlock';

/**
 * Does a block of this kind state its boundary when the caret is in it?
 *
 * **027 · S4 · 5 as amended by 033 · finding 10.** The rule was argued about
 * the fence — where a block's extent is genuinely a question, because the code
 * and the page are the same words until something says otherwise — and then
 * generalised to every kind. A reader filed the generalisation: the box sat
 * round the paragraph they were typing, permanently, stating something the
 * words already state.
 *
 * So the subject narrows to the kinds whose extent is ambiguous AND unstated,
 * and that leaves exactly one. A paragraph and a heading ARE their own extent.
 * A QUOTE is a container, but its bar runs the block's full height — that is the
 * boundary's whole sentence, said permanently and for every input class — so a
 * second edge round it is the app saying one thing twice (033, option A; the
 * same reason the fence and the table are out). A LIST is the one kind that asks
 * the question without answering it: where it stops, and whether the next line
 * is a new item or this item's continuation, are things ⏎ and ⌫ answer
 * differently and nothing on screen states.
 *
 * The kinds that draw their own chrome never reach here — `buildDeco` returns
 * earlier for them — so they are absent from this list rather than false in it,
 * exactly as before. `undefined` is a block built without a kind (a hand-made
 * fixture); it answers false, so a missing kind can lose a boundary and never
 * invent one. The twin is Swift's `VisualStyle.statesCaretBoundary`.
 */
const statesCaretBoundary = (kind: VisualBlock['kind']): boolean => kind === 'list';

/**
 * Walk one block's lines, telling the visitor which line OPENS the block and
 * which one CLOSES it.
 *
 * The treatments that need it have no wrapper element to draw a box around —
 * they are per-LINE decorations over the prose itself: the ACTIVE code fence,
 * which rounds its panel's top and bottom (design 015 · 2), and the pp-block's
 * source panel.
 *
 * It had a third consumer, the caret block, which used the two ENDS to rule its
 * top and bottom edges (027 · S4 · 5). 033 retired that treatment — a list's
 * boundary is now the ghost item, which decorates one line and needs no walk —
 * so the `isFirst` / `isLast` flags are currently read by the fence alone. They
 * stay because the fence genuinely needs them, not as residue.
 *
 * The block's last line is the one that reaches `block.end`; a fence that never
 * closed therefore still gets an opening line and a last line, which is what
 * both treatments want.
 */
const eachBlockLine = (
  state: CmEditorState,
  block: VisualBlock,
  visit: (line: Line, isFirst: boolean, isLast: boolean) => void,
): void => {
  const firstLineNo = state.doc.lineAt(block.start).number;
  // A block always ends inside the document, so the `doc.lines` bound is belt
  // and braces against a stale mapped range — never the normal exit.
  for (let n = firstLineNo; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    const isLast = line.to >= block.end;
    visit(line, n === firstLineNo, isLast);
    if (isLast) break;
  }
};

// Cache caps (see `BoundedCache`): each cache is keyed by full block source,
// and the ACTIVE block re-keys on every keystroke, so they must be bounded.
const PROJECTION_CACHE_CAP = 512;
const HTML_CACHE_CAP = 256;
// Table classification (#1028): `parseGfmTable` crosses JS→wasm, and `buildDeco`
// asked it of EVERY block on every rebuild (N crossings/keystroke just to answer
// "is this block a table?"). Memoize by block source like the projection cache —
// only the one changed block misses. `null` (a real "not a table" answer) is
// cached too, so it's bounded the same way and keyed by the same hot block text.
const TABLE_CACHE_CAP = 512;

/**
 * A CodeMirror extension implementing seamless Rich mode. Inject Visual mode's
 * deps plus the per-block `richProjection`. Shares the `settleVisualMode` effect,
 * so hosts drive one settle for either mode.
 */
export const richMode = (opts: RichModeOptions): Extension => {
  const htmlCache = new BoundedCache<string>(HTML_CACHE_CAP);
  const renderCached = (source: string): string => {
    const hit = htmlCache.get(source);
    if (hit !== undefined) return hit;
    const html = opts.renderBlock(source);
    htmlCache.set(source, html);
    return html;
  };

  // Memoized per-block projection — the keystroke path re-projects the ONE block
  // whose source changed; every other block (and every cursor move) is a hit.
  const projectionCache = new BoundedCache<RichBlockProjection>(PROJECTION_CACHE_CAP);
  /** Labels whose first reference has its anchor id in the current build (036 · R14). */
  const anchoredLabels = new Set<string>();
  /**
   * The cache key, which is the block source PLUS everything else the
   * projection now depends on (design 014).
   *
   * A projection used to be a pure function of one block's text. It no longer
   * is: whether a `---` opens frontmatter depends on the block being first,
   * whether `~2~` is a subscript depends on a preference, and what ordinal a
   * `[^1]` shows depends on the whole document's footnote order. Keying on the
   * source alone would serve a stale projection the moment any of those
   * changed — a switch you flip in Settings that visibly does nothing until you
   * type.
   *
   * `grammarKey` is the host's summary of the non-source inputs; it changes
   * when they do, which invalidates exactly the entries that were wrong.
   */
  const cacheKey = (source: string, blockStart: number): string =>
    `${opts.grammarKey?.() ?? ''}\u0000${blockStart === 0 ? '1' : '0'}\u0000${source}`;
  const projectCached = (source: string, blockStart: number): RichBlockProjection | null => {
    const key = cacheKey(source, blockStart);
    const hit = projectionCache.get(key);
    if (hit !== undefined) return hit;
    const projection = opts.richProjection(source, blockStart);
    // Never memoize a `null` (core not ready yet): caching it would wedge the
    // block as raw source forever, even after the core warms — the next
    // rebuild/settle must be free to fetch the real projection.
    if (projection !== null) projectionCache.set(key, projection);
    return projection;
  };

  // Memoized table classification (#1028): same per-block discipline as the
  // projection cache, so the keystroke path crosses the wasm boundary for the
  // ONE changed block instead of once per block. A `GfmTable` and a `null`
  // ("not a table") are both cached, so re-keying on edit add/removes tables
  // correctly — a no-longer-table block's new source is a miss and reparses.
  // `has()` distinguishes a cached `null` from a cache miss (`get` returns
  // `undefined` for both).
  const tableCache = new BoundedCache<GfmTable | null>(TABLE_CACHE_CAP);
  const tableCached = (source: string): GfmTable | null => {
    if (tableCache.has(source)) return tableCache.get(source) ?? null;
    const table = parseGfmTable(source);
    tableCache.set(source, table);
    return table;
  };

  // Same interactive table bridge as Visual mode — Rich mode keeps the widget
  // mounted even when the caret's block is the table.
  const tableHost: TableWidgetHost = {
    renderCell: (text) => (text === '' ? '' : inlineCellHtml(renderCached(text), text)),
    replaceSource: (view, dom, source) => {
      if (!view.contentDOM.contains(dom)) return;
      const start = view.posAtDOM(dom);
      const blocks = view.state.field(field).blocks;
      const block = blocks.find((b) => b.start === start) ?? blocks.find((b) => start >= b.start && start < b.end);
      if (block === undefined) return;
      if (view.state.doc.sliceString(block.start, block.end) === source) return;
      view.dispatch({ changes: { from: block.start, to: block.end, insert: source } });
    },
  };

  // A code block owns its language and its own removal (design 015 · 2), in
  // both of the shapes a fence takes here: the rendered widget below, and the
  // ACTIVE fence's head — which is a widget substituted for the opening
  // delimiter, so it resolves to the delimiter LINE rather than to a block, and
  // takes its own resolver.
  const fenceHost = createBlockFenceHost((view) => view.state.field(field).blocks, opts.fence?.setLanguage);

  /** Emit decorations + atomic ranges for one text block's projection. */
  const blockDecorations = (
    state: CmEditorState,
    block: VisualBlock,
    caret: number,
    isActive: boolean,
    out: CmRange<Decoration>[],
    atoms: CmRange<AtomicMarker>[],
  ): void => {
    const source = state.doc.sliceString(block.start, block.end);
    const projection = projectCached(source, block.start);
    // No projection yet (core still warming): leave the block as raw source.
    if (projection === null) return;

    // One line decoration per line, with classes ACCUMULATED across runs: a
    // line can be both a quote and a heading (`> # T`), and the layout classes
    // (#1977) ride alongside the scale classes. Flushed once after the run loop.
    const lineClasses = new Map<number, Set<string>>();
    const decorateLine = (pos: number, cls: string): void => {
      const line = state.doc.lineAt(pos);
      const set = lineClasses.get(line.from) ?? new Set<string>();
      for (const c of cls.split(' ')) set.add(c);
      lineClasses.set(line.from, set);
    };

    // The caret block (027 · S4 · 5, amended by 033 · finding 10): a block whose
    // extent is ambiguous AND UNSTATED states its boundary when you are in it,
    // not before — which after option A is a list, and only a list.
    // At rest the page is prose; the container under the caret takes the
    // fence's own two-state treatment — its edges go to `--edge-strong` — so
    // nothing new has to be learned to read it. Which kinds qualify is
    // `statesCaretBoundary`, and the argument is there.
    //
    // Every block kind that already carries an active state draws its own and
    // never reaches here: a table stays its widget, an active fence keeps its
    // head and panel lines, an image stays rendered, a pp-block gets its source
    // panel and display math its head. All of them return earlier in
    // `buildDeco`, which is why this needs no exclusion list of its own — the
    // branch order IS the list.
    //
    // Emitted through `decorateLine` rather than as its own ranges: `buildDeco`
    // reruns on every selection change, and unlike the fence's walk this one
    // runs for whatever block the caret happens to be in, so it must cost one
    // line decoration per line of ONE block and nothing per document.
    //
    // A block that presents as NOTHING is the one exception, and it is the
    // ruling's own: a zero-key frontmatter block projects to an empty label
    // (S4 · 1 — no door where there is no room), and an edge drawn round an
    // empty line would put back the mark the label was just denied.
    //
    // The walk is over SOURCE lines but the decoration lands on VISUAL ones,
    // and under `softWrap` (#2674) those stop being the same thing: a seam
    // joins two source lines into one `.cm-line`, and CodeMirror keeps only the
    // FIRST of the two line decorations when it merges them. Decorating each
    // source line would therefore drop `--close` on any paragraph whose last
    // two lines are joined — an open-bottomed box around the block you are
    // actually in, the exact defect the `--open.--close` rule in editor.css was
    // written to avoid at the other end. So each group of joined lines
    // decorates the line that survives.
    const softBreakStarts = new Set<number>();
    for (const run of projection.runs) {
      if (run.class === 'softBreak') softBreakStarts.add(block.start + run.start);
    }
    // **The ghost item** (033, replacing the caret boundary on lists). Drawn on
    // the BLANK LINE after the list — the row the next item would occupy — so
    // the page does not move when the caret arrives, and the document is not
    // touched at all. See `GhostItemWidget` for the argument.
    //
    // The document's LAST block has no line after it, and that case is left
    // alone here rather than given a widget row: at the end of a document there
    // is nothing below to push, so a reserved row would be free — but "free at
    // the end and a decoration everywhere else" is two implementations of one
    // pattern, and the row this is built behind has not ruled which. Recorded
    // rather than guessed.
    if (projection.text !== '' && statesCaretBoundary(block.kind)) {
      const after = block.end + 1 <= state.doc.length ? state.doc.lineAt(block.end + 1) : null;
      // **Shown at the END of the list, and in the ghost itself.**
      //
      // At the end rather than anywhere in the list (033): a ghost offered while
      // the reader is editing the third item of nine is an offer about somewhere
      // they are not, and — now that the row PUSHES the page down — it would
      // move the document under them for a reason they did not ask for. At the
      // last item it is the next thing they are going to do.
      //
      // The second half is not an afterthought: a caret in an inter-block gap
      // belongs to NO block (VIS-3), so any test keyed on the LIST goes false
      // the instant the reader arrives in the row the ghost is offering them.
      // Gating on the list alone made the ghost vanish exactly when it was
      // being used.
      const lastLine = state.doc.lineAt(Math.max(block.start, block.end - 1));
      // **The blank line is one of THREE cases, and only it was ever built.**
      //
      // `decorable` is the prototype's case: a real empty line already follows
      // the list, so the row exists and costs nothing. The other two — the end
      // of the document, and a next block with no blank line before it — have
      // no row, and they are the ones a reader WRITING a list is in. 033
      // superseded the gap model for exactly that reason; #2755 ruled what
      // replaces it, and it is a button rather than a phantom caret position.
      const decorable = after !== null && after.from > block.end && after.text === '';
      const caretAtEnd = isActive && caret >= lastLine.from && caret <= lastLine.to;
      const caretInGhost = decorable && caret >= after.from && caret <= after.to;
      const marker = ghostMarkerFor(state, block);
      if (marker !== null && (caretAtEnd || caretInGhost)) {
        if (decorable) {
          decorateLine(after.from, 'cm-rich-line-ghost');
          out.push(Decoration.widget({ widget: new GhostItemWidget(marker), side: -1 }).range(after.from));
        } else {
          out.push(
            Decoration.widget({ widget: new GhostRowWidget(marker, lastLine.to), block: true, side: 1 }).range(
              lastLine.to,
            ),
          );
        }
      }
    }

    // Task lines render the whole `- [ ] ` prefix as an interactive checkbox
    // (#689), seamless (never revealed): handle them line-first and skip the
    // runs that fall inside the replaced prefix.
    const taskPrefixEnds = new Map<number, number>(); // line.from → prefix doc-end
    for (let n = state.doc.lineAt(block.start).number; ; n++) {
      const line = state.doc.line(n);
      if (line.from >= block.end) break;
      const taskMatch = TASK_MARKER.exec(line.text);
      if (taskMatch !== null && isTaskLine(line.text)) {
        const checked = (taskMatch[2] as string).toLowerCase() === 'x';
        decorateLine(line.from, checked ? 'cm-rich-line-task cm-rich-line-task--done' : 'cm-rich-line-task');
        const prefixEnd = line.from + taskMatch[0].length;
        out.push(
          Decoration.replace({ widget: new RichTaskCheckboxWidget(checked, line.from) }).range(line.from, prefixEnd),
        );
        atoms.push(atomicMarker.range(line.from, prefixEnd));
        taskPrefixEnds.set(line.from, prefixEnd);
      }
      if (line.to >= block.end) break;
    }
    const insideTaskPrefix = (from: number): boolean => {
      const line = state.doc.lineAt(from);
      const end = taskPrefixEnds.get(line.from);
      return end !== undefined && from < end;
    };

    // The caret's line, when the projection would leave it with NO REAL TEXT.
    // Its markers stay visible and nothing on it is replaced — see
    // {@link caretLineFullyReplaced}.
    const rawLine = caretLineFullyReplaced(state, block, projection, caret, isActive);
    // An EMPTY committed heading has no `headingText` run for the scale to
    // ride on — the core concealed the whole `# ` — so the line takes it from
    // the block's own kind and its marker. The reader typing a heading sees a
    // heading-sized caret before the first letter, as on the Mac and iPad.
    if (rawLine?.committed === true && block.kind === 'heading') {
      const hashes = /^ {0,3}(#{1,6}) +$/.exec(state.doc.sliceString(rawLine.from, rawLine.to))?.[1];
      if (hashes !== undefined) decorateLine(rawLine.from, `cm-rich-line-h cm-rich-line-h${hashes.length}`);
    }

    for (const run of projection.runs) {
      const from = block.start + run.start;
      const to = block.start + run.end;
      if (to <= from) continue;
      if (insideTaskPrefix(from)) continue; // covered by the checkbox widget
      // Everything on that line renders as its own source: no replace
      // decoration, no atomic range, no stand-in glyph. The LINE classes below
      // still apply — a heading being typed is still a heading, and the reader
      // gets its scale and its gutter while they type the marker.
      const onCaretLine = rawLine !== null && from >= rawLine.from && from < rawLine.to;
      const isRaw = onCaretLine && rawLine?.committed === false;
      // A committed prefix on the caret's line (043 · #2): drawn as settled,
      // but every marker is CONCEALED and a stand-in rides in front of it as a
      // point widget — see {@link caretLineFullyReplaced} for why a stand-in
      // may not REPLACE the end of the caret's line.
      const isLivePrefix = onCaretLine && rawLine?.committed === true;

      // Heading scale rides on the LINE so content, the substituted-glyph, and
      // the caret all inherit it. Quote/list/rule lines additionally carry a
      // LAYOUT class (#1977): the substituted glyph stays the marker CONTENT
      // (byte-identical to the native substitution — golden-vector pinned), but
      // the hanging-gutter geometry and the full-height quote bar are line-level
      // treatments CSS applies, converging on the rendered/Block face.
      if (run.class === 'headingText' && run.headingLevel !== undefined) {
        // The core only ever reports heading levels 1–6 on a headingText run.
        decorateLine(from, `cm-rich-line-h cm-rich-line-h${run.headingLevel}`);
      }
      if (run.class === 'quoteBar') decorateLine(from, 'cm-rich-line-quote');
      if (run.class === 'bulletMarker' || run.class === 'orderedMarker') decorateLine(from, 'cm-rich-line-li');
      if (run.class === 'rule') decorateLine(from, 'cm-rich-line-rule');

      if (isLivePrefix) {
        if (run.kind === 'substituted') {
          const cls = SUBSTITUTE_CLASS[run.class] ?? 'cm-rich-syntax';
          out.push(Decoration.widget({ widget: new RichMarkWidget(run.text ?? '', cls), side: -1 }).range(from));
        }
        out.push(Decoration.replace({ widget: concealedMarkerWidget }).range(from, to));
        atoms.push(atomicMarker.range(from, to));
        continue;
      }

      if (isRaw) {
        // Every run on this line is concealed or substituted, so there is no
        // real text on it — show the source instead, tinted as the syntax it
        // is. Nothing is replaced and nothing is atomic, which is the whole
        // point: the line keeps characters the caret can sit between and the
        // browser can type against. The LINE classes above still applied, so a
        // heading being typed still has its scale and a quote its gutter.
        out.push(Decoration.mark({ class: 'cm-rich-syntax' }).range(from, to));
        continue;
      }

      if (run.class === 'facetPill') {
        // A task-capture facet token (#1075). With a host resolver (#1098),
        // conceal the raw token and render the resolved label `!due Fri` as a
        // widget — UNLESS the caret is inside it, when it reveals the raw token
        // (a plain pill mark) so it stays editable character-for-character, the
        // same reveal-for-edit hybrid links/fences use. Without a resolver (or
        // when the token doesn't resolve) it's a plain editable pill, as #1075.
        const caretInside = caret >= from && caret <= to;
        const token = state.doc.sliceString(from, to);
        const resolved = !caretInside ? (opts.resolveFacet?.(token) ?? null) : null;
        if (resolved !== null) {
          out.push(
            Decoration.replace({
              widget: new FacetPillWidget(token.charAt(0), resolved.marker, resolved.value),
            }).range(from, to),
          );
          atoms.push(atomicMarker.range(from, to));
        } else {
          out.push(Decoration.mark({ class: 'cm-rich-facet' }).range(from, to));
        }
        continue;
      }

      if (run.class === 'softBreak') {
        // The paragraph-internal newline, joined into one wrappable space
        // (design 029 · F2, #2674). Replacing a range that spans a line break
        // is what draws two document lines as one visual line — the same
        // mechanism code folding uses — and the widget puts the space back.
        // NO `atomicMarker`: see {@link SoftBreakWidget} for why this run is
        // the one substitution the caret must be able to cross.
        out.push(Decoration.replace({ widget: new SoftBreakWidget() }).range(from, to));
        continue;
      }

      if (run.class === 'mathInline') {
        // Inline math is the harder half (design 014 · 3b). The formula renders
        // IN PLACE at text size on the prose baseline; the caret entering it
        // does NOT reveal the TeX in the line — Visual mode never does that —
        // so the source stays behind the caret's own reveal below.
        //
        // Dispatched on CLASS, ahead of the kind chain below, and that ordering
        // is load-bearing (029 · 1 · Rule 3). The core stopped COPYING a `$…$`
        // span and now SUBSTITUTES it with its own TeX — identity substitution,
        // so the text is unchanged and only traversal becomes atomic. Left in
        // the `else if` chain it used to sit in, the generic `substituted` arm
        // matched first and rendered the raw TeX as a `RichMarkWidget`: no
        // KaTeX, no caret reveal. `softBreak` above is hoisted for the same
        // reason — a substituted run whose class needs its own answer.
        const caretInside = caret >= from - 1 && caret <= to + 1;
        if (caretInside) {
          // The one exception, and it is the design's: with the caret inside,
          // the TeX is what you are editing. It is tinted rather than replaced,
          // so the line's height, baseline and wrap are untouched.
          out.push(Decoration.mark({ class: 'cm-rich-math cm-rich-math--caret' }).range(from, to));
        } else {
          out.push(
            Decoration.replace({ widget: new MathInlineWidget(state.doc.sliceString(from, to)) }).range(from, to),
          );
          atoms.push(atomicMarker.range(from, to));
        }
        continue;
      }

      if (run.kind === 'concealed') {
        out.push(Decoration.replace({ widget: concealedMarkerWidget }).range(from, to));
        atoms.push(atomicMarker.range(from, to));
      } else if (run.kind === 'substituted') {
        const cls = SUBSTITUTE_CLASS[run.class] ?? 'cm-rich-syntax';
        // The FIRST reference to a note is the return link's target (036 ·
        // R14): one id per label, as an anchor target has to be.
        const label =
          run.class === 'footnoteRef' ? FOOTNOTE_REFERENCE.exec(state.doc.sliceString(from, to))?.[1] : undefined;
        const attrs = label !== undefined && !anchoredLabels.has(label) ? { id: referenceAnchorId(label) } : undefined;
        if (label !== undefined && attrs !== undefined) anchoredLabels.add(label);
        out.push(Decoration.replace({ widget: new RichMarkWidget(run.text ?? '', cls, attrs) }).range(from, to));
        atoms.push(atomicMarker.range(from, to));
      } else if (run.class === 'orderedMarker') {
        // Ordered markers keep their number visible (an authored value), restyled
        // to match the rendered accent treatment.
        out.push(Decoration.mark({ class: 'cm-rich-olmarker' }).range(from, to));
      } else {
        const cls = CONTENT_CLASS[run.class];
        if (cls !== undefined) out.push(Decoration.mark({ class: cls }).range(from, to));
      }
    }

    // Flush the accumulated per-line classes as ONE line decoration each.
    // `Decoration.set(…, true)` sorts later, so emission order is free.
    for (const [lineFrom, classes] of lineClasses) {
      out.push(Decoration.line({ class: [...classes].join(' ') }).range(lineFrom));
    }
  };

  interface RichBuild {
    readonly deco: DecorationSet;
    readonly atoms: RangeSet<AtomicMarker>;
  }

  const buildDeco = (state: CmEditorState, blocks: readonly VisualBlock[]): RichBuild => {
    const caret = state.selection.main.head;
    const active = activeIndex(blocks, caret);
    anchoredLabels.clear();
    const ranges: CmRange<Decoration>[] = [];
    const atoms: CmRange<AtomicMarker>[] = [];
    // Whether the block before this one was a footnote definition — the Notes
    // edge marks the START of the run, not every note in it.
    let prevWasNote = false;
    blocks.forEach((block, i) => {
      if (block.end <= block.start) return;
      const source = state.doc.sliceString(block.start, block.end);
      const table = tableCached(source);
      if (table !== null) {
        // Tables stay the interactive widget even while "active" — the widget is
        // the editing surface (no raw-pipes escape hatch).
        ranges.push(
          Decoration.replace({ widget: new TableWidget(source, tableHost), block: true }).range(block.start, block.end),
        );
        return;
      }
      if (isWidgetBlock(projectCached(source, block.start))) {
        // Visual mode conceals markers in EVERY block, including the active one.
        // Code fences conceal their delimiters (below); images stay rendered and
        // are edited through the image popover, so neither drops to raw source.
        // Only a pp-block still reveals — Wiki gives it a designed source panel.
        const affordance = projectCached(source, block.start)?.affordance;
        const isFence = affordance === 'codeFence';
        const isImage = affordance === 'image';
        if (i === active && isImage) {
          // The picture stays on screen with the caret in it — the popover is
          // the editing surface, exactly as the table widget is for tables.
          ranges.push(
            Decoration.replace({ widget: new BlockWidget(renderCached(source), source, fenceHost), block: true }).range(
              block.start,
              block.end,
            ),
          );
          return;
        }
        if (i === active && isFence) {
          // ACTIVE CODE FENCE — pure WYSIWYG (no ``` on screen).
          //
          // A code block is the one "widget" whose content the reader is meant
          // to see verbatim: the only real syntax is the delimiter lines and the
          // info string. So instead of dropping to raw source, conceal the two
          // delimiters (the opening one substituted by a language chip) and
          // leave the code lines as live, highlighted, editable text — the
          // fence's interior already parses with the real grammar in this mode.
          //
          // Only the delimiter TEXT is concealed, never the trailing newline:
          // collapsing the line break would merge the delimiter line into the
          // code and make the block impossible to leave by arrowing.
          const parsedFence = opts.fence?.parse(source) ?? null;
          if (parsedFence === null) return;
          eachBlockLine(state, block, (line) => {
            const relativeFrom = line.from - block.start;
            const relativeTo = line.to - block.start;
            const opening =
              relativeFrom === parsedFence.openingRange.start && relativeTo === parsedFence.openingRange.end;
            const closing =
              parsedFence.closingRange !== undefined &&
              relativeFrom === parsedFence.closingRange.start &&
              relativeTo === parsedFence.closingRange.end;
            const delimiter = opening || closing;
            // The delimiter lines carry an edge modifier so the panel can round
            // its top and bottom without a wrapper element (these are per-LINE
            // decorations — there is no single box to draw a border around).
            // The modifier rides the DELIMITER rather than the walk's own first/
            // last line: an unclosed fence has no bottom delimiter, and drawing
            // one there would close a panel the source leaves open.
            const edge = opening ? ' cm-rich-line-fence--open' : closing ? ' cm-rich-line-fence--close' : '';
            ranges.push(Decoration.line({ class: `cm-rich-line-fence${edge}` }).range(line.from));
            if (delimiter && line.to > line.from) {
              // The OPENING delimiter becomes the block's head — the language
              // picker and delete, present whether or not the fence names a
              // language. The closing one has nothing to say, so it conceals to
              // an empty line that reads as the panel's bottom padding — and
              // gives the caret somewhere to rest on the way out.
              ranges.push(
                opening
                  ? Decoration.replace({
                      widget: new FenceHeadWidget(parsedFence.info, fenceHost),
                    }).range(line.from, line.to)
                  : Decoration.replace({}).range(line.from, line.to),
              );
              atoms.push(atomicMarker.range(line.from, line.to));
            }
          });
          return;
        }
        if (i !== active) {
          ranges.push(
            Decoration.replace({ widget: new BlockWidget(renderCached(source), source, fenceHost), block: true }).range(
              block.start,
              block.end,
            ),
          );
        } else if (projectCached(source, block.start)?.affordance === 'ppBlock') {
          // The ACTIVE pp-block reveals its fenced source as a designed source
          // panel (B3 #1627): tag each line so the host styles the region (the
          // wiki paints the --accent-tint wash + mono; hosts without CSS for it
          // — Edit — show plain source, unchanged). The block is non-empty
          // (guarded above) and ends within the document, so the walk always
          // terminates on the block's last line.
          eachBlockLine(state, block, (line) => {
            ranges.push(Decoration.line({ class: 'cm-rich-line-ppsource' }).range(line.from));
          });
        }
        return;
      }
      // Display math (design 014 · 3). Contained on the 012 signature-block
      // shape, headed `TeX` — the notation, not a language, because that is the
      // truth about the characters underneath whichever spelling the author
      // used. With no TeX runtime staged yet this IS the block's designed
      // never-parsed state: the author's own characters in mono, at the block's
      // own width. Raw text, contained — not a broken graphic.
      if (projectCached(source, block.start)?.affordance === 'mathBlock') {
        // The ACTIVE block keeps its source: a display formula is the one place
        // the caret has to reach the TeX itself, and the pinned render above it
        // is an affordance inside the block, not a mode — the document around
        // it is still Visual.
        if (i === active) {
          for (let n = state.doc.lineAt(block.start).number; ; n++) {
            const line = state.doc.line(n);
            if (line.from >= block.end) break;
            const first = line.from === block.start;
            ranges.push(
              Decoration.line({
                class: first ? 'cm-rich-line-math cm-rich-line-math--head' : 'cm-rich-line-math',
              }).range(line.from),
            );
            if (line.to >= block.end) break;
          }
          prevWasNote = false;
          return;
        }
        ranges.push(
          Decoration.replace({ widget: new MathBlockWidget(source), block: true }).range(block.start, block.end),
        );
        prevWasNote = false;
        return;
      }

      // Frontmatter (design 014 · 1): the whole block becomes the label. Not a
      // treatment of the metadata — a door to the tool that edits it.
      // 027 · S4 · 1: a label that names concealed content IS the control that
      // opens it — and it is never printed when there is nothing behind it. The
      // KEY COUNT is the core's to make (`rich_projection`), so this layer
      // suppresses on the words it was handed, never on a count of its own: an
      // empty (or blank) label means the core found no metadata worth a door.
      const fm = projectCached(source, block.start);
      if (fm?.affordance === 'frontmatter' && fm.text.trim() !== '') {
        // Keep the line break immediately before following content in the
        // document view. Replacing through the next line's start swallows
        // its line decoration, including the first heading's scale.
        const end = block.end < state.doc.length && source.endsWith('\n') ? block.end - 1 : block.end;
        ranges.push(
          Decoration.replace({ widget: new FrontmatterLabelWidget(fm.text.trimEnd()), block: true }).range(
            block.start,
            end,
          ),
        );
        atoms.push(atomicMarker.range(block.start, end));
        prevWasNote = false;
        return;
      }

      // The Notes edge (design 014 · 2): one mono word and a hairline above the
      // FIRST definition of the run at the foot. It does the work the concealed
      // `[^1]:` labels used to do — it says "these paragraphs are apparatus,
      // not prose", so the last note does not read as the document's
      // conclusion. Only the first, so a five-note document gets one edge.
      const noteProjection = projectCached(source, block.start);
      const isNote = isNoteBlock(noteProjection);
      if (isNote && !prevWasNote) ranges.push(Decoration.line({ class: 'cm-rich-line-notes' }).range(block.start));
      if (isNote) {
        // The way back (036 · R14): a ↩ at the note's end. The label is read
        // off the source (the projection carries the ORDINAL, which is what
        // the link is labelled with); side 1 keeps the block's own end, where
        // the caret rests, in front of it.
        const label = FOOTNOTE_DEFINITION.exec(source)?.[1];
        if (label !== undefined) {
          const ordinal = noteProjection?.runs[0]?.text ?? '';
          ranges.push(
            Decoration.widget({ widget: new FootnoteReturnWidget(label, ordinal), side: 1 }).range(block.end),
          );
        }
      }
      prevWasNote = isNote;
      blockDecorations(state, block, caret, i === active, ranges, atoms);
    });
    return {
      // Mixed mark/replace/line decorations arrive unsorted; let CM sort them.
      deco: Decoration.set(ranges, true),
      atoms: RangeSet.of(
        atoms.map((a) => a.value.range(a.from, a.to)),
        true,
      ),
    };
  };

  interface RichState {
    readonly blocks: readonly VisualBlock[];
    readonly deco: DecorationSet;
    readonly atoms: RangeSet<AtomicMarker>;
  }

  const field = StateField.define<RichState>({
    create(state) {
      const blocks = opts.segment(state.doc.toString());
      const built = buildDeco(state, blocks);
      return { blocks, ...built };
    },
    update(value, tr: Transaction): RichState {
      const settling = tr.effects.some((e) => e.is(settleVisualMode));

      // Settle (idle): the only path that re-segments the whole document.
      if (settling) {
        const blocks = opts.segment(tr.state.doc.toString());
        return { blocks, ...buildDeco(tr.state, blocks) };
      }

      // Any edit re-segments. Selection moves still rebuild from caches: the
      // typed-in block's projection is the only cache miss on a keystroke.
      //
      // This used to MAP the cached ranges through the change, re-segmenting
      // only for a whole-document replacement, and that is what made typing
      // markdown in Visual mode feel broken (spec
      // "typing markdown in Visual mode"). Mapping is
      // not merely stale, it is WRONG at a block edge: `mapPos(start, 1)` slides
      // a block's start PAST an insertion at that start and `mapPos(end, -1)`
      // holds its end BEFORE one at the end, so text typed at either edge
      // belonged to no block and was never projected. Typing `# ` in front of
      // `para` left raw `# para` on screen; `- item` on the line after a
      // paragraph kept its marker. The host's settle debounce is 700ms AND
      // resets per keystroke, so through a burst of typing it never fired at
      // all — the markup sat there for the whole sentence.
      //
      // Affordable, and measured rather than assumed: the core's `segment` is a
      // line scan costing ~0.06ms over a 1.6k document, 0.35ms over 16k and
      // 6.4ms over 330k, against a `buildDeco` pass that was already O(blocks)
      // on every keystroke (~4.2ms on a 25k document before this change, ~5.2ms
      // after).
      //
      // Safe only WITH {@link caretLineFullyReplaced}. Segmenting per keystroke
      // is what lets a marker-only block form under the caret, and a line whose
      // every run is replaced corrupts native input (#1981 — whose old note here
      // blamed staleness, which is wrong: rebuilding the table every keystroke
      // reproduces it immediately). That rule removes the state; this branch may
      // not be re-enabled without it.
      if (tr.docChanged) {
        const blocks = opts.segment(tr.state.doc.toString());
        return { blocks, ...buildDeco(tr.state, blocks) };
      }
      if (tr.selection) {
        return { blocks: value.blocks, ...buildDeco(tr.state, value.blocks) };
      }
      return value;
    },
    provide: (f) => [
      EditorView.decorations.from(f, (v) => v.deco),
      // Make concealed/substituted markers atomic: the caret skips them (arrow
      // keys, shift-select) and can never land inside a marker — seamless.
      EditorView.atomicRanges.from(f, (v) => () => v.atoms),
    ],
  });

  // Backspace/delete that touches a concealed or substituted marker deletes the
  // WHOLE marker (the "remove the bold-ness" gesture). CM's atomic ranges skip
  // markers on cursor motion, but a deletion that intersects one should remove it
  // wholesale rather than leave an unbalanced `*`. This filter expands any
  // deletion change to cover every atomic range it overlaps; insertions and
  // replacements pass through untouched.
  const deleteFilter = EditorState.transactionFilter.of((tr) => {
    // ONLY actual delete gestures (backspace/delete, `delete.*` user events).
    // Excluding non-delete transactions keeps undo/redo and programmatic edits
    // from being widened to swallow an adjacent marker.
    if (!tr.docChanged || !tr.isUserEvent('delete')) return tr;
    if (tr.annotation(prefixBackspaceEdit) === true) return tr;
    const atoms = tr.startState.field(field, false)?.atoms;
    if (atoms === undefined) return tr;
    let expanded = false;
    const specs: { from: number; to: number; insert: string }[] = [];
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      let from = fromA;
      let to = toA;
      if (inserted.length === 0 && toA > fromA) {
        // A pure deletion: widen to any atomic range it genuinely OVERLAPS (not
        // one that merely touches an edge) so a backspace clipping a concealed/
        // substituted marker removes the whole marker.
        atoms.between(fromA, toA, (af, at) => {
          if (af >= toA || at <= fromA) return; // touching only — not an overlap
          if (af < from) from = af;
          if (at > to) to = at;
        });
        if (from !== fromA || to !== toA) expanded = true;
      }
      specs.push({ from, to, insert: inserted.toString() });
    });
    if (!expanded) return tr;
    // Omit `selection`: CM maps the start state's selection through the widened
    // changes, which lands the caret at the deletion start (the backspace result).
    return { changes: specs, scrollIntoView: true, userEvent: 'delete' };
  });

  // Clicks on rendered widgets (fences/images) map to source positions, which
  // activates the block (raw source) for editing — same plumbing as Visual mode.
  const clickToActivate = EditorView.domEventHandlers({
    mousedown(event, view) {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target === null) return false;
      if (target.closest('.ed-tablewrap') !== null) return false;
      if (target.closest('.au-md-copy') !== null) {
        event.preventDefault();
        return true;
      }
      const widget = target.closest('.cm-visual-block');
      if (widget === null) return false;
      const start = view.posAtDOM(widget);
      const offset = caretTextOffset(widget, event.clientX, event.clientY);
      const blocks = view.state.field(field).blocks;
      // An image is edited through its popover, not by typing — clicking the
      // picture IS the "edit this image" gesture. It has to open here rather
      // than from a caret watcher: the block widget refuses to hold a caret, so
      // a selection-driven open closes itself on the next transaction.
      const image = imageAt(view.state, start);
      view.dispatch({
        selection: { anchor: widgetClickAnchor(view, widget, blocks, start, offset, opts.mapToSource) },
        ...(image !== null ? { effects: openImagePopoverEffect.of(image) } : {}),
      });
      // Focus the EDITOR only when nothing else claimed focus. The image popover
      // focuses its first field on mount; stealing focus back here blurred that
      // field, and the field's blur-commit then tore the popover down in the
      // same frame — it appeared to never open at all.
      if (image === null) view.focus();
      return true;
    },
  });

  // --- Link-URL popover (#1032) ---
  //
  // Resolve the link whose visible text contains `pos`, from the SAME per-block
  // projection the decorations use (no re-parse). The block holding `pos` comes
  // from the field's cached block table; its projection is a cache hit.
  const linkAt = (state: CmEditorState, pos: number): LinkAtCaret | null => {
    const blocks = state.field(field, false)?.blocks;
    if (blocks === undefined) return null;
    const block = blocks.find((b) => pos >= b.start && pos <= b.end);
    if (block === undefined || block.end <= block.start) return null;
    const source = state.doc.sliceString(block.start, block.end);
    const projection = projectCached(source, block.start);
    if (projection === null) return null;
    // Tables / fences / images aren't seamless inline-link blocks. The Rust
    // core's `affordance` classifies fences/images (#1230); tables stay the
    // memoized wasm-table check.
    if (tableCached(source) !== null || isWidgetBlock(projection)) return null;
    return findLinkAtCaret(projection, block.start, source, pos);
  };

  const popover = linkPopover({ linkAt });

  // --- Image popover ---
  //
  // The image block containing `pos`. Unlike `linkAt` this does NOT read the run
  // table: the core classifies the block `affordance: 'image'` but emits one
  // plain run over the whole thing, so the parts are located by parsing the
  // block source. The affordance check is what makes that safe — the core has
  // already decided this block is an image.
  const imageAt = (state: CmEditorState, pos: number): ImageAtCaret | null => {
    const blocks = state.field(field, false)?.blocks;
    if (blocks === undefined) return null;
    const block = blocks.find((b) => pos >= b.start && pos <= b.end);
    if (block === undefined || block.end <= block.start) return null;
    const source = state.doc.sliceString(block.start, block.end);
    const projection = projectCached(source, block.start);
    if (projection?.affordance !== 'image') return null;
    return findImageInBlock(block.start, source);
  };

  const imgPopover = imagePopover({ imageAt });

  // --- The footnote peek (design 014 · 2) ---
  //
  // Opened by CLICKING a reference, never by the caret arriving: a superscript
  // ordinal is a destination, and destinations are followed deliberately. That
  // is also why the peek does not auto-open the way the link popover does —
  // reading a sentence that happens to carry a note must not summon a panel.
  const peek = footnotePeek({
    noteAt: (state, pos) => opts.noteAt?.(state.doc.toString(), pos) ?? null,
  });

  const peekOnClick = EditorView.domEventHandlers({
    mousedown: (event, view) => {
      if (opts.noteAt === undefined) return false;
      const target = event.target;
      if (!(target instanceof Element) || target.closest('.cm-rich-fnref') === null) return false;
      const pos = view.posAtDOM(target);
      const note = opts.noteAt(view.state.doc.toString(), pos);
      if (note === null) return false;
      event.preventDefault();
      view.dispatch({ effects: openFootnotePeekEffect.of(note) });
      return true;
    },
  });

  // The way back (design 036 · R14): the ↩ at a note's end navigates to the
  // reference that cited it. Dispatched on the view rather than left to the
  // anchor's own href: CodeMirror virtualises the DOM, so the target may have
  // no element yet — but it always has a position. The click is swallowed too,
  // or the browser would follow the hash on its own and stamp it on the URL.
  const returnOnClick = EditorView.domEventHandlers({
    mousedown: (event, view) => {
      const target = event.target;
      if (!(target instanceof Element)) return false;
      const back = target.closest('.cm-rich-fnreturn');
      if (back === null) return false;
      event.preventDefault();
      const pos = footnoteReferencePos(view.state.doc.toString(), back.getAttribute('data-fnlabel') ?? '');
      if (pos === null) return true;
      view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
      view.focus();
      return true;
    },
    click: (event) => {
      const target = event.target;
      if (!(target instanceof Element) || target.closest('.cm-rich-fnreturn') === null) return false;
      event.preventDefault();
      return true;
    },
  });

  // Auto-open the popover when a collapsed caret lands inside a link's visible
  // text. Only on a real selection move (not docChanged — typing inside a link
  // shouldn't pop it on every keystroke) and only for a collapsed selection
  // (a range selection means the user is selecting, not editing the target).
  // Skip re-dispatch when the popover is already open for THIS link (a caret
  // move within the same link text), which would otherwise rebuild the popover
  // DOM and drop an in-progress edit; the field's own update closes it when the
  // caret leaves the link.
  const autoOpen = EditorView.updateListener.of((u) => {
    if (!u.selectionSet || u.docChanged) return;
    const sel = u.state.selection.main;
    if (!sel.empty) return;
    const link = linkAt(u.state, sel.head);
    if (link === null) return;
    const open = u.state.field(popover.field).link;
    if (open !== null && open.urlStart === link.urlStart) return; // already open for this link
    u.view.dispatch({ effects: openLinkPopoverEffect.of(link) });
  });

  /**
   * **Typing in the ghost manifests the item.**
   *
   * The ghost adds nothing to the document, so this is what makes it real: an
   * insertion on an empty line whose predecessor is a list item goes in behind
   * that list's marker instead of on its own. `markerAfter` is the same
   * function the widget draws from, so what the reader is shown and what they
   * get cannot disagree.
   *
   * Only a collapsed, non-empty insertion — a paste of several lines, or a
   * replacement over a selection, is not someone starting the next item.
   */
  const manifestGhost = EditorView.inputHandler.of((view, from, to, text) => {
    if (from !== to || text === '' || text.includes('\n')) return false;
    const line = view.state.doc.lineAt(from);
    if (line.text !== '' || line.number <= 1) return false;
    const marker = markerAfter(view.state.doc.line(line.number - 1).text);
    if (marker === null) return false;
    view.dispatch({
      changes: { from: line.from, insert: marker + text },
      selection: { anchor: line.from + marker.length + text.length },
      userEvent: 'input.type',
    });
    return true;
  });

  /**
   * **Backspace right after a concealed block prefix un-makes it** (043 · #2,
   * D-385 as amended): it deletes the committing space and stops, so the
   * literal, uncommitted form comes back — exactly what Backspace did while
   * the prefix was visible. Without it the delete filter widens the deletion
   * to the whole atomic marker and a `# ` the reader never saw vanishes whole.
   *
   * The word-deletion chord (⌥⌫ on the Mac, Ctrl+Backspace elsewhere) does
   * the same and stops there: the marker is invisible, so a word deletion must
   * never reach past it into the text before. Bound as a KEY rather than read
   * off the transaction, so the very start of the document — where there is
   * nothing before the hidden `# ` but the document's edge — is covered too.
   *
   * It applies only where the caret ENDS a line that is nothing but prefix
   * markers AND the character it would delete is one the reader cannot see as
   * itself — inside a run the projection conceals or substitutes. A copied
   * ordinal (`1. `), a task box (copied by the core), a literal `**` or `#1.`
   * keep the editor's own deletion. Never during IME composition. The Apple
   * twin is `BlockProjectionTable.prefixBackspace`.
   */
  const prefixBackspace = (view: EditorView): boolean => {
    if (view.composing) return false;
    const { state } = view;
    const sel = state.selection.main;
    if (!sel.empty || state.selection.ranges.length > 1) return false;
    const caret = sel.head;
    const blocks = state.field(field, false)?.blocks;
    if (blocks === undefined) return false;
    const block = blocks[activeIndex(blocks, caret)];
    if (block === undefined || caret <= block.start) return false;
    const projection = projectCached(state.doc.sliceString(block.start, block.end), block.start);
    if (projection === null || projection.affordance !== 'none') return false;
    const line = state.doc.lineAt(caret);
    const lineFrom = Math.max(line.from, block.start);
    if (caret !== Math.min(line.to, block.end) || caret <= lineFrom) return false;
    if (!isBlockPrefixRun(state.doc.sliceString(lineFrom, caret))) return false;
    const rel = caret - 1 - block.start;
    const hidden = projection.runs.find((r) => rel >= r.start && rel < r.end);
    if (hidden === undefined || hidden.kind === 'copied' || hidden.class === 'rule') return false;
    view.dispatch({
      changes: { from: caret - 1, to: caret },
      selection: { anchor: caret - 1 },
      annotations: prefixBackspaceEdit.of(true),
      userEvent: 'delete.backward',
      scrollIntoView: true,
    });
    return true;
  };

  // HIGHEST: the markdown keymap's `deleteMarkupBackward` (Prec.high, in
  // `editor-extensions.ts`) would otherwise take Backspace after `- ` / `> `
  // first and delete the whole marker.
  const prefixBackspaceKeys = Prec.highest(
    keymap.of([
      { key: 'Backspace', run: prefixBackspace },
      { key: 'Ctrl-Backspace', mac: 'Alt-Backspace', run: prefixBackspace },
    ]),
  );

  return [
    field,
    manifestGhost,
    prefixBackspaceKeys,
    deleteFilter,
    clickToActivate,
    popover.extension,
    autoOpen,
    imgPopover.extension,
    peek.extension,
    peekOnClick,
    returnOnClick,
  ];
};
