// Command dispatch for the floating toolbar (#755 split): turning the injected
// core hooks into CodeMirror `Command`s and applying their edit results as
// minimal, undo-granular transactions. No DOM construction and no tooltip
// geometry — just state → transaction.

import { EditorView } from '@codemirror/view';
import type { Command } from '@codemirror/view';
import type { EditorState, TransactionSpec } from '@codemirror/state';
import { settleVisualMode } from './visual-shared';
import { requestLinkPopover } from './link-popover';
import type {
  BlockToggle,
  EditResult,
  FloatingToolbarOptions,
  FormatCommandSet,
  FormatDocumentOptions,
  InlineMark,
  InsertTemplate,
  SelectionContext,
} from './floating-toolbar-types';

/**
 * The minimal single-span change turning `from` into `to` (their common prefix
 * and suffix trimmed), or null when they are equal. Dispatching this instead of
 * a whole-document replace keeps undo granular and lets Visual mode map its
 * cached block ranges through the change instead of collapsing them.
 */
const minimalChange = (from: string, to: string): { from: number; to: number; insert: string } | null => {
  if (from === to) return null;
  let start = 0;
  const maxStart = Math.min(from.length, to.length);
  while (start < maxStart && from.charCodeAt(start) === to.charCodeAt(start)) start += 1;
  let endFrom = from.length;
  let endTo = to.length;
  while (endFrom > start && endTo > start && from.charCodeAt(endFrom - 1) === to.charCodeAt(endTo - 1)) {
    endFrom -= 1;
    endTo -= 1;
  }
  return { from: start, to: endFrom, insert: to.slice(start, endTo) };
};

/**
 * Format the whole document through the injected formatter and dispatch the
 * result: the minimal single-span change (undo stays granular, Visual mode maps
 * its cached block ranges through it), the caret remapped through the returned
 * map (so it doesn't visibly jump), and a settle effect so block structure
 * re-segments immediately (a no-op in source mode). When the document is
 * already canonical NO transaction is dispatched at all — ADR 0014
 * exact-preservation holds bit-for-bit until something actually changes.
 */
export const applyFormatDocument = (view: EditorView, opts: FormatDocumentOptions): boolean => {
  const source = view.state.doc.toString();
  const result = opts.formatDocument(source);
  const change = minimalChange(source, result.newSource);
  if (change === null) {
    // Already canonical — leave the buffer untouched, but still return focus:
    // the command arrives from the View menu / a window-level shortcut, and
    // the user's next keystroke must land in the editor either way.
    view.focus();
    return true;
  }
  const { anchor, head } = view.state.selection.main;
  view.dispatch({
    changes: change,
    selection: { anchor: result.caretMap(anchor), head: result.caretMap(head) },
    effects: settleVisualMode.of(),
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  view.focus();
  return true;
};

/** Build the {@link FormatCommandSet} over the injected core hooks. */
export const formatCommands = (opts: FloatingToolbarOptions): FormatCommandSet => {
  const contextAt = (state: EditorState): SelectionContext => {
    const { from, to } = state.selection.main;
    return opts.selectionContext(state.doc.toString(), { start: from, end: to });
  };

  /**
   * Apply a core edit result: the minimal change span, the returned selection
   * (already in post-edit CM positions), and a Visual-mode settle so block
   * structure re-segments immediately (a no-op effect in source mode).
   */
  const applyEdit = (view: EditorView, result: EditResult): boolean => {
    const change = minimalChange(view.state.doc.toString(), result.newSource);
    const spec: TransactionSpec = {
      selection: { anchor: result.selection.start, head: result.selection.end },
      effects: settleVisualMode.of(),
      scrollIntoView: true,
      userEvent: 'input.format',
    };
    if (change !== null) spec.changes = change;
    view.dispatch(spec);
    return true;
  };

  // Inline toggles take the selection as-is — the core handles a caret-only
  // range by inserting an empty delimiter pair with the caret inside (the
  // golden-vector contract), so the shortcuts work without a selection too.
  const inline =
    (mark: InlineMark): Command =>
    (view) => {
      const { from, to } = view.state.selection.main;
      return applyEdit(view, opts.toggleInline(view.state.doc.toString(), { start: from, end: to }, mark));
    };

  /** Block toggles act on the start line, so an empty selection (keymap path) is fine. */
  const block =
    (kind: BlockToggle): Command =>
    (view) => {
      const { from, to } = view.state.selection.main;
      return applyEdit(view, opts.toggleBlock(view.state.doc.toString(), { start: from, end: to }, kind));
    };

  /**
   * Splice an insertion template (#1018) at the view's CURRENT selection and
   * dispatch the result, returning whether anything changed. Reads the selection
   * fresh off `view` (not a captured range) so it's correct both when called
   * synchronously and when re-run after an on-demand warm. The core's no-op
   * sentinel (`newSource === source`, e.g. an empty-link / multi-line selection)
   * dispatches nothing — the caller swallows the key.
   */
  const spliceTemplate = (view: EditorView, template: InsertTemplate): boolean => {
    const source = view.state.doc.toString();
    const { from, to } = view.state.selection.main;
    const result = opts.insertTemplate(source, { start: from, end: to }, template);
    if (result.newSource === source) return false;
    applyEdit(view, result);
    return true;
  };

  /**
   * Run an Insert template, warming the core on demand if it's cold (#1018). The
   * cold-core hooks degrade to a no-op (`newSource === source`), so before #1018
   * an Insert fired in the tiny window before the post-paint warm-up resolved was
   * silently dropped. Now, when `opts.isReady?.()` is false, we kick the SAME
   * singleton warm the idle warm-up uses (`opts.whenReady`) and re-run the splice
   * once it resolves — so the action always lands, just slightly later, and we
   * return `true` so CM treats the key as handled (in flight, not dropped). When
   * the core is already warm (the common path) the splice runs synchronously and
   * behaves exactly as before. A host that reports `isReady` but omits
   * `whenReady` has no warm to await, so we fall back to a best-effort
   * synchronous splice (its result is returned, so a no-op falls through).
   */
  const insert =
    (template: InsertTemplate): Command =>
    (view) => {
      // Warm path: synchronous splice, unchanged behavior. `isReady` undefined
      // means a host that doesn't track readiness — treat the core as live. A
      // core no-op (multi-line / empty selection) still swallows the key (return
      // `true`), as before — there's nothing to insert, but the command handled it.
      if (opts.isReady?.() ?? true) {
        spliceTemplate(view, template);
        return true;
      }
      // Cold path: warm on demand, then re-run the splice against the live view.
      if (opts.whenReady) {
        void opts.whenReady().then(() => {
          if (view.dom.isConnected) spliceTemplate(view, template);
        });
        return true;
      }
      // A host that reports `isReady` but provides no `whenReady` has no warm to
      // await — best-effort synchronous splice instead of swallowing the key. A
      // core no-op returns `false`, so the keymap falls through rather than the
      // insert being silently dropped.
      return spliceTemplate(view, template);
    };

  // Link is one of the four commands with no core toggle: the `[text](url)`
  // splice lives in the shared Rust core's `insert_template` now (single source
  // of truth, byte-identical with native — #1018). Inside an existing link
  // (`inLink`) it instead opens the rich-mode URL-edit popover (#1032) — a
  // request effect the link-popover field resolves against its own projection.
  // (In source/Block mode no popover field consumes the effect, so the key is
  // swallowed harmlessly, as before.) The `inLink` routing and the
  // empty-selection swallow stay here — they're UX, not template arithmetic; the
  // core only sees the pure-wrap case. The core no-ops a multi-line selection
  // (newSource unchanged), so the dispatch is skipped and the key swallowed.
  const insertLink = insert('link');
  const link: Command = (view) => {
    const { from, to } = view.state.selection.main;
    if (contextAt(view.state).inLink) {
      view.dispatch({ effects: requestLinkPopover.of() });
      return true;
    }
    if (from === to) return false;
    return insertLink(view);
  };

  // Image insertion (#573) is also a core template (#1018): a non-empty
  // selection becomes the alt text with the placeholder URL selected; an empty
  // selection (the keymap path — the toolbar needs a selection to show) inserts
  // the full `![alt](url)` template with the alt placeholder selected. The core
  // no-ops a multi-line selection, so the dispatch is skipped (key swallowed).
  const image: Command = insert('image');

  // A GFM table skeleton (#628's Insert menu) is a core template (#1018): the
  // core owns the block-padding + skeleton, lands the selection on the first
  // header label, and the same settle-in-the-insert-transaction discipline
  // (#689 item 14) renders the widget immediately, no flash of literal pipes.
  const table: Command = insert('table');

  // A thematic break must sit on its own block; the core's `insert_template`
  // owns the block-padding rule now (#1018), shared with the table skeleton and
  // with native — no re-implementation here.
  const horizontalRule: Command = insert('horizontalRule');

  // A footnote is the one template that writes in TWO places — the reference at
  // the caret and the note at the foot of the document. It still rides the same
  // single-splice path, which is the point: the core returns one new source, so
  // this dispatches one transaction and ⌘Z takes the whole footnote back rather
  // than leaving a reference pointing at nothing.
  const footnote: Command = insert('footnote');

  return { inline, block, link, image, table, horizontalRule, footnote };
};
