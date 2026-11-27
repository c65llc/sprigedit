// The footnote peek (design 014 · 2) — the reason to take footnotes on at all.
//
// Rendering a superscript is cosmetic. What a writer actually needs is to READ
// a note without leaving the sentence, and to WRITE one without travelling to
// the foot of the file. Both happen here, in the third use of the one 320px
// popover family Edit already teaches: link, formula, note.
//
// It is also the answer to "Visual mode never reveals source". A footnote's
// definition lives hundreds of lines away; there is no honest place to show it
// in the line, so it gets a designed affordance instead — never a fallback to
// raw markdown.
//
// ## What it may rewrite (ADR 0014)
//
// Editing a note in the peek rewrites **that definition's own text span** and
// nothing else. The author's labels are never renumbered (`[^method]` stays
// `[^method]`), definition order is never sorted, and a duplicate or orphan the
// author left in place stays exactly where it is. Ordinals are a projection;
// the file has no numbers in it.

import { EditorView, showTooltip, type Tooltip, type TooltipView } from '@codemirror/view';
import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Extension, StateField as StateFieldType } from '@codemirror/state';
import './footnote-peek.css';

/** A footnote reference the caret is in, resolved against the document. */
export interface NoteAtCaret {
  /** The author's own label, without `[^` and `]`. Shown, never renumbered. */
  readonly label: string;
  /** The ordinal a reader sees — this note's place in document order. */
  readonly ordinal: number;
  /** How many notes the document has, for the peek's `n of m`. */
  readonly total: number;
  /** The reference token's span, so a stale peek can be detected. */
  readonly refStart: number;
  readonly refEnd: number;
  /** The definition's TEXT span — the only span an edit here may rewrite.
   *  `null` when no definition carries this label yet. */
  readonly textStart: number | null;
  readonly textEnd: number | null;
  /** The note's current text, or `''` when there is no definition. */
  readonly text: string;
}

/** Open the peek for an already-resolved reference (rich mode's click path). */
const openPeek = StateEffect.define<NoteAtCaret>();
/** Close it — Esc, commit, or the caret leaving the reference. */
const closePeek = StateEffect.define<void>();

export interface PeekState {
  readonly tooltip: Tooltip | null;
  readonly note: NoteAtCaret | null;
}

export interface FootnotePeekOptions {
  /** The footnote reference containing `pos`, or null. Pure over `state`. */
  readonly noteAt: (state: EditorState, pos: number) => NoteAtCaret | null;
  /** Write a note that has a reference but no definition yet, and return its
   *  new text span. Omit and the peek offers to read only. */
  readonly createDefinition?: (view: EditorView, label: string) => void;
}

const CLOSED: PeekState = { tooltip: null, note: null };

/**
 * Commit edited note text over the definition's own span. Dispatches nothing
 * when the text is unchanged (ADR 0014 exact-preservation), and never moves the
 * caret out of the sentence — the whole point of a peek is that you did not
 * leave.
 */
const commitNote = (view: EditorView, note: NoteAtCaret, next: string): void => {
  if (note.textStart === null || note.textEnd === null) return;
  if (next !== note.text) {
    view.dispatch({
      changes: { from: note.textStart, to: note.textEnd, insert: next },
      userEvent: 'input.footnote',
    });
  }
};

/** The peek's DOM: the author's label in the header, the note as an editable
 *  field, and the deliberate second gesture in the footer. */
const buildPeek = (view: EditorView, note: NoteAtCaret, opts: FootnotePeekOptions): TooltipView => {
  const dom = document.createElement('div');
  dom.className = 'au-md-fnpeek';

  const head = document.createElement('div');
  head.className = 'au-md-fnpeek__head';
  const kind = document.createElement('span');
  kind.className = 'au-md-fnpeek__kind';
  kind.textContent = note.textStart === null ? 'No note yet' : 'Note';
  const label = document.createElement('span');
  label.className = 'au-md-fnpeek__label';
  // The author's label is the FIRST thing the peek shows: the projection
  // conceals it in the prose, so this is where the file's own word stays
  // visible. A tool that hid it would be renaming the note behind their back.
  label.textContent = `[^${note.label}]`;
  const count = document.createElement('span');
  count.className = 'au-md-fnpeek__count';
  count.textContent = `${String(note.ordinal)} of ${String(note.total)}`;
  head.append(kind, label, count);

  const body = document.createElement('textarea');
  body.className = 'au-md-fnpeek__body';
  body.rows = 3;
  body.spellcheck = true;
  body.value = note.text;
  body.setAttribute('aria-label', `Note ${note.label}`);
  body.readOnly = note.textStart === null;
  body.placeholder = note.textStart === null ? 'no note with this label yet' : '';

  const foot = document.createElement('div');
  foot.className = 'au-md-fnpeek__foot';
  const go = document.createElement('button');
  go.type = 'button';
  go.className = 'au-md-fnpeek__go';
  if (note.textStart === null && opts.createDefinition !== undefined) {
    go.textContent = 'Write the note';
    go.addEventListener('click', () => opts.createDefinition?.(view, note.label));
  } else {
    // Jumping is the SECOND gesture, never the first: the reader's place costs
    // more than the trip.
    go.textContent = 'Go to note ⌘↩';
    go.addEventListener('click', () => {
      if (note.textStart === null) return;
      view.dispatch({ selection: { anchor: note.textStart }, scrollIntoView: true });
      view.dispatch({ effects: closePeek.of() });
      view.focus();
    });
  }
  const esc = document.createElement('span');
  esc.className = 'au-md-fnpeek__esc';
  esc.textContent = 'Esc';
  foot.append(go, esc);

  // A mousedown on bare chrome must not blur-hide the peek before the field
  // reacts; the textarea and the buttons keep their default behaviour.
  dom.addEventListener('mousedown', (event) => {
    const target = event.target;
    if (target === body || target === go) return;
    event.preventDefault();
  });

  body.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      view.dispatch({ effects: closePeek.of() });
      view.focus();
      return;
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      go.click();
    }
  });
  body.addEventListener('blur', () => commitNote(view, note, body.value));

  dom.append(head, body, foot);
  return {
    dom,
    mount: () => {
      if (!body.readOnly) body.focus();
    },
  };
};

const openFor = (note: NoteAtCaret, opts: FootnotePeekOptions): PeekState => ({
  note,
  tooltip: {
    pos: note.refStart,
    above: false,
    arrow: false,
    create: (view) => buildPeek(view, note, opts),
  },
});

/**
 * The footnote peek extension. Opens on the {@link openFootnotePeekEffect}
 * effect (rich mode's click-a-reference path), closes on Esc, on commit, and
 * whenever an edit or a selection move leaves the reference it was opened for.
 */
export const footnotePeek = (opts: FootnotePeekOptions): { extension: Extension; field: StateFieldType<PeekState> } => {
  const field = StateField.define<PeekState>({
    create: () => CLOSED,
    update(value, tr) {
      let next = value;
      for (const effect of tr.effects) {
        if (effect.is(closePeek)) next = CLOSED;
        else if (effect.is(openPeek)) next = openFor(effect.value, opts);
      }
      if (next === value && next.note !== null && (tr.docChanged || tr.selection)) {
        // The captured definition span is stale the moment the document moves
        // under it, so re-resolve rather than write through a guess.
        const still = opts.noteAt(tr.state, tr.state.selection.main.head);
        if (still === null || still.refStart !== next.note.refStart) next = CLOSED;
      }
      return next;
    },
    provide: (f) => showTooltip.from(f, (v) => v.tooltip),
  });
  return { extension: field, field };
};

/** Open the peek for a resolved reference (rich mode drives this on a click). */
export const openFootnotePeekEffect = openPeek;
/** Close the peek. */
export const closeFootnotePeekEffect = closePeek;
