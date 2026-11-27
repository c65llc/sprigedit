// The footnote peek (design 014 · 2): read and edit a note without leaving the
// sentence that references it.
//
// What these pin is the peek's DISCIPLINE, not its looks. A peek that writes
// through a stale span corrupts the foot of the document; a peek that stays
// open over an edit it no longer describes is lying about what you are editing.
// Both are silent failures, so both get a test.

import { describe, it, expect, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import {
  footnotePeek,
  openFootnotePeekEffect,
  closeFootnotePeekEffect,
  type NoteAtCaret,
  type FootnotePeekOptions,
} from './footnote-peek';

const DOC = 'Body[^north] here.\n\n[^north]: North transect only.\n';
/** Span of the note TEXT — after `[^north]: `, up to the end of the line. */
const TEXT_START = DOC.indexOf('North transect');
const TEXT_END = DOC.indexOf('.\n', TEXT_START) + 1;

const note = (over: Partial<NoteAtCaret> = {}): NoteAtCaret => ({
  label: 'north',
  ordinal: 1,
  total: 1,
  refStart: DOC.indexOf('[^north]'),
  refEnd: DOC.indexOf('[^north]') + '[^north]'.length,
  textStart: TEXT_START,
  textEnd: TEXT_END,
  text: DOC.slice(TEXT_START, TEXT_END),
  ...over,
});

/** A mounted editor with the peek wired, plus a handle on its state field. */
const mount = (opts: Partial<FootnotePeekOptions> = {}) => {
  const resolved: FootnotePeekOptions = {
    noteAt: opts.noteAt ?? ((_state, pos) => (pos >= 4 && pos <= 12 ? note() : null)),
    ...(opts.createDefinition !== undefined ? { createDefinition: opts.createDefinition } : {}),
  };
  const { extension, field } = footnotePeek(resolved);
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({ state: EditorState.create({ doc: DOC, extensions: [extension] }), parent });
  return {
    view,
    field,
    dispose: () => {
      view.destroy();
      parent.remove();
    },
  };
};

/** The peek's rendered DOM, by forcing the tooltip's `create`. */
const peekDom = (view: EditorView, field: ReturnType<typeof footnotePeek>['field']): HTMLElement => {
  const tip = view.state.field(field).tooltip;
  if (tip === null) throw new Error('peek is closed');
  return tip.create(view).dom;
};

describe('footnotePeek', () => {
  it('starts closed and opens on the effect', () => {
    const t = mount();
    expect(t.view.state.field(t.field).tooltip).toBeNull();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note()) });
    expect(t.view.state.field(t.field).tooltip).not.toBeNull();
    expect(t.view.state.field(t.field).note?.label).toBe('north');
    t.dispose();
  });

  it("shows the author's own label, never the ordinal alone", () => {
    // The projection conceals `[^north]` in the prose, so the peek is the one
    // place the file's own word stays visible. Hiding it would be renaming the
    // note behind the author's back.
    const t = mount();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note()) });
    const dom = peekDom(t.view, t.field);
    expect(dom.querySelector('.au-md-fnpeek__label')?.textContent).toBe('[^north]');
    expect(dom.querySelector('.au-md-fnpeek__count')?.textContent).toBe('1 of 1');
    expect(dom.querySelector('.au-md-fnpeek__kind')?.textContent).toBe('Note');
    t.dispose();
  });

  it('writes an edited note back over the DEFINITION span, not the reference', () => {
    const t = mount();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note()) });
    const dom = peekDom(t.view, t.field);
    const body = dom.querySelector('textarea') as HTMLTextAreaElement;
    expect(body.value).toBe('North transect only.');
    body.value = 'North transect, first light.';
    body.dispatchEvent(new Event('blur'));
    expect(t.view.state.doc.toString()).toBe('Body[^north] here.\n\n[^north]: North transect, first light.\n');
    t.dispose();
  });

  it('dispatches NOTHING when the text comes back unchanged', () => {
    // ADR 0014 exact-preservation: opening a peek and closing it must not make
    // the document dirty.
    const t = mount();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note()) });
    const dom = peekDom(t.view, t.field);
    const body = dom.querySelector('textarea') as HTMLTextAreaElement;
    const before = t.view.state.doc.toString();
    body.dispatchEvent(new Event('blur'));
    expect(t.view.state.doc.toString()).toBe(before);
    t.dispose();
  });

  it('closes when the caret leaves the reference it was opened for', () => {
    // THE staleness guard: the captured definition span is only valid while the
    // caret is still in the reference that produced it.
    const t = mount();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note()) });
    expect(t.view.state.field(t.field).tooltip).not.toBeNull();
    t.view.dispatch({ selection: { anchor: t.view.state.doc.length } });
    expect(t.view.state.field(t.field).tooltip).toBeNull();
    t.dispose();
  });

  it('closes on the close effect', () => {
    const t = mount();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note()) });
    t.view.dispatch({ effects: closeFootnotePeekEffect.of() });
    expect(t.view.state.field(t.field).tooltip).toBeNull();
    t.dispose();
  });

  describe('a reference with no note yet', () => {
    const ghost = note({ textStart: null, textEnd: null, text: '', label: 'ghost' });

    it('reads as "No note yet" and refuses to be edited', () => {
      // Present, not broken — and read-only, because there is no span to write
      // through. A writable field here would silently drop what you typed.
      const t = mount();
      t.view.dispatch({ effects: openFootnotePeekEffect.of(ghost) });
      const dom = peekDom(t.view, t.field);
      expect(dom.querySelector('.au-md-fnpeek__kind')?.textContent).toBe('No note yet');
      const body = dom.querySelector('textarea') as HTMLTextAreaElement;
      expect(body.readOnly).toBe(true);
      expect(body.placeholder).toBe('no note with this label yet');
      t.dispose();
    });

    it('offers "Write the note" only when the host wires that path', () => {
      const t = mount();
      t.view.dispatch({ effects: openFootnotePeekEffect.of(ghost) });
      // No hook: the footer still offers the jump, which no-ops rather than
      // promising an action the surface cannot perform.
      expect(peekDom(t.view, t.field).querySelector('.au-md-fnpeek__go')?.textContent).toBe('Go to note ⌘↩');
      t.dispose();

      const createDefinition = vi.fn();
      const w = mount({ createDefinition });
      w.view.dispatch({ effects: openFootnotePeekEffect.of(ghost) });
      const go = peekDom(w.view, w.field).querySelector('.au-md-fnpeek__go') as HTMLButtonElement;
      expect(go.textContent).toBe('Write the note');
      go.click();
      expect(createDefinition).toHaveBeenCalledWith(expect.anything(), 'ghost');
      w.dispose();
    });
  });

  it('⌘↩ in the field is the jump, so the keyboard never needs the button', () => {
    const t = mount();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note()) });
    const body = peekDom(t.view, t.field).querySelector('textarea') as HTMLTextAreaElement;
    body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    expect(t.view.state.selection.main.head).toBe(TEXT_START);
    t.dispose();
  });

  it('plain Enter is a newline in a note, not a jump', () => {
    const t = mount();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note()) });
    const body = peekDom(t.view, t.field).querySelector('textarea') as HTMLTextAreaElement;
    body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(t.view.state.field(t.field).tooltip).not.toBeNull();
    t.dispose();
  });

  it('a mousedown on bare chrome does not blur the field out from under you', () => {
    // Without the guard the peek hides before the textarea can react, and an
    // edit in progress is lost to a click on the panel's own padding.
    const t = mount();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note()) });
    const dom = peekDom(t.view, t.field);
    const onChrome = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    dom.dispatchEvent(onChrome);
    expect(onChrome.defaultPrevented).toBe(true);
    // …while the field itself keeps its own behaviour.
    const body = dom.querySelector('textarea') as HTMLTextAreaElement;
    const onField = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    body.dispatchEvent(onField);
    expect(onField.defaultPrevented).toBe(false);
    t.dispose();
  });

  it('a reference with no note cannot be written through, even via blur', () => {
    const t = mount();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note({ textStart: null, textEnd: null, text: '' })) });
    const body = peekDom(t.view, t.field).querySelector('textarea') as HTMLTextAreaElement;
    body.value = 'typed anyway';
    body.dispatchEvent(new Event('blur'));
    expect(t.view.state.doc.toString()).toBe(DOC);
    t.dispose();
  });

  it('stays open while the caret is still in the SAME reference', () => {
    // The guard closes on a STALE span, not on any movement at all — otherwise
    // the panel would dismiss itself as you worked in it.
    const t = mount();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note()) });
    t.view.dispatch({ selection: { anchor: 6 } });
    expect(t.view.state.field(t.field).tooltip).not.toBeNull();
    t.dispose();
  });

  it('Go to note moves the caret to the note and closes', () => {
    const t = mount();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note()) });
    const go = peekDom(t.view, t.field).querySelector('.au-md-fnpeek__go') as HTMLButtonElement;
    go.click();
    expect(t.view.state.selection.main.head).toBe(TEXT_START);
    expect(t.view.state.field(t.field).tooltip).toBeNull();
    t.dispose();
  });

  it('Esc in the field closes without writing', () => {
    const t = mount();
    t.view.dispatch({ effects: openFootnotePeekEffect.of(note()) });
    const dom = peekDom(t.view, t.field);
    const body = dom.querySelector('textarea') as HTMLTextAreaElement;
    body.value = 'discarded';
    body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(t.view.state.field(t.field).tooltip).toBeNull();
    expect(t.view.state.doc.toString()).toBe(DOC);
    t.dispose();
  });
});
