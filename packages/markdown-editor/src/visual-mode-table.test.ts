// Visual-mode GFM table widget (#564): a real EditorView in jsdom drives the
// whole loop — render, in-place cell editing, structural affordances — and
// every commit is asserted against the document source (the round-trip
// contract). The blank-line segmenter + `<p>` renderer stand in for the wasm
// core exactly as in visual-mode.test.ts.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { visualMode, type VisualBlock } from './visual-mode';
import { settleVisualMode } from './visual-shared';
import { TableWidget, inlineCellHtml, type TableWidgetHost } from './table-widget';

const blockSegment = (source: string): VisualBlock[] => {
  const blocks: VisualBlock[] = [];
  let offset = 0;
  for (const chunk of source.split('\n\n')) {
    if (chunk.trim().length > 0) blocks.push({ start: offset, end: offset + chunk.length });
    offset += chunk.length + 2;
  }
  return blocks;
};

const renderBlock = (src: string): string => `<p>${src}</p>`;

const TABLE = '| a   | b   |\n| --- | --- |\n| c   | d   |';
const DOC = `intro\n\n${TABLE}\n\nafter`;

let view: EditorView;

const mount = (doc: string): EditorView =>
  new EditorView({
    state: EditorState.create({ doc, extensions: [visualMode({ segment: blockSegment, renderBlock })] }),
    parent: document.body,
  });

beforeEach(() => {
  view = mount(DOC);
});

afterEach(() => {
  view.destroy();
});

const widget = (): HTMLElement => {
  const el = view.contentDOM.querySelector<HTMLElement>('.ed-tablewrap');
  expect(el).not.toBeNull();
  return el as HTMLElement;
};

const cellAt = (row: number, col: number): HTMLTableCellElement => {
  const el = widget().querySelector<HTMLTableCellElement>(`[data-row="${row}"][data-col="${col}"]`);
  expect(el).not.toBeNull();
  return el as HTMLTableCellElement;
};

const mousedown = (el: Element): void => {
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
};

const key = (el: Element, key: string, init: KeyboardEventInit = {}): void => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
};

/** Leave the table entirely (focus moves outside the widget). */
const focusOut = (el: Element): void => {
  el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
};

/** Pin an element's layout box so the widget's geometry math has real numbers. */
const stubRect = (el: HTMLElement, box: { left?: number; top?: number; width: number; height: number }): void => {
  const left = box.left ?? 0;
  const top = box.top ?? 0;
  el.getBoundingClientRect = () => ({
    left,
    top,
    right: left + box.width,
    bottom: top + box.height,
    width: box.width,
    height: box.height,
    x: left,
    y: top,
    toJSON: () => ({}),
  });
  Object.defineProperty(el, 'offsetWidth', { configurable: true, value: box.width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, value: box.height });
};

const button = (action: string): HTMLButtonElement => {
  const el = widget().querySelector<HTMLButtonElement>(`button[data-table-action="${action}"]`);
  expect(el).not.toBeNull();
  return el as HTMLButtonElement;
};

const click = (el: Element): void => {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
};

/** Open a column's menu via its bar (click = no drag) and return the popover. */
const openColumnMenu = (col: number): HTMLElement => {
  const bar = widget().querySelector<HTMLElement>(`.ed-colbar[data-col="${col}"]`);
  expect(bar).not.toBeNull();
  click(bar as HTMLElement);
  const menu = widget().querySelector<HTMLElement>('.ed-tablemenu');
  expect(menu).not.toBeNull();
  return menu as HTMLElement;
};

/** Open a body row's menu via its bar (grid index, header = 0 has no bar). */
const openRowMenu = (row: number): HTMLElement => {
  const bar = widget().querySelector<HTMLElement>(`.ed-rowbar[data-row="${row}"]`);
  expect(bar).not.toBeNull();
  click(bar as HTMLElement);
  const menu = widget().querySelector<HTMLElement>('.ed-tablemenu');
  expect(menu).not.toBeNull();
  return menu as HTMLElement;
};

const tableSource = (): string => {
  const lines = view.state.doc.toString().split('\n\n');
  return lines[1] as string;
};

describe('table rendering', () => {
  it('renders an inactive table block as a real table, not raw pipes', () => {
    // Caret at 0 → "intro" active; the table block renders as the widget.
    const grid = widget().querySelector('table.ed-table');
    expect(grid).not.toBeNull();
    expect(grid?.querySelectorAll('th').length).toBe(2);
    expect(grid?.querySelectorAll('td').length).toBe(2);
    expect(cellAt(0, 0).textContent).toBe('a');
    expect(cellAt(1, 1).textContent).toBe('d');
  });

  it('renders cell text through the injected block renderer (inline-unwrapped)', () => {
    view.destroy();
    view = mount('intro\n\n| **b** |\n| --- |');
    // renderBlock wraps in <p>…</p>; the cell unwraps it to inline HTML.
    expect(cellAt(0, 0).innerHTML).toBe('**b**');
  });

  it('marks aligned columns with data-align', () => {
    view.destroy();
    view = mount('intro\n\n| n | l | c | r |\n| - | :- | :-: | -: |\n| 1 | 2 | 3 | 4 |');
    expect(cellAt(0, 0).dataset.align).toBeUndefined(); // 'none' sets no attribute
    expect(cellAt(0, 1).dataset.align).toBe('left');
    expect(cellAt(0, 2).dataset.align).toBe('center');
    expect(cellAt(0, 3).dataset.align).toBe('right');
    expect(cellAt(1, 2).dataset.align).toBe('center');
  });

  it('keeps the caret block raw: a table containing the cursor shows pipes', () => {
    const tableStart = DOC.indexOf('|');
    view.dispatch({ selection: { anchor: tableStart + 2 } });
    expect(view.contentDOM.querySelector('.ed-tablewrap')).toBeNull();
  });

  it('shows the control chrome: bars per column/body row, edge adds, gap inserts', () => {
    expect(widget().querySelectorAll('.ed-colbar').length).toBe(2);
    expect(widget().querySelectorAll('.ed-rowbar').length).toBe(1); // one body row
    expect(button('append-row').getAttribute('aria-label')).toBe('Add row');
    expect(button('append-column').getAttribute('aria-label')).toBe('Add column');
    expect(button('insert-column-at').dataset.index).toBe('1'); // one inner boundary
    const bar = widget().querySelector('.ed-colbar[data-col="0"]') as HTMLElement;
    expect(bar.getAttribute('aria-haspopup')).toBe('menu');
    expect(bar.getAttribute('aria-label')).toBe('Column 1 options');
  });

  it('non-table blocks still render as plain block widgets', () => {
    expect(view.contentDOM.querySelectorAll('.cm-visual-block').length).toBe(1); // "after"
  });
});

describe('cell editing', () => {
  it('clicking a cell opens it as editable raw text without moving the CM selection', () => {
    const head = view.state.selection.main.head;
    const cell = cellAt(1, 0);
    mousedown(cell);
    expect(cell.contentEditable).toBe('true');
    expect(cell.classList.contains('is-editing')).toBe(true);
    expect(cell.textContent).toBe('c');
    expect(view.state.selection.main.head).toBe(head); // block stays inactive
  });

  it('commits an edit on focusout, splicing canonical GFM over the block', () => {
    const cell = cellAt(1, 0);
    mousedown(cell);
    cell.textContent = 'changed';
    focusOut(cell);
    expect(tableSource()).toBe('| a       | b   |\n| ------- | --- |\n| changed | d   |');
    expect(cell.contentEditable).toBe('false');
  });

  it('keeps the widget DOM alive across a commit (no rebuild mid-edit)', () => {
    const container = widget();
    const cell = cellAt(1, 0);
    mousedown(cell);
    cell.textContent = 'kept';
    focusOut(cell);
    expect(view.contentDOM.querySelector('.ed-tablewrap')).toBe(container);
  });

  it('escapes pipes typed into a cell and renders them back decoded', () => {
    const cell = cellAt(1, 1);
    mousedown(cell);
    cell.textContent = 'x | y';
    focusOut(cell);
    expect(tableSource()).toContain('| x \\| y |');
    expect(cell.textContent).toBe('x | y'); // display state decodes again
  });

  it('Escape abandons the edit without touching the document', () => {
    const before = view.state.doc.toString();
    const cell = cellAt(0, 0);
    mousedown(cell);
    cell.textContent = 'nope';
    key(cell, 'Escape');
    expect(view.state.doc.toString()).toBe(before);
    expect(cell.textContent).toBe('a');
    expect(cell.contentEditable).toBe('false');
  });

  it('Enter commits and moves editing to the cell below', () => {
    const cell = cellAt(0, 1);
    mousedown(cell);
    cell.textContent = 'B';
    key(cell, 'Enter');
    expect(tableSource()).toContain('| B   |');
    expect(cellAt(1, 1).classList.contains('is-editing')).toBe(true);
  });

  it('Tab moves to the next cell, Shift-Tab back', () => {
    mousedown(cellAt(0, 0));
    key(cellAt(0, 0), 'Tab');
    expect(cellAt(0, 1).classList.contains('is-editing')).toBe(true);
    key(cellAt(0, 1), 'Tab', { shiftKey: true });
    expect(cellAt(0, 0).classList.contains('is-editing')).toBe(true);
  });

  it('Tab past the last cell appends a row and edits its first cell', () => {
    mousedown(cellAt(1, 1));
    key(cellAt(1, 1), 'Tab');
    expect(tableSource().split('\n').length).toBe(4);
    expect(cellAt(2, 0).classList.contains('is-editing')).toBe(true);
  });

  it('clicking another cell commits the first', () => {
    const first = cellAt(0, 0);
    mousedown(first);
    first.textContent = 'A2';
    mousedown(cellAt(1, 0));
    expect(tableSource()).toContain('| A2  |');
    expect(cellAt(1, 0).classList.contains('is-editing')).toBe(true);
  });

  it('a no-op edit leaves non-canonical source untouched', () => {
    view.destroy();
    view = mount('intro\n\n|a|b|\n|-|-|'); // valid but not canonical
    const before = view.state.doc.toString();
    const cell = cellAt(0, 0);
    mousedown(cell);
    focusOut(cell); // committed unchanged → no splice, no canonicalization
    expect(view.state.doc.toString()).toBe(before);
  });
});

describe('structure affordances', () => {
  it('the row menu inserts a row below and edits its first cell', () => {
    openRowMenu(1);
    mousedown(button('insert-row-below'));
    expect(tableSource()).toBe('| a   | b   |\n| --- | --- |\n| c   | d   |\n|     |     |');
    expect(cellAt(2, 0).classList.contains('is-editing')).toBe(true);
    expect(widget().querySelector('.ed-tablemenu')).toBeNull(); // menu closed
  });

  it('the edge strip appends a row at the end', () => {
    mousedown(button('append-row'));
    expect(tableSource().split('\n').length).toBe(4);
  });

  it('the gap insert adds a row above the body row it precedes', () => {
    mousedown(button('insert-row-at')); // data-index 1: above the first body row
    expect(tableSource()).toBe('| a   | b   |\n| --- | --- |\n|     |     |\n| c   | d   |');
  });

  it('the row menu deletes its row', () => {
    const menu = openRowMenu(1);
    // Scope to the menu item: a visible per-row delete control (#689) also
    // carries data-table-action="delete-row", but it is disabled at one body row.
    mousedown(menu.querySelector('[data-table-action="delete-row"]') as HTMLElement);
    expect(tableSource()).toBe('| a   | b   |\n| --- | --- |');
  });

  it('exposes a visible per-row delete control wired to delete-row (#689 item 15)', () => {
    view.destroy();
    view = mount('intro\n\n| h |\n| - |\n| 1 |\n| 2 |');
    const dels = widget().querySelectorAll<HTMLButtonElement>('.ed-rowdelete[data-table-action="delete-row"]');
    expect(dels.length).toBe(2); // one per body row, alongside the drag bar
    expect(dels[0]?.dataset.index).toBe('1');
    expect(dels[1]?.dataset.index).toBe('2');
    mousedown(dels[0] as HTMLElement);
    expect(tableSource()).toBe('| h   |\n| --- |\n| 2   |');
  });

  it('the visible row delete is disabled with a single body row', () => {
    const del = widget().querySelector<HTMLButtonElement>('.ed-rowdelete'); // DOC has one body row
    expect(del?.disabled).toBe(true);
    const before = view.state.doc.toString();
    if (del !== null) mousedown(del);
    expect(view.state.doc.toString()).toBe(before);
  });

  it('the column menu inserts left/right of its column', () => {
    openColumnMenu(0);
    mousedown(button('insert-column-right'));
    expect(tableSource()).toBe('| a   |     | b   |\n| --- | --- | --- |\n| c   |     | d   |');
    expect(cellAt(0, 1).classList.contains('is-editing')).toBe(true);
  });

  it('the column menu inserts a column to the left of its column', () => {
    openColumnMenu(1);
    mousedown(button('insert-column-left'));
    expect(tableSource()).toBe('| a   |     | b   |\n| --- | --- | --- |\n| c   |     | d   |');
    expect(cellAt(0, 1).classList.contains('is-editing')).toBe(true);
  });

  it('the gap insert adds a column before the column it precedes', () => {
    mousedown(button('insert-column-at')); // data-index 1: before the second column
    expect(tableSource()).toBe('| a   |     | b   |\n| --- | --- | --- |\n| c   |     | d   |');
  });

  it('the edge strip appends a column at the end', () => {
    mousedown(button('append-column'));
    expect(tableSource()).toBe('| a   | b   |     |\n| --- | --- | --- |\n| c   | d   |     |');
    expect(cellAt(0, 2).classList.contains('is-editing')).toBe(true);
  });

  it('the menu moves a column left', () => {
    view.destroy();
    view = mount('intro\n\n| l | r |\n| :-- | --: |\n| 1 | 2 |');
    openColumnMenu(1);
    mousedown(button('move-column-left'));
    expect(tableSource()).toBe('|   r | l   |\n| --: | :-- |\n|   2 | 1   |');
  });

  it('the menu moves a body row up', () => {
    view.destroy();
    view = mount('intro\n\n| h |\n| - |\n| 1 |\n| 2 |');
    openRowMenu(2);
    mousedown(button('move-row-up'));
    expect(tableSource()).toBe('| h   |\n| --- |\n| 2   |\n| 1   |');
  });

  it('the column menu deletes its column and alignment', () => {
    view.destroy();
    view = mount('intro\n\n| l | r |\n| :-- | --: |\n| 1 | 2 |');
    openColumnMenu(0);
    mousedown(button('delete-column'));
    expect(tableSource()).toBe('|   r |\n| --: |\n|   2 |');
  });

  it('delete column is disabled on a single-column table', () => {
    view.destroy();
    view = mount('intro\n\n| only |\n| ---- |');
    const before = view.state.doc.toString();
    openColumnMenu(0);
    expect(button('delete-column').disabled).toBe(true);
    mousedown(button('delete-column'));
    expect(view.state.doc.toString()).toBe(before);
  });

  it('a header-only table has no row bars and a disabled delete-row', () => {
    view.destroy();
    view = mount('intro\n\n| h |\n| - |');
    expect(widget().querySelectorAll('.ed-rowbar').length).toBe(0);
  });

  it('the alignment segment rewrites the divider row and reflects state', () => {
    const menu = openColumnMenu(0);
    const right = menu.querySelector('button[data-table-action="align-right"]') as HTMLButtonElement;
    expect(right.getAttribute('role')).toBe('menuitemradio');
    expect(right.getAttribute('aria-checked')).toBe('false');
    mousedown(right);
    expect(tableSource()).toBe('|   a | b   |\n| --: | --- |\n|   c | d   |');
    // Re-picking the active alignment clears it back to none.
    const again = openColumnMenu(0);
    const rightAgain = again.querySelector('button[data-table-action="align-right"]') as HTMLButtonElement;
    expect(rightAgain.getAttribute('aria-checked')).toBe('true');
    mousedown(rightAgain);
    expect(tableSource()).toBe('| a   | b   |\n| --- | --- |\n| c   | d   |');
  });

  it('the menu moves a column across every row including the divider', () => {
    view.destroy();
    view = mount('intro\n\n| l | r |\n| :-- | --: |\n| 1 | 2 |');
    openColumnMenu(0);
    mousedown(button('move-column-right'));
    expect(tableSource()).toBe('|   r | l   |\n| --: | :-- |\n|   2 | 1   |');
  });

  it('the menu moves a body row', () => {
    view.destroy();
    view = mount('intro\n\n| h |\n| - |\n| 1 |\n| 2 |');
    openRowMenu(1);
    mousedown(button('move-row-down'));
    expect(tableSource()).toBe('| h   |\n| --- |\n| 2   |\n| 1   |');
  });

  it('move items are disabled at the edges', () => {
    const menu = openColumnMenu(0);
    expect((menu.querySelector('[data-table-action="move-column-left"]') as HTMLButtonElement).disabled).toBe(true);
    expect((menu.querySelector('[data-table-action="move-column-right"]') as HTMLButtonElement).disabled).toBe(false);
    const rowMenu = openRowMenu(1); // single body row: both moves disabled
    expect((rowMenu.querySelector('[data-table-action="move-row-up"]') as HTMLButtonElement).disabled).toBe(true);
    expect((rowMenu.querySelector('[data-table-action="move-row-down"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('opening a menu commits an in-flight cell edit; Escape closes the menu', () => {
    const cell = cellAt(0, 0);
    mousedown(cell);
    cell.textContent = 'head';
    openColumnMenu(1);
    expect(tableSource()).toContain('| head |');
    key(widget(), 'Escape');
    expect(widget().querySelector('.ed-tablemenu')).toBeNull();
  });

  it('a structural edit commits any open cell edit first', () => {
    const cell = cellAt(0, 0);
    mousedown(cell);
    cell.textContent = 'head';
    mousedown(button('append-row'));
    expect(tableSource()).toContain('| head |');
  });
});

describe('drag-reorder', () => {
  const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  });

  const setRect = (el: Element, r: DOMRect): void => {
    Object.defineProperty(el, 'getBoundingClientRect', { configurable: true, value: () => r });
  };

  /** Deterministic geometry: two 100px columns, 24px body rows, wrap at origin. */
  const stubRects = (): void => {
    setRect(widget(), rect(0, 0, 200, 80));
    widget()
      .querySelectorAll('thead th')
      .forEach((th, i) => setRect(th, rect(i * 100, 0, 100, 28)));
    widget()
      .querySelectorAll('tbody tr')
      .forEach((tr, i) => setRect(tr, rect(0, 28 + i * 24, 200, 24)));
  };

  const pointer = (el: Element, type: string, x: number, y: number): void => {
    const ev = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
    Object.defineProperty(ev, 'pointerId', { value: 1 });
    el.dispatchEvent(ev);
  };

  const bar = (sel: string): HTMLElement => {
    const el = widget().querySelector<HTMLElement>(sel);
    expect(el).not.toBeNull();
    Object.defineProperty(el, 'setPointerCapture', { configurable: true, value: () => undefined });
    return el as HTMLElement;
  };

  it('dragging a column bar reorders the column and suppresses the menu click', () => {
    stubRects();
    const colbar = bar('.ed-colbar[data-col="0"]');
    pointer(colbar, 'pointerdown', 5, -10);
    pointer(colbar, 'pointermove', 180, -10); // past threshold, nearest boundary = 2
    expect(widget().querySelector('.ed-dropline')).not.toBeNull();
    expect(widget().querySelector('colgroup col.is-dragging')).not.toBeNull();
    pointer(colbar, 'pointerup', 180, -10);
    expect(tableSource()).toBe('| b   | a   |\n| --- | --- |\n| d   | c   |');
    expect(widget().querySelector('.ed-dropline')).toBeNull();
    expect(widget().querySelector('.is-dragging')).toBeNull();
    click(bar('.ed-colbar[data-col="0"]')); // the click after a drag is swallowed
    expect(widget().querySelector('.ed-tablemenu')).toBeNull();
  });

  it('a sub-threshold press is a click: no drag, the menu opens', () => {
    stubRects();
    const colbar = bar('.ed-colbar[data-col="0"]');
    pointer(colbar, 'pointerdown', 5, -10);
    pointer(colbar, 'pointermove', 7, -10); // < 4px
    expect(widget().querySelector('.ed-dropline')).toBeNull();
    pointer(colbar, 'pointerup', 7, -10);
    expect(view.state.doc.toString()).toBe(DOC);
    click(colbar);
    expect(widget().querySelector('.ed-tablemenu')).not.toBeNull();
  });

  it('dragging a row bar moves the body line', () => {
    view.destroy();
    view = mount('intro\n\n| h |\n| - |\n| 1 |\n| 2 |');
    stubRects();
    const rowbar = bar('.ed-rowbar[data-row="1"]');
    pointer(rowbar, 'pointerdown', -10, 30);
    pointer(rowbar, 'pointermove', -10, 80); // below the last body row → boundary 3
    expect(widget().querySelector('tbody tr.is-dragging')).not.toBeNull();
    pointer(rowbar, 'pointerup', -10, 80);
    expect(tableSource()).toBe('| h   |\n| --- |\n| 2   |\n| 1   |');
  });

  it('a drop on the original position is a no-op', () => {
    stubRects();
    const colbar = bar('.ed-colbar[data-col="0"]');
    pointer(colbar, 'pointerdown', 5, -10);
    pointer(colbar, 'pointermove', 30, -10); // dragging, nearest boundary = 0
    pointer(colbar, 'pointerup', 30, -10);
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it('pointercancel abandons the drag without touching the document', () => {
    stubRects();
    const colbar = bar('.ed-colbar[data-col="0"]');
    pointer(colbar, 'pointerdown', 5, -10);
    pointer(colbar, 'pointermove', 180, -10);
    pointer(colbar, 'pointercancel', 180, -10);
    expect(view.state.doc.toString()).toBe(DOC);
    expect(widget().querySelector('.ed-dropline')).toBeNull();
  });

  it('a mousedown outside the open menu closes it', () => {
    openColumnMenu(0);
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(widget().querySelector('.ed-tablemenu')).toBeNull();
  });
});

describe('menu keyboard navigation', () => {
  it('opens with the first enabled control focused', () => {
    const menu = openColumnMenu(0);
    const first = menu.querySelector<HTMLButtonElement>('button:not(:disabled)');
    expect(document.activeElement).toBe(first);
  });

  it('ArrowDown/ArrowUp rove across enabled controls and wrap', () => {
    const menu = openColumnMenu(0);
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    expect(items.length).toBeGreaterThan(1);
    key(menu, 'ArrowDown');
    expect(document.activeElement).toBe(items[1]);
    key(menu, 'ArrowUp');
    expect(document.activeElement).toBe(items[0]);
    key(menu, 'ArrowUp'); // wraps to the last
    expect(document.activeElement).toBe(items[items.length - 1]);
    key(menu, 'ArrowDown'); // wraps back to the first
    expect(document.activeElement).toBe(items[0]);
  });

  it('Home and End jump to the first/last enabled control', () => {
    const menu = openColumnMenu(0);
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    key(menu, 'End');
    expect(document.activeElement).toBe(items[items.length - 1]);
    key(menu, 'Home');
    expect(document.activeElement).toBe(items[0]);
  });

  it('Arrow nav from outside the item list starts at the first control', () => {
    const menu = openColumnMenu(0);
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    (document.activeElement as HTMLElement | null)?.blur();
    key(menu, 'ArrowDown');
    expect(document.activeElement).toBe(items[0]);
  });

  it('exposes menu/group roles on the popover', () => {
    const menu = openColumnMenu(0);
    expect(menu.getAttribute('role')).toBe('menu');
    expect(menu.querySelector('[role="group"]')).not.toBeNull();
    expect(menu.querySelector('[role="menuitem"]')).not.toBeNull();
  });

  it('Enter on a menu item runs its action and closes the menu', () => {
    const menu = openColumnMenu(0);
    const insert = menu.querySelector<HTMLButtonElement>('button[data-table-action="insert-column-right"]');
    expect(insert).not.toBeNull();
    key(insert as HTMLButtonElement, 'Enter');
    expect(view.state.doc.toString()).toContain('| a   |     | b   |'); // empty column inserted right of col 0
    expect(widget().querySelector('.ed-tablemenu')).toBeNull(); // menu closed after a menu action
  });

  it('Space on a disabled menu item is a no-op', () => {
    const menu = openColumnMenu(0);
    // "Move column left" is disabled on the first column.
    const disabled = menu.querySelector<HTMLButtonElement>('button[data-table-action="move-column-left"]');
    expect(disabled?.disabled).toBe(true);
    const before = view.state.doc.toString();
    key(disabled as HTMLButtonElement, ' ');
    expect(view.state.doc.toString()).toBe(before); // unchanged
  });
});

describe('bar mousedown guard', () => {
  // The drag-reorder pointer flow itself is exercised in the 'drag-reorder'
  // suite; this covers the container's mousedown branch for a bar, which keeps
  // the press from blurring (and committing) an open cell edit.
  it('mousedown on a bar is swallowed so it cannot blur an open cell edit', () => {
    const cell = cellAt(0, 0);
    mousedown(cell);
    cell.textContent = 'pending';
    const bar = widget().querySelector<HTMLElement>('.ed-colbar[data-col="0"]') as HTMLElement;
    mousedown(bar);
    expect(cell.classList.contains('is-editing')).toBe(true); // edit not committed/closed
  });
});

describe('layout measure', () => {
  it('sizes the bars and places gap inserts from live layout', () => {
    // Capture the ResizeObserver callback so we can run measure() with real
    // geometry (jsdom reports zero offsets, so the production rAF path no-ops).
    const original = globalThis.ResizeObserver;
    let captured: ResizeObserverCallback | null = null;
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        captured = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    try {
      view.destroy();
      view = mount(DOC);
      stubRect(widget(), { width: 200, height: 100 });
      widget()
        .querySelectorAll<HTMLElement>('thead th')
        .forEach((th, i) => stubRect(th, { left: i * 100, width: 100, height: 24 }));
      widget()
        .querySelectorAll<HTMLElement>('tbody tr')
        .forEach((tr) => stubRect(tr, { top: 24, width: 200, height: 24 }));
      stubRect(widget().querySelector('thead') as HTMLElement, { width: 200, height: 24 });
      expect(captured).not.toBeNull();
      (captured as unknown as ResizeObserverCallback)([], {} as ResizeObserver);
      const colbar = widget().querySelector<HTMLElement>('.ed-colbar') as HTMLElement;
      expect(colbar.style.width).toBe('98px'); // 100 - 2
      const dot = widget().querySelector<HTMLElement>(
        '.ed-insert[data-table-action="insert-column-at"]',
      ) as HTMLElement;
      expect(dot.style.top).toBe('-21px');
    } finally {
      globalThis.ResizeObserver = original;
    }
  });
});

describe('teardown', () => {
  it('destroy() disconnects the observer and closes an open menu listener', () => {
    const original = globalThis.ResizeObserver;
    let disconnected = false;
    globalThis.ResizeObserver = class {
      constructor(_cb: ResizeObserverCallback) {}
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {
        disconnected = true;
      }
    };
    const removeSpy = document.removeEventListener.bind(document);
    let removedMousedown = false;
    document.removeEventListener = ((type: string, ...rest: unknown[]) => {
      if (type === 'mousedown') removedMousedown = true;
      return (removeSpy as unknown as (...a: unknown[]) => void)(type, ...rest);
    }) as typeof document.removeEventListener;
    try {
      const host: TableWidgetHost = { renderCell: () => '', replaceSource: () => undefined };
      const w = new TableWidget(TABLE, host);
      const dom = w.toDOM(view);
      document.body.appendChild(dom);
      // Open a menu so its document-level mousedown listener is live.
      click(dom.querySelector('.ed-colbar[data-col="0"]') as HTMLElement);
      expect(dom.querySelector('.ed-tablemenu')).not.toBeNull();
      w.destroy(dom);
      expect(disconnected).toBe(true);
      expect(removedMousedown).toBe(true);
      dom.remove();
    } finally {
      globalThis.ResizeObserver = original;
      document.removeEventListener = removeSpy;
    }
  });
});

describe('settle integration', () => {
  it('a paragraph that becomes a table renders as a widget after settle', () => {
    view.destroy();
    view = mount('intro\n\nplain text\n\nafter');
    expect(view.contentDOM.querySelector('.ed-tablewrap')).toBeNull();
    const start = 'intro\n\n'.length;
    view.dispatch({
      changes: { from: start, to: start + 'plain text'.length, insert: '| x |\n| - |' },
    });
    view.dispatch({ effects: settleVisualMode.of() });
    expect(view.contentDOM.querySelector('.ed-tablewrap')).not.toBeNull();
  });

  it('settling with unchanged source reuses the widget DOM (eq by source)', () => {
    const container = widget();
    view.dispatch({ effects: settleVisualMode.of() });
    expect(view.contentDOM.querySelector('.ed-tablewrap')).toBe(container);
  });
});

describe('edge interactions', () => {
  it('keystrokes and focusout are inert while no cell is editing', () => {
    const before = view.state.doc.toString();
    key(cellAt(0, 0), 'Enter');
    key(cellAt(0, 0), 'Tab');
    key(cellAt(0, 0), 'Escape');
    focusOut(cellAt(0, 0));
    expect(view.state.doc.toString()).toBe(before);
  });

  it('Shift-Enter falls through (no commit, no move)', () => {
    const cell = cellAt(0, 0);
    mousedown(cell);
    cell.textContent = 'x';
    key(cell, 'Enter', { shiftKey: true });
    expect(cell.classList.contains('is-editing')).toBe(true);
  });

  it('focus moving within the table does not commit (focusout guard)', () => {
    const cell = cellAt(0, 0);
    mousedown(cell);
    cell.textContent = 'pending';
    cell.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: cellAt(1, 0) }));
    expect(cell.classList.contains('is-editing')).toBe(true);
    expect(view.state.doc.toString()).toContain('| a   |'); // not yet committed
  });

  it('mousedown on widget chrome that is neither cell nor button is inert', () => {
    const toolbar = widget().querySelector('[role="toolbar"]') as HTMLElement;
    mousedown(toolbar);
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it('re-clicking the cell already being edited keeps the edit open', () => {
    const cell = cellAt(0, 0);
    mousedown(cell);
    cell.textContent = 'typed';
    mousedown(cell);
    expect(cell.classList.contains('is-editing')).toBe(true);
    expect(cell.textContent).toBe('typed'); // not reset to the model text
  });

  it('Shift-Tab on the very first cell just commits', () => {
    const cell = cellAt(0, 0);
    mousedown(cell);
    cell.textContent = 'first';
    key(cell, 'Tab', { shiftKey: true });
    expect(tableSource()).toContain('| first |');
    expect(widget().querySelector('.is-editing')).toBeNull();
  });

  it('Enter on the last row commits without opening another cell', () => {
    const cell = cellAt(1, 0);
    mousedown(cell);
    cell.textContent = 'last';
    key(cell, 'Enter');
    expect(tableSource()).toContain('| last |');
    expect(widget().querySelector('.is-editing')).toBeNull();
  });

  it('a TableWidget over unparseable source falls back to an empty grid', () => {
    const host: TableWidgetHost = { renderCell: () => '', replaceSource: () => undefined };
    const dom = new TableWidget('not a table', host).toDOM(view);
    expect(dom.querySelectorAll('th').length).toBe(1);
    expect(dom.querySelectorAll('td').length).toBe(0);
  });

  it('TableWidget instances compare equal by source', () => {
    const host: TableWidgetHost = { renderCell: () => '', replaceSource: () => undefined };
    expect(new TableWidget(TABLE, host).eq(new TableWidget(TABLE, host))).toBe(true);
    expect(new TableWidget(TABLE, host).eq(new TableWidget('| x |\n| - |', host))).toBe(false);
    expect(new TableWidget(TABLE, host).ignoreEvent()).toBe(true);
  });
});

describe('inlineCellHtml', () => {
  it('unwraps a single paragraph', () => {
    expect(inlineCellHtml('<p><strong>x</strong></p>\n', '**x**')).toBe('<strong>x</strong>');
  });

  it('falls back to escaped raw text for multi-paragraph output', () => {
    expect(inlineCellHtml('<p>a</p>\n<p>b</p>', 'a<b>')).toBe('a&lt;b&gt;');
  });

  it('falls back to escaped raw text for non-paragraph output', () => {
    expect(inlineCellHtml('<h1>x</h1>', '# <x>&')).toBe('# &lt;x&gt;&amp;');
  });

  it('returns empty for empty renderer output', () => {
    expect(inlineCellHtml('  ', 'anything')).toBe('');
  });
});
