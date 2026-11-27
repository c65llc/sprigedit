// The slash insert menu (B3 #1627): trigger discipline ("/" on an empty
// paragraph only), in-document type-to-filter, ⏎ template insertion with the
// caret landed in the payload, Esc-keeps-the-"/" (capture-box discipline),
// and the panel's mockup anatomy (eyebrow / fallback captions / footnote).

import { describe, it, expect, afterEach } from 'vitest';
import { EditorState, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { blockInsert, openBlockInsertMenu, type BlockInsertItem } from './block-insert';

const ITEMS: readonly BlockInsertItem[] = [
  {
    id: 'checklist',
    label: 'Checklist',
    fallback: 'task list',
    icon: 'checklist',
    template: '```pp-block type=checklist\nChecklist\n- [ ] First item\n```',
  },
  {
    id: 'callout',
    label: 'Callout',
    fallback: 'quote',
    icon: 'callout',
    template: '```pp-block type=callout variant=info\nSomething worth calling out.\n```',
  },
  { id: 'card', label: 'Card', fallback: 'table', icon: 'card', template: '```pp-block type=card\nLabel: Value\n```' },
];

const mount = (doc: string, anchor: number): EditorView =>
  new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor },
      extensions: [blockInsert({ items: ITEMS, note: 'Blocks are wiki-only — they stay readable everywhere.' })],
    }),
    parent: document.body,
  });

/** Simulate typing `text` at the caret (a real `input.type` user event). */
const type = (view: EditorView, text: string): void => {
  const at = view.state.selection.main.head;
  view.dispatch({
    changes: { from: at, insert: text },
    selection: { anchor: at + text.length },
    userEvent: 'input.type',
  });
};

const key = (view: EditorView, k: string): void => {
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
};

const panel = (): HTMLElement | null => document.body.querySelector<HTMLElement>('.au-blockinsert');

afterEach(() => {
  document.body.innerHTML = '';
});

describe('blockInsert — trigger discipline', () => {
  it('opens on "/" typed on an empty paragraph', () => {
    const view = mount('prose\n\n', 7);
    type(view, '/');
    expect(panel()).not.toBeNull();
    // Mockup anatomy: eyebrow, one row per item with its fallback caption, footnote.
    expect(panel()?.querySelector('.au-blockinsert__eyebrow')?.textContent).toBe('Insert a block');
    expect(panel()?.querySelectorAll('.au-blockinsert__row').length).toBe(3);
    expect(panel()?.textContent).toContain('falls back: task list');
    expect(panel()?.textContent).toContain('Blocks are wiki-only');
    view.destroy();
  });

  it('does NOT open on "/" typed mid-text', () => {
    const view = mount('some prose', 10);
    type(view, '/');
    expect(panel()).toBeNull();
    view.destroy();
  });

  it('the first row is selected (accent-soft ground, no bar) via the selected class', () => {
    const view = mount('', 0);
    type(view, '/');
    const rows = panel()?.querySelectorAll('.au-blockinsert__row');
    expect(rows?.[0]?.className).toContain('au-blockinsert__row--selected');
    view.destroy();
  });
});

describe('blockInsert — filter, selection, commit', () => {
  it('typing filters rows against the in-document query', () => {
    const view = mount('', 0);
    type(view, '/');
    type(view, 'ca');
    const labels = Array.from(panel()?.querySelectorAll('.au-blockinsert__name') ?? []).map((n) => n.textContent);
    expect(labels).toEqual(['Callout', 'Card']); // "ca" hits both, Checklist drops
    view.destroy();
  });

  it('arrows move the selection; Enter inserts the template over the /query', () => {
    const view = mount('', 0);
    type(view, '/');
    type(view, 'ca');
    key(view, 'ArrowDown'); // Callout → Card
    key(view, 'Enter');
    expect(view.state.doc.toString()).toBe('```pp-block type=card\nLabel: Value\n```');
    expect(panel()).toBeNull();
    // The caret lands at the end of the FIRST payload line — inside the block.
    expect(view.state.selection.main.head).toBe('```pp-block type=card\nLabel: Value'.length);
    view.destroy();
  });

  it('a row click inserts too', () => {
    const view = mount('', 0);
    type(view, '/');
    const row = panel()?.querySelectorAll<HTMLElement>('.au-blockinsert__row')[1];
    row?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(view.state.doc.toString()).toContain('type=callout');
    view.destroy();
  });

  it('Esc dismisses the menu but NEVER eats the typed "/" (capture-box discipline)', () => {
    const view = mount('', 0);
    type(view, '/');
    type(view, 'ch');
    key(view, 'Escape');
    expect(panel()).toBeNull();
    expect(view.state.doc.toString()).toBe('/ch'); // document untouched
    view.destroy();
  });

  it('closes when the caret leaves the /query', () => {
    const view = mount('above\n\n', 7);
    type(view, '/');
    expect(panel()).not.toBeNull();
    view.dispatch({ selection: { anchor: 0 } });
    expect(panel()).toBeNull();
    view.destroy();
  });

  it('a query with no match shows the designed empty row; Enter just closes', () => {
    const view = mount('', 0);
    type(view, '/');
    type(view, 'zz');
    expect(panel()?.querySelector('.au-blockinsert__empty')?.textContent).toBe('No block matches');
    key(view, 'Enter');
    expect(panel()).toBeNull();
    expect(view.state.doc.toString()).toBe('/zz'); // nothing inserted
    view.destroy();
  });

  it('ArrowUp wraps from the first row to the last', () => {
    const view = mount('', 0);
    type(view, '/');
    key(view, 'ArrowUp');
    const rows = panel()?.querySelectorAll('.au-blockinsert__row');
    expect(rows?.[rows.length - 1]?.className).toContain('--selected');
    view.destroy();
  });

  it('deleting the "/" closes the menu', () => {
    const view = mount('', 0);
    type(view, '/');
    view.dispatch({ changes: { from: 0, to: 1 }, userEvent: 'delete.backward' });
    expect(panel()).toBeNull();
    view.destroy();
  });

  it('typing a space after the "/" closes (queries are single words)', () => {
    const view = mount('', 0);
    type(view, '/');
    type(view, ' ');
    expect(panel()).toBeNull();
    view.destroy();
  });

  it('a range selection closes the menu', () => {
    const view = mount('above\n\n', 7);
    type(view, '/');
    view.dispatch({ selection: { anchor: 0, head: 3 } });
    expect(panel()).toBeNull();
    view.destroy();
  });

  it('does not open when the "/" lands before existing line text', () => {
    const view = mount('x', 0);
    type(view, '/'); // line becomes "/x" — not an empty paragraph
    expect(panel()).toBeNull();
    view.destroy();
  });

  it('renders without a footnote when none is configured, and defaults a missing icon', () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: '',
        extensions: [blockInsert({ items: [{ id: 'x', label: 'X', fallback: 'y', template: 'X!' }] })],
      }),
      parent: document.body,
    });
    view.focus();
    view.dispatch({ changes: { from: 0, insert: '/' }, selection: { anchor: 1 }, userEvent: 'input.type' });
    expect(panel()).not.toBeNull();
    expect(panel()?.querySelector('.au-blockinsert__note')).toBeNull();
    expect(panel()?.querySelector('svg')).not.toBeNull(); // the neutral default icon
    key(view, 'Enter');
    expect(view.state.doc.toString()).toBe('X!'); // single-line template: caret at end
    expect(view.state.selection.main.head).toBe(2);
    view.destroy();
  });

  it('arrows are inert (no crash, selection kept) while nothing matches', () => {
    const view = mount('', 0);
    type(view, '/');
    type(view, 'zz');
    key(view, 'ArrowDown');
    key(view, 'ArrowUp');
    expect(panel()?.querySelector('.au-blockinsert__empty')).not.toBeNull();
    view.destroy();
  });

  it('an edit BEFORE the "/" remaps the anchor and keeps the menu open', () => {
    const view = mount('above\n\n', 7);
    type(view, '/');
    expect(panel()).not.toBeNull();
    view.dispatch({ changes: { from: 0, insert: 'x' } }); // external prepend
    expect(panel()).not.toBeNull();
    key(view, 'Enter'); // the remapped /-anchor still commits in place
    expect(view.state.doc.toString()).toBe(`xabove\n\n${ITEMS[0]?.template ?? ''}`);
    view.destroy();
  });

  it('wiping the document while open closes the menu', () => {
    const view = mount('above\n\n', 7);
    type(view, '/');
    view.dispatch({ changes: { from: 0, to: view.state.doc.length } });
    expect(panel()).toBeNull();
    view.destroy();
  });

  it('text landing BEFORE the "/" on its line closes (no longer an empty paragraph)', () => {
    const view = mount('above\n\n', 7);
    type(view, '/');
    view.dispatch({ changes: { from: 7, insert: 'x' } }); // line becomes "x/"
    expect(panel()).toBeNull();
    view.destroy();
  });

  it('a two-line template lands the caret at its end', () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: '',
        extensions: [blockInsert({ items: [{ id: 't', label: 'Two', fallback: 'y', template: 'A\nB' }] })],
      }),
      parent: document.body,
    });
    view.dispatch({ changes: { from: 0, insert: '/' }, selection: { anchor: 1 }, userEvent: 'input.type' });
    key(view, 'Enter');
    expect(view.state.doc.toString()).toBe('A\nB');
    expect(view.state.selection.main.head).toBe(3);
    view.destroy();
  });

  it('closes when the caret jumps to a LATER line past the /query', () => {
    const view = mount('above\n\n\nbelow', 7);
    type(view, '/');
    expect(panel()).not.toBeNull();
    view.dispatch({ selection: { anchor: view.state.doc.length } }); // into "below"
    expect(panel()).toBeNull();
    view.destroy();
  });

  it('typing ordinary characters while closed never opens the menu', () => {
    const view = mount('', 0);
    type(view, 'a');
    expect(panel()).toBeNull();
    view.destroy();
  });

  it('closes when the "/" itself is replaced by another character', () => {
    const view = mount('above\n\n', 7);
    type(view, '/');
    expect(panel()).not.toBeNull();
    view.dispatch({ changes: { from: 7, to: 8, insert: '#' } });
    expect(panel()).toBeNull();
    view.destroy();
  });

  it('a non-typing document change while closed does not open the menu', () => {
    const view = mount('', 0);
    view.dispatch({ changes: { from: 0, insert: '/' } }); // no input.type user event
    expect(panel()).toBeNull();
    view.destroy();
  });

  it('unrelated state effects leave the menu untouched', () => {
    const dummy = StateEffect.define<void>();
    const view = mount('', 0);
    type(view, '/');
    view.dispatch({ effects: dummy.of(undefined) });
    expect(panel()).not.toBeNull();
    view.destroy();
  });

  it('menu keys pass through when the menu is closed', () => {
    const view = mount('abc', 3);
    key(view, 'ArrowDown');
    key(view, 'Escape');
    key(view, 'Enter'); // default keymap absent here — doc untouched either way
    expect(view.state.doc.toString()).toBe('abc');
    view.destroy();
  });
});

// The pointer / touch / menu-bar entry (027 slice 4 · S4-4). The typed "/" is
// a keyboard affordance; these assert the effect leaves the editor in exactly
// the state the keystroke would have — including the "/" itself, without which
// `stillOpen` shuts the panel on the next transaction.
describe('blockInsert — openBlockInsertMenu (the non-keyboard entry)', () => {
  it('opens the menu by writing a real "/" into the document', () => {
    const view = mount('', 0);
    view.dispatch({ effects: openBlockInsertMenu.of() });
    expect(view.state.doc.toString()).toBe('/');
    expect(view.state.selection.main.head).toBe(1);
    expect(panel()).not.toBeNull();
    expect(panel()?.querySelectorAll('.au-blockinsert__row').length).toBe(3);
    view.destroy();
  });

  it('the menu SURVIVES the next transaction (the "/" is really there)', () => {
    const view = mount('prose\n\n', 7);
    view.dispatch({ effects: openBlockInsertMenu.of() });
    expect(panel()).not.toBeNull();
    // An unrelated edit elsewhere — the classic close-on-next-transaction trap.
    view.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(panel()).not.toBeNull();
    // And typing still filters in-document, exactly as after a typed "/".
    type(view, 'ca');
    const labels = Array.from(panel()?.querySelectorAll('.au-blockinsert__name') ?? []).map((n) => n.textContent);
    expect(labels).toEqual(['Callout', 'Card']);
    view.destroy();
  });

  it('splices a new line when the caret is mid-line, then commits there', () => {
    const view = mount('hello', 5);
    view.dispatch({ effects: openBlockInsertMenu.of() });
    expect(view.state.doc.toString()).toBe('hello\n/');
    expect(panel()).not.toBeNull();
    key(view, 'Enter');
    expect(view.state.doc.toString()).toBe(`hello\n${ITEMS[0]?.template ?? ''}`);
    view.destroy();
  });

  it('a caret in the middle of a paragraph takes the line END (a block is not inline)', () => {
    const view = mount('hello world', 5);
    view.dispatch({ effects: openBlockInsertMenu.of() });
    expect(view.state.doc.toString()).toBe('hello world\n/');
    expect(panel()).not.toBeNull();
    view.destroy();
  });

  it('Esc after the entry still keeps the "/" (capture-box discipline holds)', () => {
    const view = mount('', 0);
    view.dispatch({ effects: openBlockInsertMenu.of() });
    key(view, 'Escape');
    expect(panel()).toBeNull();
    expect(view.state.doc.toString()).toBe('/');
    view.destroy();
  });
});
