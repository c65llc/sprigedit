// Shared type contracts for the floating toolbar (#468 / #755 split). These are
// the structural twins of the editor core's wasm-facade types, redefined here
// (and renamed where they'd shadow a global — `ToolbarRange` vs the DOM `Range`)
// so the editor stays free of a wasm dependency: `@sprigedit/editor`'s adapter
// owns the character↔UTF-16 conversion, so every offset crossing this boundary
// is already a CodeMirror (UTF-16) position.

import type { Command } from '@codemirror/view';

/**
 * A half-open `[start, end)` range in **CodeMirror (UTF-16)** positions.
 * Structurally identical to the wasm facade's `Range`, redefined (and renamed —
 * `Range` would shadow the DOM global) so this package stays free of a wasm
 * dependency; `@sprigedit/editor`'s adapter converts to/from the core's character
 * offsets.
 */
export interface ToolbarRange {
  readonly start: number;
  readonly end: number;
}

/**
 * An inline formatting mark `toggle_inline` can apply or remove.
 *
 * `superscript` / `subscript` / `inlineMath` are NOTATION (design 014 · 3+4):
 * the core toggles them unconditionally, but a surface only offers them while
 * the document's grammar has them on — with inline math off, `$` is a dollar
 * sign and wrapping a price in a pair of them would be vandalism.
 */
export type InlineMark =
  'bold' | 'italic' | 'strike' | 'code' | 'highlight' | 'superscript' | 'subscript' | 'inlineMath';

/** A block-level command `toggle_block` can apply or remove. */
export type BlockToggle =
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'heading4'
  | 'heading5'
  | 'heading6'
  /** One level below the nearest heading above the caret — the core resolves it. */
  | 'headingNext'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'quote'
  | 'codeFence';

/**
 * An insertion template the core splices in — the commands with no inline /
 * block toggle (#1018). Structural twin of the core's `InsertTemplate`.
 */
export type InsertTemplate = 'link' | 'image' | 'table' | 'horizontalRule' | 'footnote';

/** The list classification of the selection's start line. */
export type ListKind = 'none' | 'bullet' | 'ordered' | 'task';

/**
 * Everything the toolbar renders its state from — the core's `SelectionContext`
 * (structural twin; see `ToolbarRange` on why it's redefined here).
 */
export interface SelectionContext {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly strike: boolean;
  /** The selection sits inside `==…==` (design 014 · 4). */
  readonly highlight: boolean;
  readonly inlineCode: boolean;
  readonly inLink: boolean;
  /** ATX heading level 1–6 of the start line; `0` when not a heading. */
  readonly headingLevel: number;
  readonly inBlockQuote: boolean;
  /** Start line is inside a fenced code block (its content is inert). */
  readonly inCodeFence: boolean;
  readonly listKind: ListKind;
}

/** The exact mutation + new selection a toggle command returns (structural twin). */
export interface EditResult {
  /** The full source after the edit. */
  readonly newSource: string;
  /** Where the selection should sit after the edit, in CM (UTF-16) positions. */
  readonly selection: ToolbarRange;
}

/**
 * The core hooks the toolbar dispatches through — `selection_context` /
 * `toggle_inline` / `toggle_block`, adapted to **CodeMirror (UTF-16)** positions
 * on both sides. `@sprigedit/editor`'s `createToolbarCore()` is the production
 * implementation; tests inject fakes.
 */
export interface FloatingToolbarOptions {
  /** Toolbar state for a selection range. */
  readonly selectionContext: (source: string, range: ToolbarRange) => SelectionContext;
  /** Mutation + new selection for an inline-mark toggle. */
  readonly toggleInline: (source: string, range: ToolbarRange, mark: InlineMark) => EditResult;
  /** Mutation + new selection for a block-level toggle. */
  readonly toggleBlock: (source: string, range: ToolbarRange, kind: BlockToggle) => EditResult;
  /**
   * Splice an insertion template (link / image / table / thematic break, #1018)
   * into the selection — the four commands with no core toggle. The pure string
   * splice lives in the Rust core (single source of truth, shared with native);
   * a `link`/`image` that can't apply (empty link selection, multi-line) returns
   * the source unchanged (`newSource === source`), the no-op sentinel the
   * commands test before dispatching.
   */
  readonly insertTemplate: (source: string, range: ToolbarRange, template: InsertTemplate) => EditResult;
  /**
   * Whether the wasm editor core is loaded and its synchronous hooks above call
   * the real core rather than degrading to neutral/no-op results (#1018/#735).
   * Omit (or return `true`) when readiness isn't tracked — the toolbar then
   * assumes every hook is live. The dispatch layer uses this together with
   * {@link whenReady} so an Insert template fired before the deferred warm-up
   * resolves warms the core on demand and then lands, instead of being dropped.
   */
  readonly isReady?: () => boolean;
  /**
   * Resolve once the editor core is ready (immediately if it already is), kicking
   * off the load if it hasn't started — the SAME singleton init the post-paint
   * idle warm-up uses, so an on-demand warm and the idle warm share one fetch and
   * never double-initialize (#1018/#735). Used by the dispatch layer to
   * warm-then-insert a cold-core Insert template.
   */
  readonly whenReady?: () => Promise<void>;
}

/**
 * The result of a whole-document format (#629) in **CodeMirror (UTF-16)**
 * terms. Structurally identical to `@sprigedit/editor`'s `FormatDocumentResult`,
 * redefined here so this package stays free of a wasm dependency — the same
 * convention as {@link ToolbarRange}.
 */
export interface FormatDocumentResult {
  /** The full canonically formatted source. */
  readonly newSource: string;
  /** Map a caret from a CM position in the ORIGINAL source into `newSource`. */
  readonly caretMap: (pos: number) => number;
}

/**
 * The injected whole-document formatter (#629) — `@sprigedit/editor`'s
 * `formatDocument` is the production implementation; tests inject fakes. The
 * same decoupling as {@link FloatingToolbarOptions}, carried as its own object
 * (not a toolbar hook) because formatting is document-wide, not
 * selection-anchored.
 */
export interface FormatDocumentOptions {
  /** Canonical text + original→formatted caret map for a whole document. */
  readonly formatDocument: (source: string) => FormatDocumentResult;
}

/**
 * The named formatting commands the toolbar's buttons/shortcuts dispatch —
 * exported so other surfaces (the Insert menu, #628; the editor handle) reuse
 * the exact same core calls instead of growing parallel editing logic.
 */
export interface FormatCommandSet {
  /** Toggle an inline mark over the selection (caret-only inserts an empty pair). */
  readonly inline: (mark: InlineMark) => Command;
  /** Toggle a block-level structure on the selection's start line. */
  readonly block: (kind: BlockToggle) => Command;
  /** Wrap the selection as `[text](url)` with the placeholder URL selected. */
  readonly link: Command;
  /** Insert `![alt](url)` (selection → alt text), placeholder selected. */
  readonly image: Command;
  /** Insert a GFM table skeleton on its own block, first header label selected. */
  readonly table: Command;
  /** Insert a `---` thematic break on its own block at the cursor. */
  readonly horizontalRule: Command;
  /**
   * Write a footnote: the `[^n]` reference at the caret AND the `[^n]: ` line
   * that answers it, in ONE transaction, caret landing in the note. Both halves
   * or neither — a reference with no definition is a broken footnote, and two
   * transactions would let ⌘Z leave an orphan behind.
   */
  readonly footnote: Command;
}

/** One toolbar button: identity, accessible name, glyph, state + command. */
export interface ButtonSpec {
  /** Stable id, exposed as `data-cmd` for styling and tests. */
  readonly id: string;
  /** Accessible name (aria-label; also the title prefix). */
  readonly label: string;
  /** Visible glyph text (skipped when `svg` is set). */
  readonly glyph: string;
  /** Extra class on the glyph span (bold/italic/strike/mono treatments). */
  readonly glyphClass?: string;
  /** Inline SVG markup for the glyph (trusted constants: the link/image glyphs). */
  readonly svg?: string;
  /** The bound key (CM keymap syntax), shown in the title hint. */
  readonly key: string;
  readonly isActive: (ctx: SelectionContext) => boolean;
  /** Inert in the current context (e.g. structure commands inside a fence). */
  readonly isDisabled?: (ctx: SelectionContext) => boolean;
  readonly command: Command;
}

/**
 * One row of a toolbar menu (design 016 · 3). The row is a *specimen*: `level`
 * is both what the command sets and what the row is set in, because a writer
 * reaching for this is picking a look, not a number.
 */
export interface MenuItemSpec {
  readonly id: string;
  /** The row's words, and its accessible name. */
  readonly label: string;
  /** The bound key (CM keymap syntax), shown on the row and bound for real. */
  readonly key: string;
  /** Heading level 1–6, or `0` for body text — drives the row's own type. */
  readonly level: number;
  /** The caret is already here (the row takes the accent checkmark). */
  readonly isChecked: (ctx: SelectionContext) => boolean;
  readonly command: Command;
}

/**
 * A toolbar cell that opens a menu rather than firing a command (design 016 · 3).
 *
 * Heading is the only command on this bar with more than two states, and three
 * `H1 H2 H3` cells were what you build when you refuse to admit that: three
 * cells spent on a six-valued question, wrong for half the values, and still
 * having to light one up to say where you are. One cell that READS its level
 * and opens onto all six is smaller, more honest, and finally puts 4–6
 * somewhere a reader can find them.
 */
export interface MenuSpec {
  readonly kind: 'menu';
  /** Stable id, exposed as `data-cmd`. */
  readonly id: string;
  /** Accessible name (aria-label; also the title prefix). */
  readonly label: string;
  /** The cell's visible text — `H`, or the level it is standing in. */
  readonly glyph: (ctx: SelectionContext) => string;
  /** Pressed treatment: the label doubles as the state readout. */
  readonly isActive: (ctx: SelectionContext) => boolean;
  readonly isDisabled?: (ctx: SelectionContext) => boolean;
  readonly items: readonly MenuItemSpec[];
}

/**
 * An entry in the toolbar's ordered layout: a button, a menu, or one of two
 * dividers.
 *
 * `'separator'` divides sections WITHIN a half of the bar (the marks from the
 * headings, the lists from link/image). `'group'` divides the two halves —
 * Format from Insert — and is the only rule on the bar that carries extra air,
 * because it is the only one standing for a difference in kind rather than a
 * difference in section (design 015 · 1b).
 */
export type ToolbarEntry = ButtonSpec | MenuSpec | 'separator' | 'group';

/** Narrow a layout entry to the menu case. */
export const isMenuSpec = (entry: ToolbarEntry): entry is MenuSpec =>
  typeof entry !== 'string' && 'kind' in entry && entry.kind === 'menu';
