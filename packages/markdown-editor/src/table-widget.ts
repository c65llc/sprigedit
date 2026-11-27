// The Visual-mode table widget (#564, controls redesigned for #630): a
// `Decoration.replace` block widget that shows a GFM pipe table as a real,
// **editable** table. Where a plain block widget is inert rendered HTML
// (click → reveal source), a table widget owns its interaction: clicking a
// cell makes that one cell an editable island (raw inline-markdown text), and
// commits (blur / Enter / Tab) serialize the grid model back to canonical GFM
// source (see gfm-table.ts) and splice it over the block's range.
//
// Structural affordances (#630 design brief) ride the same model → serialize →
// splice path, and offer ONLY operations that round-trip to GFM markdown:
//   - per-column alignment (the divider row's colons),
//   - insert/delete row & column,
//   - drag-reorder row (move a body line) & column (swap an index across rows).
// Resize, cell-merge and row/col spans are deliberately absent — they are not
// representable in GFM. The chrome (`.ed-colbars`/`.ed-rowbars` drag handles
// that also open an `.ed-tablemenu`, gap `.ed-insert` dots, `.ed-addcol`/
// `.ed-addrow` edge strips, the `.ed-dropline` drop indicator) reveals on
// hover/focus — see editor.css.
//
// The widget never moves the CodeMirror selection, so the block stays
// *inactive* in visual-mode terms while cells are edited — the document update
// flows through the docChanged path (decorations map, no rebuild), keeping the
// widget's DOM (and the focused cell) alive across commits. Keyboard caret
// motion into the block still reveals raw pipe source, the existing
// escape hatch shared with every other block kind.

import { WidgetType } from '@codemirror/view';
import { attachScrollblock } from './scrollblock';
import type { EditorView } from '@codemirror/view';
import {
  parseGfmTable,
  serializeGfmTable,
  setCell,
  insertRow,
  deleteRow,
  insertColumn,
  deleteColumn,
  setColumnAlign,
  moveRow,
  moveColumn,
  type GfmTable,
  type TableAlign,
} from './gfm-table';

/** What the widget needs from the visual-mode extension that hosts it. */
export interface TableWidgetHost {
  /** Render one cell's inline markdown to **sanitized** HTML for display. */
  readonly renderCell: (text: string) => string;
  /** Replace the block under `dom` with `source` in the document. */
  readonly replaceSource: (view: EditorView, dom: HTMLElement, source: string) => void;
}

const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Extract the inline HTML for a table cell from the host's **block** renderer
 * output: a single `<p>…</p>` wrapper is unwrapped; anything else (block-level
 * markup, multiple paragraphs) falls back to the escaped raw text, since a
 * table cell can only hold inline content. The input HTML is already sanitized
 * by the host's `renderBlock`, and the fallback escapes — so the result is
 * always safe to assign to `innerHTML`.
 */
export const inlineCellHtml = (blockHtml: string, rawText: string): string => {
  const trimmed = blockHtml.trim();
  if (trimmed === '') return '';
  const match = /^<p>([\s\S]*)<\/p>$/.exec(trimmed);
  if (match !== null && !(match[1] as string).includes('</p>')) return match[1] as string;
  return escapeHtml(rawText);
};

/**
 * Per-container teardown: disconnect the ResizeObserver and drop the
 * document-level outside-click listener so neither outlives the widget DOM.
 * Keyed by the container element the widget returns; `TableWidget.destroy`
 * (CodeMirror's widget lifecycle hook) calls it when the deco is dropped.
 */
const widgetTeardowns = new WeakMap<HTMLElement, () => void>();

type CellElement = HTMLTableCellElement;

interface EditingCell {
  readonly row: number;
  readonly col: number;
  readonly el: CellElement;
  readonly original: string;
}

/** A bar's pending pointer interaction: a click opens the menu, a 4px+ move drags. */
interface DragState {
  readonly kind: 'col' | 'row';
  /** Column index, or body-row grid index (≥ 1). */
  readonly index: number;
  readonly startX: number;
  readonly startY: number;
  /** Becomes true past the threshold; suppresses the click that follows pointerup. */
  dragging: boolean;
  /** Current candidate insertion boundary while dragging. */
  boundary: number;
}

const DRAG_THRESHOLD_PX = 4;

/** Alignment segment glyph: three 12×12 bars justified per alignment. */
const alignGlyph = (align: TableAlign): string => {
  const x = (w: number): number => (align === 'right' ? 12 - w : align === 'center' ? (12 - w) / 2 : 0);
  const bar = (y: number, w: number): string =>
    `<rect x="${x(w)}" y="${y}" width="${w}" height="1.6" rx="0.8" fill="currentColor"/>`;
  return `<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">${bar(2, 12)}${bar(5.2, 7)}${bar(8.4, 10)}</svg>`;
};

/**
 * Build the live table DOM for one block. All interaction state (the current
 * grid model, the cell being edited, the open menu, an in-flight drag) lives
 * in this closure, attached to the returned element — the widget *instance*
 * stays immutable, as CodeMirror's `eq`/DOM-reuse contract expects.
 */
export const buildTableWidgetDom = (view: EditorView, initial: GfmTable, host: TableWidgetHost): HTMLElement => {
  let model = initial;
  let editing: EditingCell | null = null;
  let menu: HTMLElement | null = null;
  let drag: DragState | null = null;
  let dropline: HTMLElement | null = null;
  let suppressClick = false;

  const container = document.createElement('div');
  container.className = 'ed-tablewrap';

  const grid = document.createElement('table');
  grid.className = 'ed-table';
  // Scrollblock (013 · 2b): the table was already contained by 012, but it
  // signalled its overflow differently from a fence — one faded, one just
  // stopped. Only the GRID scrolls: 012's drag bars are positioned OUTSIDE the
  // wrapper (`.ed-colbars` sits at top:-14px), so making the wrapper itself a
  // scroll container would clip them away. The wrapper stays the fade host, the
  // inner element is the scroller.
  const gridScroll = document.createElement('div');
  gridScroll.className = 'ed-tablescroll';
  gridScroll.appendChild(grid);
  container.appendChild(gridScroll);
  attachScrollblock(container, gridScroll);

  const colbars = document.createElement('div');
  colbars.className = 'ed-colbars';
  colbars.setAttribute('role', 'toolbar');
  colbars.setAttribute('aria-label', 'Table columns');
  container.appendChild(colbars);

  const rowbars = document.createElement('div');
  rowbars.className = 'ed-rowbars';
  rowbars.setAttribute('role', 'toolbar');
  rowbars.setAttribute('aria-label', 'Table rows');
  container.appendChild(rowbars);

  const addcol = document.createElement('button');
  addcol.type = 'button';
  addcol.className = 'ed-addcol';
  addcol.dataset.tableAction = 'append-column';
  addcol.textContent = '+';
  addcol.setAttribute('aria-label', 'Add column');
  addcol.title = 'Add column';
  container.appendChild(addcol);

  const addrow = document.createElement('button');
  addrow.type = 'button';
  addrow.className = 'ed-addrow';
  addrow.dataset.tableAction = 'append-row';
  addrow.textContent = '+';
  addrow.setAttribute('aria-label', 'Add row');
  addrow.title = 'Add row';
  container.appendChild(addrow);

  const cellText = (row: number, col: number): string => model.cells[row]?.[col] ?? '';

  /** Show a cell's display state: rendered inline HTML (nbsp keeps empties clickable). */
  const displayCell = (el: CellElement, text: string): void => {
    const html = host.renderCell(text);
    if (html === '') {
      el.textContent = ' ';
    } else {
      // audited-sink: `html` is host.renderCell(...) — host-sanitized inline HTML (#763).
      el.innerHTML = html;
    }
  };

  const makeCell = (tag: 'th' | 'td', row: number, col: number): CellElement => {
    const el = document.createElement(tag);
    el.dataset.row = String(row);
    el.dataset.col = String(col);
    const align = model.align[col] ?? 'none';
    if (align !== 'none') el.dataset.align = align;
    displayCell(el, cellText(row, col));
    return el;
  };

  const headerCells = (): HTMLTableCellElement[] => Array.from(grid.querySelectorAll<HTMLTableCellElement>('thead th'));
  const bodyRows = (): HTMLTableRowElement[] => Array.from(grid.querySelectorAll<HTMLTableRowElement>('tbody tr'));

  /**
   * Size the bars to their columns/rows and place the gap inserts — geometry
   * only, from live layout. A no-op where layout metrics are absent (jsdom).
   */
  const measure = (): void => {
    const ths = headerCells();
    const colEls = Array.from(colbars.querySelectorAll<HTMLElement>('.ed-colbar'));
    ths.forEach((th, i) => {
      const bar = colEls[i];
      if (bar !== undefined && th.offsetWidth > 0) bar.style.width = `${Math.max(8, th.offsetWidth - 2)}px`;
    });
    const trs = bodyRows();
    const rowEls = Array.from(rowbars.querySelectorAll<HTMLElement>('.ed-rowbar'));
    const rowGroups = Array.from(rowbars.querySelectorAll<HTMLElement>('.ed-rowbargroup'));
    const headHeight = grid.querySelector('thead')?.getBoundingClientRect().height ?? 0;
    // The header offset positions the whole first group (bar + delete control).
    if (rowGroups.length > 0 && rowGroups[0] !== undefined) rowGroups[0].style.marginTop = `${headHeight + 1}px`;
    trs.forEach((tr, i) => {
      const bar = rowEls[i];
      if (bar !== undefined && tr.offsetHeight > 0) bar.style.height = `${Math.max(8, tr.offsetHeight - 2)}px`;
    });
    // Gap "+" dots sit on the inner boundaries (between columns / between rows).
    const wrapRect = container.getBoundingClientRect();
    container.querySelectorAll<HTMLElement>('.ed-insert[data-table-action="insert-column-at"]').forEach((dot) => {
      const index = Number(dot.dataset.index);
      const th = ths[index];
      if (th === undefined) return;
      const x = th.getBoundingClientRect().left - wrapRect.left;
      dot.style.left = `${x - 9}px`;
      dot.style.top = '-21px';
    });
    container.querySelectorAll<HTMLElement>('.ed-insert[data-table-action="insert-row-at"]').forEach((dot) => {
      const index = Number(dot.dataset.index); // grid index of the row below the gap
      const tr = bodyRows()[index - 1];
      if (tr === undefined) return;
      const y = tr.getBoundingClientRect().top - wrapRect.top;
      dot.style.left = '-21px';
      dot.style.top = `${y - 9}px`;
    });
  };

  const scheduleMeasure = (): void => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(measure);
    } else {
      measure();
    }
  };

  /** Rebuild the bars + gap inserts to match the current grid shape. */
  const renderChrome = (): void => {
    const cols = model.align.length;
    const rows = model.cells.length;
    colbars.textContent = '';
    for (let c = 0; c < cols; c += 1) {
      const bar = document.createElement('button');
      bar.type = 'button';
      bar.className = 'ed-colbar';
      bar.dataset.col = String(c);
      bar.setAttribute('aria-label', `Column ${c + 1} options`);
      bar.setAttribute('aria-haspopup', 'menu');
      bar.title = `Column ${c + 1} — drag to reorder, click for options`;
      colbars.appendChild(bar);
    }
    rowbars.textContent = '';
    // One body row cannot be deleted (a table needs at least a header + one
    // row); the visible delete buttons are disabled in that case.
    const lastBodyRow = rows - 1;
    for (let r = 1; r < rows; r += 1) {
      // A per-row group holds the drag/menu bar plus a VISIBLE delete control
      // (#689 item 15) — row deletion no longer hides solely inside the menu.
      const group = document.createElement('div');
      group.className = 'ed-rowbargroup';

      const bar = document.createElement('button');
      bar.type = 'button';
      bar.className = 'ed-rowbar';
      bar.dataset.row = String(r);
      bar.setAttribute('aria-label', `Row ${r} options`);
      bar.setAttribute('aria-haspopup', 'menu');
      bar.title = `Row ${r} — drag to reorder, click for options`;
      group.appendChild(bar);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ed-rowdelete';
      del.dataset.tableAction = 'delete-row';
      del.dataset.index = String(r);
      del.disabled = lastBodyRow <= 1;
      del.setAttribute('aria-label', `Delete row ${r}`);
      del.title = 'Delete row';
      // audited-sink: trusted constant SVG literal, no user input (#763).
      del.innerHTML =
        '<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6h8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
      group.appendChild(del);

      rowbars.appendChild(group);
    }
    container.querySelectorAll('.ed-insert').forEach((el) => el.remove());
    for (let c = 1; c < cols; c += 1) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'ed-insert';
      dot.dataset.tableAction = 'insert-column-at';
      dot.dataset.index = String(c);
      dot.textContent = '+';
      dot.setAttribute('aria-label', `Insert column before column ${c + 1}`);
      container.appendChild(dot);
    }
    for (let r = 1; r < rows; r += 1) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'ed-insert';
      dot.dataset.tableAction = 'insert-row-at';
      dot.dataset.index = String(r);
      dot.textContent = '+';
      dot.setAttribute('aria-label', r === 1 ? 'Insert row above row 1' : `Insert row above row ${r}`);
      container.appendChild(dot);
    }
  };

  const renderGrid = (): void => {
    cancelEdit(); // any in-flight edit's DOM is about to be wiped
    closeMenu();
    grid.textContent = '';
    const colgroup = document.createElement('colgroup');
    model.align.forEach(() => colgroup.appendChild(document.createElement('col')));
    grid.appendChild(colgroup);
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    model.cells[0]?.forEach((_, c) => headRow.appendChild(makeCell('th', 0, c)));
    thead.appendChild(headRow);
    grid.appendChild(thead);
    const tbody = document.createElement('tbody');
    model.cells.slice(1).forEach((_, i) => {
      const tr = document.createElement('tr');
      model.align.forEach((_, c) => tr.appendChild(makeCell('td', i + 1, c)));
      tbody.appendChild(tr);
    });
    grid.appendChild(tbody);
    renderChrome();
    scheduleMeasure();
  };

  const cellAt = (row: number, col: number): CellElement | null =>
    grid.querySelector<CellElement>(`[data-row="${row}"][data-col="${col}"]`);

  const pushSource = (): void => host.replaceSource(view, container, serializeGfmTable(model));

  /** Put one cell into raw-text editing mode. Commits any other open cell. */
  const startEdit = (el: CellElement, caretAtEnd: boolean): void => {
    if (editing !== null && editing.el === el) return;
    commitEdit();
    const row = Number(el.dataset.row);
    const col = Number(el.dataset.col);
    const original = cellText(row, col);
    editing = { row, col, el, original };
    el.textContent = original;
    el.contentEditable = 'true';
    el.classList.add('is-editing');
    el.focus();
    if (caretAtEnd) {
      const selection = el.ownerDocument.defaultView?.getSelection();
      if (selection != null) {
        const range = el.ownerDocument.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
  };

  /** Commit the open cell: update the model, splice the canonical source. */
  const commitEdit = (): void => {
    if (editing === null) return;
    const { row, col, el, original } = editing;
    editing = null;
    const text = (el.textContent ?? '').replace(/[\n\r\t]+/g, ' ').trim();
    el.contentEditable = 'false';
    el.classList.remove('is-editing');
    if (text !== original) {
      const next = setCell(model, row, col, text);
      if (next !== null) {
        model = next;
        pushSource();
        scheduleMeasure();
      }
    }
    displayCell(el, cellText(row, col));
  };

  /** Abandon the open cell's edit, restoring its previous display. */
  const cancelEdit = (): void => {
    if (editing === null) return;
    const { row, col, el } = editing;
    editing = null;
    el.contentEditable = 'false';
    el.classList.remove('is-editing');
    displayCell(el, cellText(row, col));
  };

  /** Commit, then begin editing the cell at (row, col) if it exists. */
  const moveEdit = (row: number, col: number): void => {
    commitEdit();
    const el = cellAt(row, col);
    if (el !== null) startEdit(el, true);
  };

  /** Apply a structural model op, re-render, splice, and edit `focus` if given. */
  const applyStructural = (op: (t: GfmTable) => GfmTable | null, focus: { row: number; col: number } | null): void => {
    commitEdit();
    const next = op(model);
    if (next === null || next === model) return;
    model = next;
    renderGrid();
    pushSource();
    if (focus !== null) {
      const el = cellAt(focus.row, focus.col);
      if (el !== null) startEdit(el, true);
    }
  };

  /* ── Menu ──────────────────────────────────────────────────────────────── */

  const onOutsideMousedown = (event: MouseEvent): void => {
    const target = event.target;
    if (menu !== null && target instanceof Node && !menu.contains(target)) closeMenu();
  };

  const closeMenu = (): void => {
    if (menu === null) return;
    menu.remove();
    menu = null;
    container.ownerDocument.removeEventListener('mousedown', onOutsideMousedown, true);
    container.querySelectorAll('[data-active]').forEach((el) => el.removeAttribute('data-active'));
  };

  const menuItem = (action: string, index: number, label: string, opts?: { danger?: boolean; disabled?: boolean }) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = opts?.danger === true ? 'ed-tablemenu__item ed-tablemenu__item--danger' : 'ed-tablemenu__item';
    item.setAttribute('role', 'menuitem');
    item.dataset.tableAction = action;
    item.dataset.index = String(index);
    item.textContent = label;
    item.disabled = opts?.disabled === true;
    return item;
  };

  const menuSep = (): HTMLElement => {
    const sep = document.createElement('div');
    sep.className = 'ed-tablemenu__sep';
    return sep;
  };

  const openMenu = (kind: 'col' | 'row', index: number, anchor: HTMLElement): void => {
    closeMenu();
    commitEdit();
    anchor.setAttribute('data-active', '');
    menu = document.createElement('div');
    menu.className = 'ed-tablemenu';
    menu.setAttribute('role', 'menu');
    const cols = model.align.length;
    if (kind === 'col') {
      menu.setAttribute('aria-label', `Column ${index + 1} options`);
      const seg = document.createElement('div');
      seg.className = 'ed-tablemenu__seg';
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', 'Column alignment');
      for (const align of ['left', 'center', 'right'] as const) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('role', 'menuitemradio');
        btn.dataset.tableAction = `align-${align}`;
        btn.dataset.index = String(index);
        btn.setAttribute('aria-label', `Align ${align}`);
        btn.setAttribute('aria-checked', String(model.align[index] === align));
        // audited-sink: alignGlyph(...) is a constant SVG built from numeric literals (#763).
        btn.innerHTML = alignGlyph(align);
        seg.appendChild(btn);
      }
      menu.appendChild(seg);
      menu.appendChild(menuItem('insert-column-left', index, 'Insert column left'));
      menu.appendChild(menuItem('insert-column-right', index, 'Insert column right'));
      menu.appendChild(menuSep());
      menu.appendChild(menuItem('move-column-left', index, 'Move column left', { disabled: index === 0 }));
      menu.appendChild(menuItem('move-column-right', index, 'Move column right', { disabled: index === cols - 1 }));
      menu.appendChild(menuSep());
      menu.appendChild(menuItem('delete-column', index, 'Delete column', { danger: true, disabled: cols <= 1 }));
      menu.style.left = `${anchor.offsetLeft}px`;
      menu.style.top = '-4px';
    } else {
      menu.setAttribute('aria-label', `Row ${index} options`);
      const lastRow = model.cells.length - 1;
      menu.appendChild(menuItem('insert-row-above', index, 'Insert row above'));
      menu.appendChild(menuItem('insert-row-below', index, 'Insert row below'));
      menu.appendChild(menuSep());
      menu.appendChild(menuItem('move-row-up', index, 'Move row up', { disabled: index <= 1 }));
      menu.appendChild(menuItem('move-row-down', index, 'Move row down', { disabled: index >= lastRow }));
      menu.appendChild(menuSep());
      menu.appendChild(menuItem('delete-row', index, 'Delete row', { danger: true, disabled: lastRow < 1 }));
      menu.style.left = '2px';
      menu.style.top = `${anchor.offsetTop}px`;
    }
    container.appendChild(menu);
    container.ownerDocument.addEventListener('mousedown', onOutsideMousedown, true);
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  };

  /* ── Actions ───────────────────────────────────────────────────────────── */

  const runAction = (action: string, index: number): void => {
    const cols = model.align.length;
    const rows = model.cells.length;
    switch (action) {
      case 'align-left':
      case 'align-center':
      case 'align-right': {
        const align = action.slice('align-'.length) as TableAlign;
        // Re-picking the active alignment clears it back to `none` (`---`).
        const next = model.align[index] === align ? 'none' : align;
        applyStructural((t) => setColumnAlign(t, index, next), null);
        break;
      }
      case 'insert-column-left':
      case 'insert-column-at':
        applyStructural((t) => insertColumn(t, index), { row: 0, col: index });
        break;
      case 'insert-column-right':
        applyStructural((t) => insertColumn(t, index + 1), { row: 0, col: index + 1 });
        break;
      case 'append-column':
        applyStructural((t) => insertColumn(t, cols), { row: 0, col: cols });
        break;
      case 'delete-column':
        applyStructural((t) => deleteColumn(t, index), null);
        break;
      case 'move-column-left':
        applyStructural((t) => moveColumn(t, index, index - 1), null);
        break;
      case 'move-column-right':
        applyStructural((t) => moveColumn(t, index, index + 1), null);
        break;
      case 'insert-row-above':
      case 'insert-row-at':
        applyStructural((t) => insertRow(t, index), { row: index, col: 0 });
        break;
      case 'insert-row-below':
        applyStructural((t) => insertRow(t, index + 1), { row: index + 1, col: 0 });
        break;
      case 'append-row':
        applyStructural((t) => insertRow(t, rows), { row: rows, col: 0 });
        break;
      case 'delete-row':
        applyStructural((t) => deleteRow(t, index), null);
        break;
      case 'move-row-up':
        applyStructural((t) => moveRow(t, index, index - 1), null);
        break;
      case 'move-row-down':
        applyStructural((t) => moveRow(t, index, index + 1), null);
        break;
    }
  };

  /* ── Drag-reorder ──────────────────────────────────────────────────────── */

  /** Insertion boundary nearest the pointer: 0..N over column/row edges. */
  const boundaryAt = (kind: 'col' | 'row', clientX: number, clientY: number): number => {
    if (kind === 'col') {
      const rects = headerCells().map((th) => th.getBoundingClientRect());
      if (rects.length === 0) return 0;
      let best = 0;
      let bestDist = Infinity;
      for (let b = 0; b <= rects.length; b += 1) {
        const edge = b < rects.length ? (rects[b] as DOMRect).left : (rects[rects.length - 1] as DOMRect).right;
        const dist = Math.abs(clientX - edge);
        if (dist < bestDist) {
          bestDist = dist;
          best = b;
        }
      }
      return best;
    }
    const rects = bodyRows().map((tr) => tr.getBoundingClientRect());
    if (rects.length === 0) return 1;
    let best = 1;
    let bestDist = Infinity;
    for (let b = 0; b <= rects.length; b += 1) {
      const edge = b < rects.length ? (rects[b] as DOMRect).top : (rects[rects.length - 1] as DOMRect).bottom;
      const dist = Math.abs(clientY - edge);
      if (dist < bestDist) {
        bestDist = dist;
        best = b + 1; // boundaries are grid insertion indices (body starts at 1)
      }
    }
    return best;
  };

  const positionDropline = (kind: 'col' | 'row', boundary: number): void => {
    if (dropline === null) {
      dropline = document.createElement('div');
      dropline.className = 'ed-dropline';
      container.appendChild(dropline);
    }
    const wrapRect = container.getBoundingClientRect();
    if (kind === 'col') {
      const rects = headerCells().map((th) => th.getBoundingClientRect());
      const last = rects[rects.length - 1];
      const edge = boundary < rects.length ? (rects[boundary] as DOMRect).left : (last as DOMRect).right;
      dropline.style.left = `${edge - wrapRect.left - 1.5}px`;
      dropline.style.top = '0';
      dropline.style.bottom = '0';
      dropline.style.width = '3px';
      dropline.style.height = '';
    } else {
      const rects = bodyRows().map((tr) => tr.getBoundingClientRect());
      const last = rects[rects.length - 1];
      const i = boundary - 1;
      const edge = i < rects.length ? (rects[i] as DOMRect).top : (last as DOMRect).bottom;
      dropline.style.top = `${edge - wrapRect.top - 1.5}px`;
      dropline.style.left = '0';
      dropline.style.right = '0';
      dropline.style.height = '3px';
      dropline.style.width = '';
    }
  };

  const markDragging = (kind: 'col' | 'row', index: number, on: boolean): void => {
    const el =
      kind === 'col' ? grid.querySelectorAll('colgroup col')[index] : grid.querySelectorAll('tbody tr')[index - 1];
    if (el !== undefined) el.classList.toggle('is-dragging', on);
  };

  const endDrag = (commit: boolean): void => {
    if (drag === null) return;
    const { kind, index, dragging, boundary } = drag;
    drag = null;
    if (!dragging) return;
    suppressClick = true;
    markDragging(kind, index, false);
    dropline?.remove();
    dropline = null;
    if (!commit) return;
    // Removing the dragged item shifts boundaries past it down by one.
    const to = boundary > index ? boundary - 1 : boundary;
    if (to === index) return;
    if (kind === 'col') {
      applyStructural((t) => moveColumn(t, index, to), null);
    } else {
      applyStructural((t) => moveRow(t, index, to), null);
    }
  };

  const barFrom = (target: EventTarget | null, cls: string): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(cls) : null;

  const onBarPointerDown = (kind: 'col' | 'row') => {
    return (event: PointerEvent): void => {
      const bar = barFrom(event.target, kind === 'col' ? '.ed-colbar' : '.ed-rowbar');
      if (bar === null) return;
      const index = Number(kind === 'col' ? bar.dataset.col : bar.dataset.row);
      drag = { kind, index, startX: event.clientX, startY: event.clientY, dragging: false, boundary: index };
      bar.setPointerCapture?.(event.pointerId);
    };
  };

  const onBarPointerMove = (event: PointerEvent): void => {
    if (drag === null) return;
    if (!drag.dragging) {
      const dist = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (dist < DRAG_THRESHOLD_PX) return;
      drag.dragging = true;
      closeMenu();
      commitEdit();
      markDragging(drag.kind, drag.index, true);
    }
    drag.boundary = boundaryAt(drag.kind, event.clientX, event.clientY);
    positionDropline(drag.kind, drag.boundary);
  };

  for (const [strip, kind] of [
    [colbars, 'col'],
    [rowbars, 'row'],
  ] as const) {
    strip.addEventListener('pointerdown', onBarPointerDown(kind));
    strip.addEventListener('pointermove', onBarPointerMove);
    strip.addEventListener('pointerup', () => endDrag(true));
    strip.addEventListener('pointercancel', () => endDrag(false));
    strip.addEventListener('click', (event) => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      const bar = barFrom(event.target, kind === 'col' ? '.ed-colbar' : '.ed-rowbar');
      if (bar === null) return;
      const index = Number(kind === 'col' ? bar.dataset.col : bar.dataset.row);
      openMenu(kind, index, bar);
    });
  }

  /* ── Container-level interaction (cells + action buttons) ─────────────── */

  // Keyboard parity: a focused action button (the per-row delete, the menu
  // items) activates on Space/Enter, which fire keydown — not the mousedown the
  // pointer path below uses — so run the same action for keyboard users.
  container.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest<HTMLButtonElement>('button[data-table-action]');
    if (button === null || button === undefined || button.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    const fromMenu = menu !== null && menu.contains(button);
    runAction(button.dataset.tableAction as string, Number(button.dataset.index ?? -1));
    if (fromMenu) closeMenu();
  });

  container.addEventListener('mousedown', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target === null) return;
    const button = target.closest<HTMLButtonElement>('button[data-table-action]');
    if (button !== null) {
      // Act on mousedown (and swallow it) so focus never leaves the table —
      // a focusout would commit-and-close the cell before the action ran.
      event.preventDefault();
      event.stopPropagation();
      if (!button.disabled) {
        const fromMenu = menu !== null && menu.contains(button);
        runAction(button.dataset.tableAction as string, Number(button.dataset.index ?? -1));
        if (fromMenu) closeMenu();
      }
      return;
    }
    // The bars own their pointer interaction (drag vs menu click); just keep
    // the event from CodeMirror and from blurring an open cell edit.
    if (target.closest('.ed-colbar, .ed-rowbar') !== null) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (menu !== null && target.closest('.ed-tablemenu') === null) closeMenu();
    const cell = target.closest<CellElement>('th, td');
    if (cell !== null && grid.contains(cell)) {
      // Keep the event from CodeMirror's click-to-activate path; the browser's
      // default still places the caret inside the (now editable) cell.
      event.stopPropagation();
      startEdit(cell, false);
    }
  });

  container.addEventListener('keydown', (event) => {
    if (menu !== null) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        return;
      }
      // Roving focus across every enabled control (alignment radios + items),
      // the keyboard contract the `role="menu"`/`menuitem(radio)` markup implies.
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        event.stopPropagation();
        const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        if (items.length === 0) return;
        const active = container.ownerDocument.activeElement;
        const cur = active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? items.length - 1
              : event.key === 'ArrowDown'
                ? cur < 0
                  ? 0
                  : (cur + 1) % items.length
                : cur <= 0
                  ? items.length - 1
                  : cur - 1;
        items[next]?.focus();
        return;
      }
    }
    if (editing === null) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      moveEdit(editing.row + 1, editing.col);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelEdit();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      tabEdit(event.shiftKey ? -1 : 1);
    }
  });

  /** Tab order is row-major; tabbing past the last cell appends a row. */
  const tabEdit = (delta: 1 | -1): void => {
    if (editing === null) return;
    const cols = model.align.length;
    const flat = editing.row * cols + editing.col + delta;
    if (flat < 0) {
      commitEdit();
      return;
    }
    if (flat >= model.cells.length * cols) {
      applyStructural((t) => insertRow(t, t.cells.length), { row: model.cells.length, col: 0 });
      return;
    }
    moveEdit(Math.floor(flat / cols), flat % cols);
  };

  container.addEventListener('focusout', (event) => {
    if (editing === null) return;
    const next = event.relatedTarget;
    if (next instanceof Node && container.contains(next)) return;
    commitEdit();
  });

  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => measure()) : null;
  resizeObserver?.observe(grid);

  // CodeMirror calls TableWidget.destroy when the deco is dropped (or the view
  // torn down); release the observer and any open menu's document listener so
  // they can't fire against a detached widget.
  widgetTeardowns.set(container, () => {
    closeMenu();
    resizeObserver?.disconnect();
  });

  renderGrid();
  return container;
};

/**
 * The block widget for a GFM table. `eq` by source keeps the live DOM (and any
 * focused cell) across rebuilds that don't change the table; `ignoreEvent`
 * keeps CodeMirror's own mouse/keyboard handling out of the widget so the
 * closure above owns the interaction.
 */
export class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly host: TableWidgetHost,
  ) {
    super();
  }

  override eq(other: TableWidget): boolean {
    return other.source === this.source;
  }

  toDOM(view: EditorView): HTMLElement {
    // Re-parse from source: widgets can outlive the deco set that made them,
    // and source is the single canonical input. The visual-mode extension only
    // constructs a TableWidget for sources that parse, so the fallback (an
    // empty single-cell grid) is unreachable in practice.
    const table = parseGfmTable(this.source) ?? { align: ['none'], cells: [['']] };
    return buildTableWidgetDom(view, table, this.host);
  }

  override ignoreEvent(): boolean {
    return true;
  }

  override destroy(dom: HTMLElement): void {
    widgetTeardowns.get(dom)?.();
    widgetTeardowns.delete(dom);
  }
}
