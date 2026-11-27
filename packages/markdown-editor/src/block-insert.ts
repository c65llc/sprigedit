// The slash insert menu (B3 #1627): typing "/" on an empty paragraph opens a
// small panel of insertable blocks — the Wiki's pp-block catalog — anchored
// just below the caret line. Mockup-pinned: 340px panel on --surface-raised,
// 34px rows (15px stroke icon · name · right-aligned mono fallback caption),
// selection = the design 027 ledger's Selection treatment ruling (--accent-soft
// ground, --accent-ink label, no bar — the 3px accent bar was retired in
// #2463), one serif-italic footnote.
//
// Entry: the typed "/" is a KEYBOARD affordance and is no longer the only door.
// `openBlockInsertMenu` is the pointer + touch entry a toolbar button
// dispatches — which overturns extraction resolution 4 ("there is deliberately
// NO toolbar button"); see 027 slice 4 · S4-4, "a command reachable only by
// keystroke is not shipped on the phones". The host still mirrors the same
// items in its menu bar Insert ▸.
//
// Discipline (the capture-box rule): the typed "/" is real document text and
// STAYS — Esc closes the panel without eating it; typing filters in-document;
// ⏎ replaces the `/query` with the selected item's template. The editor
// stays generic — the catalog (labels, fallback captions, templates) is
// injected by the host, so Edit simply never wires this extension (#1629).

import { EditorView, showTooltip, keymap } from '@codemirror/view';
import type { Tooltip, TooltipView } from '@codemirror/view';
// `EditorState` is imported as a VALUE (not `import type`): S4-4's entry reads
// its `transactionFilter` facet. It still doubles as the type below.
import { EditorState, Prec, StateEffect, StateField } from '@codemirror/state';
import type { Extension, Transaction, TransactionSpec } from '@codemirror/state';
import './block-insert.css';

/** The catalog icons this menu can draw (15px, stroke 1.5). */
export type BlockInsertIcon = 'checklist' | 'callout' | 'card' | 'schedule' | 'embed';

/** One insertable block. */
export interface BlockInsertItem {
  readonly id: string;
  /** Row name, e.g. `Checklist`. Also what typing filters against. */
  readonly label: string;
  /** The block's promised markdown degrade, e.g. `task list` — rendered as
   * the row's right-aligned `falls back: …` caption (part of its identity). */
  readonly fallback: string;
  /** The source inserted on commit (the full fenced block). */
  readonly template: string;
  /** The row icon; defaults to a neutral glyph. */
  readonly icon?: BlockInsertIcon;
}

/** Host configuration for {@link blockInsert}. */
export interface BlockInsertOptions {
  /** The insertable catalog, in fixed display order. */
  readonly items: readonly BlockInsertItem[];
  /** The serif-italic footnote under the rows (e.g. the wiki's "Blocks are
   * wiki-only — they stay readable everywhere."). Omitted → no footnote. */
  readonly note?: string;
}

interface MenuState {
  /** Document position of the typed `/`. */
  readonly from: number;
  /** Selected index into the FILTERED item list. */
  readonly selected: number;
}

const closeMenu = StateEffect.define<void>();
const moveSelection = StateEffect.define<number>();

/**
 * S4-4's non-keyboard entry: open the menu without a typed `/`. Dispatch it
 * from a toolbar button (pointer), the touch verb bar, or a menu-bar item —
 * `view.dispatch({ effects: openBlockInsertMenu.of() })`.
 *
 * It is not a "show the panel" flag. The menu is a capture box over REAL
 * document text (see the header): `stillOpen` closes it on the very next
 * transaction unless a `/` is sitting at the anchor on an otherwise-empty
 * line. So the entry WRITES that `/` — see {@link entryFilter}.
 */
export const openBlockInsertMenu = StateEffect.define<void>();

/**
 * Private: open the panel on the `/` this same transaction just wrote.
 *
 * The payload is a position in the transaction's NEW document, and the effect
 * deliberately declares no `map`: it is created and consumed inside one
 * transaction, and CM resolves a spec's effects against the doc the spec's
 * changes START from — which the `/`'s own position is one character past
 * whenever a line had to be spliced in first.
 */
const openMenuAt = StateEffect.define<number>();

/**
 * Turns {@link openBlockInsertMenu} into the typed-`/` state, in ONE
 * transaction: the slash goes into the document (a block cannot be inserted
 * mid-paragraph, so a caret with text on its line splices a new line after it
 * first), and `openMenuAt` names the position it landed at. Undo-grouped as
 * typing, because to every rule downstream that is exactly what it is.
 */
const entryFilter = EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
  if (!tr.effects.some((effect) => effect.is(openBlockInsertMenu))) return tr;
  const head = tr.state.selection.main.head;
  const line = tr.state.doc.lineAt(head);
  // An empty line takes the `/` at the caret; any other line takes a fresh
  // line of its own after it (the trigger context `stillOpen` demands).
  const onEmptyLine = line.text.trim() === '';
  const at = onEmptyLine ? head : line.to;
  const insert = onEmptyLine ? '/' : '\n/';
  return [
    tr,
    {
      changes: { from: at, insert },
      selection: { anchor: at + insert.length },
      effects: openMenuAt.of(at + insert.length - 1),
      scrollIntoView: true,
      sequential: true,
      userEvent: 'input.type',
    },
  ];
});

/** The in-document filter query: the text typed after the `/`. */
const queryOf = (state: EditorState, menu: MenuState): string =>
  state.doc.sliceString(menu.from + 1, state.selection.main.head);

const filterItems = (items: readonly BlockInsertItem[], query: string): BlockInsertItem[] => {
  const q = query.toLowerCase();
  return q === '' ? [...items] : items.filter((item) => item.label.toLowerCase().includes(q));
};

/** Whether the menu should stay open across `tr` (caret still riding `/query`). */
const stillOpen = (state: EditorState, menu: MenuState): boolean => {
  const head = state.selection.main.head;
  if (!state.selection.main.empty) return false;
  if (head <= menu.from || menu.from >= state.doc.length) return false;
  if (state.doc.sliceString(menu.from, menu.from + 1) !== '/') return false;
  // The query must stay on the `/`'s line and stay a single word.
  const line = state.doc.lineAt(menu.from);
  if (head > line.to) return false;
  // The `/` must still open the line (the empty-paragraph trigger context).
  if (state.doc.sliceString(line.from, menu.from).trim() !== '') return false;
  return !/\s/.test(state.doc.sliceString(menu.from + 1, head));
};

/** A `/` was just typed as the first character of an otherwise empty line. */
const slashTyped = (tr: Transaction): number | null => {
  if (!tr.docChanged || !tr.isUserEvent('input.type')) return null;
  let slashAt: number | null = null;
  tr.changes.iterChanges((_fromA, _toA, fromB, _toB, inserted) => {
    if (inserted.toString() === '/') slashAt = fromB;
  });
  if (slashAt === null) return null;
  const line = tr.newDoc.lineAt(slashAt);
  return line.text.trim() === '/' ? slashAt : null;
};

/** 15px stroke-1.5 icons, drawn (not shipped as assets) so they inherit ink. */
const ICON_PATHS: Record<BlockInsertIcon, string> = {
  checklist: 'M3 8.2l2.4 2.3L12 4.8M2.5 12.5h10',
  callout: 'M7.5 2.8L13.7 13H1.3L7.5 2.8zM7.5 7v2.6M7.5 11.4v.1',
  card: 'M2 3.5h11v9H2zM2 6.5h11M5.5 6.5v6',
  schedule: 'M2.5 3.5h10v10h-10zM2.5 6.5h10M5 1.8v2.4M10 1.8v2.4',
  embed: 'M2 3h11v9H2zM4.5 9.5l2.2-2.6 1.8 2 1.3-1.3 1.7 1.9',
};

const iconSvg = (doc: Document, icon: BlockInsertIcon | undefined): SVGSVGElement => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 15 15');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(ns, 'path');
  path.setAttribute('d', ICON_PATHS[icon ?? 'card']);
  svg.appendChild(path);
  return svg;
};

/**
 * Commit `item`: replace the `/query` with the item's template and land the
 * caret at the end of the template's FIRST PAYLOAD line — inside the block, so
 * the widget stays revealed as source and editing continues immediately.
 */
const commitItem = (view: EditorView, menu: MenuState, item: BlockInsertItem): void => {
  const to = view.state.selection.main.head;
  const firstLineEnd = item.template.indexOf('\n');
  const payloadEnd = firstLineEnd === -1 ? item.template.length : item.template.indexOf('\n', firstLineEnd + 1);
  const anchor = menu.from + (payloadEnd === -1 ? item.template.length : payloadEnd);
  view.dispatch({
    changes: { from: menu.from, to, insert: item.template },
    selection: { anchor },
    effects: closeMenu.of(),
    scrollIntoView: true,
    userEvent: 'input.blockInsert',
  });
  view.focus();
};

/**
 * A CodeMirror extension implementing the slash insert menu. Create-time
 * config (like `imageInsert`); hosts that never pass it get no behavior.
 */
export const blockInsert = (opts: BlockInsertOptions): Extension => {
  const buildPanel = (view: EditorView, menu: MenuState): TooltipView => {
    const doc = view.dom.ownerDocument;
    const dom = doc.createElement('div');
    dom.className = 'au-blockinsert';
    dom.setAttribute('role', 'listbox');
    dom.setAttribute('aria-label', 'Insert a block');

    // A mousedown inside the panel must not blur the editor (which would
    // close the menu before a row click lands) — the link-popover guard.
    dom.addEventListener('mousedown', (event) => event.preventDefault());

    const render = (state: EditorState, current: MenuState): void => {
      dom.replaceChildren();
      const eyebrow = doc.createElement('div');
      eyebrow.className = 'au-blockinsert__eyebrow';
      eyebrow.textContent = 'Insert a block';
      dom.appendChild(eyebrow);

      const filtered = filterItems(opts.items, queryOf(state, current));
      const selected = Math.min(current.selected, Math.max(filtered.length - 1, 0));
      filtered.forEach((item, i) => {
        const row = doc.createElement('div');
        row.className = i === selected ? 'au-blockinsert__row au-blockinsert__row--selected' : 'au-blockinsert__row';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', i === selected ? 'true' : 'false');
        row.appendChild(iconSvg(doc, item.icon));
        const name = doc.createElement('span');
        name.className = 'au-blockinsert__name';
        name.textContent = item.label;
        const caption = doc.createElement('span');
        caption.className = 'au-blockinsert__fallback';
        caption.textContent = `falls back: ${item.fallback}`;
        row.append(name, caption);
        row.addEventListener('click', () => commitItem(view, current, item));
        dom.appendChild(row);
      });
      if (filtered.length === 0) {
        const empty = doc.createElement('div');
        empty.className = 'au-blockinsert__empty';
        empty.textContent = 'No block matches';
        dom.appendChild(empty);
      }
      if (opts.note !== undefined) {
        const note = doc.createElement('div');
        note.className = 'au-blockinsert__note';
        note.textContent = opts.note;
        dom.appendChild(note);
      }
    };

    render(view.state, menu);
    return {
      dom,
      update: (update) => {
        const current = update.state.field(field, false)?.menu;
        /* v8 ignore next -- defensive: CM removes the tooltip in the same update that closes the field */
        if (current !== null && current !== undefined) render(update.state, current);
      },
    };
  };

  interface FieldValue {
    readonly menu: MenuState | null;
    readonly tooltip: Tooltip | null;
  }
  const CLOSED: FieldValue = { menu: null, tooltip: null };
  const openAt = (menu: MenuState): FieldValue => ({
    menu,
    tooltip: {
      pos: menu.from,
      above: false,
      strictSide: true,
      create: (view) => buildPanel(view, menu),
    },
  });

  const field: StateField<FieldValue> = StateField.define<FieldValue>({
    create: () => CLOSED,
    update(value, tr) {
      let next = value;
      for (const effect of tr.effects) {
        if (effect.is(closeMenu)) next = CLOSED;
        // The toolbar / touch / menu-bar entry (S4-4). `entryFilter` has
        // already written the `/` in this very transaction, so the menu opens
        // in the same state the typed `/` would have left.
        else if (effect.is(openMenuAt)) next = openAt({ from: effect.value, selected: 0 });
        else if (effect.is(moveSelection)) {
          const menu = next.menu;
          /* v8 ignore next -- defensive: moveSelection is only dispatched via withMenu (menu open) */
          if (menu === null) continue;
          // Wrap within the CURRENT filtered length.
          const count = filterItems(opts.items, queryOf(tr.state, menu)).length;
          if (count > 0) {
            const selected = (((menu.selected + effect.value) % count) + count) % count;
            next = { ...next, menu: { ...menu, selected } };
          }
        }
      }
      if (next === value) {
        // Auto-open on a `/` typed on an empty paragraph; auto-close when the
        // caret leaves the `/query` (or the `/` itself is gone).
        if (next.menu === null) {
          const slashAt = slashTyped(tr);
          if (slashAt !== null) next = openAt({ from: slashAt, selected: 0 });
        } else if (tr.docChanged || tr.selection) {
          const from = tr.docChanged ? tr.changes.mapPos(next.menu.from, 1) : next.menu.from;
          const menu = { ...next.menu, from };
          if (!stillOpen(tr.state, menu)) next = CLOSED;
          // Keep the tooltip's identity while the anchor holds (the panel's
          // `update` re-renders rows for the new query); only a moved anchor
          // rebuilds it. Avoids a DOM teardown per keystroke.
          else next = from === next.menu.from ? { ...next, menu } : openAt(menu);
        }
      }
      return next;
    },
    provide: (f) => showTooltip.from(f, (v) => v.tooltip),
  });

  const withMenu = (view: EditorView, run: (menu: MenuState) => void): boolean => {
    const menu = view.state.field(field, false)?.menu;
    if (menu === null || menu === undefined) return false;
    run(menu);
    return true;
  };

  const keys = Prec.highest(
    keymap.of([
      {
        key: 'ArrowDown',
        run: (view) =>
          withMenu(view, () => {
            view.dispatch({ effects: moveSelection.of(1) });
          }),
      },
      {
        key: 'ArrowUp',
        run: (view) =>
          withMenu(view, () => {
            view.dispatch({ effects: moveSelection.of(-1) });
          }),
      },
      {
        key: 'Enter',
        run: (view) =>
          withMenu(view, (menu) => {
            const filtered = filterItems(opts.items, queryOf(view.state, menu));
            const item = filtered[Math.min(menu.selected, Math.max(filtered.length - 1, 0))];
            if (item === undefined) view.dispatch({ effects: closeMenu.of() });
            else commitItem(view, menu, item);
          }),
      },
      {
        // Esc dismisses the menu but NEVER eats the typed `/` (capture-box
        // discipline) — the document is untouched.
        key: 'Escape',
        run: (view) =>
          withMenu(view, () => {
            view.dispatch({ effects: closeMenu.of() });
          }),
      },
    ]),
  );

  return [field, keys, entryFilter];
};
