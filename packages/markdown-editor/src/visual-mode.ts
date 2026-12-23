// Spike (#411 / ADR 0014): a "Visual mode" (WYSIWYG / Live-Preview) rendering
// layer for <MarkdownEditor>, prototyping **approach B** — ONE CodeMirror 6 view
// over the whole document with `Decoration.replace` block widgets hiding every
// *inactive* block behind rendered output, while the block containing the cursor
// stays raw markdown source (Obsidian Live-Preview style). The alternative
// (approach A: one CM6 instance per block) is evaluated in the spike write-up.
//
// The point being proven is the ADR 0014 contract: a realistic editing session
// drives this off the per-keystroke hot path —
//   - plain typing → decorations are *mapped* through the change (no re-segment,
//     no re-render); the active block is raw source, so its edits never touch the
//     core or the renderer;
//   - moving the cursor to another block → the just-left block renders once
//     (memoized), the entered block reveals its source — no re-segment;
//   - an explicit *settle* (idle debounce) → re-segment the whole document.
//
// The core (`@sprigedit/editor-wasm` `segment`) and the markdown renderer are
// INJECTED, so the editor stays decoupled from both — the app wires them.
//
// The widget/click/offset plumbing shared with Rich mode (#626) lives in
// visual-shared.ts; this module keeps only the block-hybrid policy.

import { EditorView, Decoration } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import { StateField, RangeSetBuilder } from '@codemirror/state';
import type { EditorState, Extension, Transaction } from '@codemirror/state';
import { parseGfmTable, type GfmTable } from './gfm-table';
import { TableWidget, inlineCellHtml, type TableWidgetHost } from './table-widget';
import { parseTaskList, type TaskListItem } from './task-list';
import { TaskListWidget, type TaskListWidgetHost } from './task-list-widget';
import {
  BlockWidget,
  BoundedCache,
  activeIndex,
  createBlockFenceHost,
  mapBlocks,
  needsWholeDocSegment,
  caretTextOffset,
  settleVisualMode,
  widgetClickAnchor,
  type VisualBlock,
} from './visual-shared';
// After rendered-content.css in the import graph, so its block rules win ties.
import './gutter-band.css';
import './editor.css';

export type { VisualBlock } from './visual-shared';

/**
 * Dependencies a host injects to drive Visual mode, keeping the editor free of
 * a hard dependency on the wasm core or a specific renderer.
 *
 * ⚠️ Offset units: `@sprigedit/editor-wasm` `segment()` returns **character**
 * offsets, while CodeMirror positions are **UTF-16 code-unit** offsets. For
 * BMP text they coincide; the host adapter must convert for astral characters
 * (see the spike write-up). `segment` here is expected to already return CM
 * positions.
 */
export interface VisualModeOptions {
  /** Segment the whole document source into block ranges (CM positions). */
  readonly segment: (source: string) => readonly VisualBlock[];
  /** Render one block's markdown source to **sanitized** HTML for its widget. */
  readonly renderBlock: (source: string) => string;
  /**
   * Map a **visual (rendered-text) character offset** within one block back to
   * its **source character offset**, via the core's source↔visual offset map.
   *
   * Optional. When present, a click inside a rendered block lands the caret on
   * the *exact* source character even across collapsed markdown delimiters that
   * the rendered text dropped (a `# ` heading prefix, `**bold**` / `_italic_`
   * markers, link syntax) — fixing the few-characters-early drift of the
   * rendered-text approximation (#451, follow-up to #435). When absent, the
   * handler falls back to that approximation (the click offset added straight to
   * the block start). Both offsets are **character** offsets (the core's
   * contract); this module converts to/from CM UTF-16 positions at the DOM edge.
   */
  readonly mapToSource?: (blockSource: string, visualCharOffset: number) => number;
  /** Canonical fenced-block operations injected by the Rust-core adapter. */
  readonly fence?: {
    readonly parse: (blockSource: string) => {
      readonly info: string;
      readonly language: string;
      readonly openingRange: { readonly start: number; readonly end: number };
      readonly closingRange?: { readonly start: number; readonly end: number };
    } | null;
    readonly setLanguage: (blockSource: string, language: string) => string | null;
  };
}

interface VisualState {
  readonly blocks: readonly VisualBlock[];
  readonly deco: DecorationSet;
}

/**
 * A CodeMirror extension that renders inactive blocks as widgets. Inject the
 * core `segment` and a sanitized `renderBlock`. Pair the host's autosave
 * debounce with `settleVisualMode` to re-segment on idle.
 */
export const visualMode = (opts: VisualModeOptions): Extension => {
  // Per-editor memo of source → rendered HTML, so rebuilding the decoration set
  // (on cursor moves) never re-renders an unchanged block. Bounded as an LRU
  // (#739): every transient intermediate block text would otherwise become a
  // permanent entry, growing memory unbounded over a long editing session. The
  // cap comfortably exceeds any single document's live block count, so
  // steady-state editing never evicts a block that's still on screen. The same
  // `BoundedCache` Rich mode uses (#1128) — one render-memo implementation.
  const HTML_CACHE_MAX = 256;
  const htmlCache = new BoundedCache<string>(HTML_CACHE_MAX);
  const renderCached = (source: string): string => {
    const hit = htmlCache.get(source);
    if (hit !== undefined) return hit;
    const html = opts.renderBlock(source);
    htmlCache.set(source, html);
    return html;
  };

  // Memoized table classification (#1028): `parseGfmTable` crosses JS→wasm, and
  // `buildDeco` asked it of every inactive block on every rebuild — N crossings
  // per cursor move just to answer "is this block a table?". Cache by block
  // source (a `GfmTable` and a `null` "not a table" answer are both cached), so
  // only a changed block misses and a table add/remove re-keys correctly.
  // Bounded like the HTML cache: every transient block text would otherwise leak.
  const TABLE_CACHE_MAX = 512;
  const tableCache = new BoundedCache<GfmTable | null>(TABLE_CACHE_MAX);
  const tableCached = (source: string): GfmTable | null => {
    if (tableCache.has(source)) return tableCache.get(source) ?? null;
    const table = parseGfmTable(source);
    tableCache.set(source, table);
    return table;
  };

  // Memoized task-list classification (#1126): like the table cache, `buildDeco`
  // asked `parseTaskList` of every non-table inactive block on every rebuild —
  // a fresh parse per block on each cursor move. Cache by block source (a
  // `TaskListItem[]` and a `null` "not a task list" answer are both cached), so
  // only a changed block misses and a task add/remove re-keys correctly. A
  // cached `null` round-trips as `null` from `get` (only a miss is `undefined`),
  // so one lookup distinguishes them. `parseTaskList` is pure TS (no wasm
  // crossing), but runs on the same hot path, so it earns the same discipline.
  const TASK_CACHE_MAX = 512;
  const taskCache = new BoundedCache<TaskListItem[] | null>(TASK_CACHE_MAX);
  const taskCached = (source: string): TaskListItem[] | null => {
    const hit = taskCache.get(source);
    if (hit !== undefined) return hit;
    const tasks = parseTaskList(source);
    taskCache.set(source, tasks);
    return tasks;
  };

  // Replace the block under an interactive widget's `dom` with `source`. The
  // shared splice path both the table (#564) and task-list (#689) widgets use:
  // no selection change, so the docChanged path maps decorations in place and
  // the widget's DOM (and any focused cell) survives the commit.
  const replaceBlockSource = (view: EditorView, dom: HTMLElement, source: string): void => {
    if (!view.contentDOM.contains(dom)) return; // widget already detached
    const start = view.posAtDOM(dom);
    const blocks = view.state.field(field).blocks;
    const block = blocks.find((b) => b.start === start) ?? blocks.find((b) => start >= b.start && start < b.end);
    if (block === undefined) return;
    if (view.state.doc.sliceString(block.start, block.end) === source) return;
    view.dispatch({ changes: { from: block.start, to: block.end, insert: source } });
  };

  // GFM table blocks get the interactive TableWidget (#564) instead of inert
  // rendered HTML: cells edit in place and structural affordances splice
  // canonical source back over the block's range. The host bridges the widget
  // to this extension's injected renderer and to the cached block ranges.
  const tableHost: TableWidgetHost = {
    // A cell holds inline markdown only; unwrap the block renderer's single-
    // paragraph output (sanitized by the host) for the cell's display state.
    renderCell: (text) => (text === '' ? '' : inlineCellHtml(renderCached(text), text)),
    replaceSource: replaceBlockSource,
  };

  // GFM task-list blocks get the interactive TaskListWidget (#689): clicking a
  // checkbox flips that line's `[ ]`↔`[x]` in the source via the same splice
  // path. The label renders inert (inline-unwrapped, like a table cell).
  const taskHost: TaskListWidgetHost = {
    renderLabel: (text) => (text === '' ? '' : inlineCellHtml(renderCached(text), text)),
    replaceSource: replaceBlockSource,
  };

  // A rendered code block owns its language and its own removal (design 015·2).
  const fenceHost = createBlockFenceHost((view) => view.state.field(field).blocks, opts.fence?.setLanguage);

  const buildDeco = (state: EditorState, blocks: readonly VisualBlock[]): DecorationSet => {
    const active = activeIndex(blocks, state.selection.main.head);
    const builder = new RangeSetBuilder<Decoration>();
    blocks.forEach((block, i) => {
      // The active block stays raw source — for tables too, this is the
      // keyboard escape hatch (caret motion into the block reveals the pipes).
      if (i === active || block.end <= block.start) return;
      const source = state.doc.sliceString(block.start, block.end);
      const table = tableCached(source);
      const tasks = table === null ? taskCached(source) : null;
      const widget =
        table !== null
          ? new TableWidget(source, tableHost)
          : tasks !== null
            ? new TaskListWidget(source, taskHost)
            : new BlockWidget(renderCached(source), source, fenceHost);
      builder.add(block.start, block.end, Decoration.replace({ widget, block: true }));
    });
    return builder.finish();
  };

  const field = StateField.define<VisualState>({
    create(state) {
      const blocks = opts.segment(state.doc.toString());
      return { blocks, deco: buildDeco(state, blocks) };
    },
    update(value, tr: Transaction): VisualState {
      const settling = tr.effects.some((e) => e.is(settleVisualMode));

      // Settle (idle): the only path that re-segments the whole document.
      if (settling) {
        const blocks = opts.segment(tr.state.doc.toString());
        return { blocks, deco: buildDeco(tr.state, blocks) };
      }

      // Plain edit: map ranges + decorations through the change. No re-segment,
      // no re-render — the active (raw-source) block absorbs the keystroke.
      if (tr.docChanged) {
        // Whole-document replacement (select-all → retype, paste-over, a file
        // OPENED into the buffer): cached ranges are meaningless afterwards,
        // and nothing renders again until the idle settle (#1981). Re-segment
        // immediately — same recovery Rich mode does, through the same shared
        // rule, which carries the one exclusion (typing into an empty doc) and
        // the reasoning for it.
        const wholeReplace = needsWholeDocSegment(tr);
        const mapped = wholeReplace ? [] : mapBlocks(value.blocks, tr.changes);
        if (mapped.length === 0) {
          // Rebuild the decorations from scratch rather than mapping the old
          // set: a whole-doc DELETE collapses the old block widgets to
          // zero-width ranges that still render — ghost content over an empty
          // doc that swallows every subsequent keystroke (#1981). Re-segment
          // only when this change invalidated real prior state (a paste-over
          // or a collapse of existing blocks) — never for block-less typing.
          const reSegment = (wholeReplace || value.blocks.length > 0) && tr.state.doc.length > 0;
          const blocks = reSegment ? opts.segment(tr.state.doc.toString()) : [];
          return { blocks, deco: buildDeco(tr.state, blocks) };
        }
        return { blocks: mapped, deco: value.deco.map(tr.changes) };
      }

      // Cursor/selection move: re-derive the active block from the cached
      // segmentation and rebuild (memoized render). Still no re-segment.
      if (tr.selection) {
        return { blocks: value.blocks, deco: buildDeco(tr.state, value.blocks) };
      }

      return value;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
  });

  // Clicking a rendered (inactive) block places the caret inside it, which the
  // StateField's selection path then turns back into editable source. Keyboard
  // motion already activates a block (the caret enters its range → re-derive),
  // but a replaced block widget swallows the default click-to-caret, so map the
  // click to a document position ourselves (see `widgetClickAnchor`).
  const clickToActivate = EditorView.domEventHandlers({
    mousedown(event, view) {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target === null) return false;
      // Table widgets own their clicks (cell editing) — never move the caret
      // for them; activating the block would tear the table down to raw pipes.
      if (target.closest('.ed-tablewrap') !== null) return false;
      // The code-block copy affordance must not activate the block — doing so
      // would tear the widget (and the button) down before its click landed.
      // preventDefault keeps focus where it is; the button's click still fires.
      if (target.closest('.au-md-copy') !== null) {
        event.preventDefault();
        return true;
      }
      // A click on a task-list label (the checkbox itself swallows its own
      // mousedown to toggle) activates the block so its text can be edited as
      // raw source — the same escape hatch keyboard motion already provides.
      const taskList = target.closest('.cm-tasklist');
      if (taskList !== null) {
        const start = view.posAtDOM(taskList);
        const offset = caretTextOffset(taskList, event.clientX, event.clientY);
        const blocks = view.state.field(field).blocks;
        view.dispatch({
          selection: { anchor: widgetClickAnchor(view, taskList, blocks, start, offset, opts.mapToSource) },
        });
        view.focus();
        return true;
      }
      const widget = target.closest('.cm-visual-block');
      if (widget === null) return false;
      const start = view.posAtDOM(widget);
      const offset = caretTextOffset(widget, event.clientX, event.clientY);
      const blocks = view.state.field(field).blocks;
      view.dispatch({
        selection: { anchor: widgetClickAnchor(view, widget, blocks, start, offset, opts.mapToSource) },
      });
      view.focus();
      return true;
    },
  });

  return [field, clickToActivate];
};
