// The Find band (design 013 · prompt 4) — a custom CodeMirror search panel.
//
// "Find is a band of chrome, not a box that floats over the words." CodeMirror's
// stock panel is a row of word-buttons (`next` / `previous` / `all`) plus an
// always-present Replace row. This replaces it wholesale:
//
//   * the count, in Geist Mono, reading `3/17` — POSITION first, because that is
//     what you track as you press Enter. It is the only number on the bar;
//   * two chevrons instead of `next` / `previous`, which Enter and ⇧Enter
//     already do;
//   * Replace behind a disclosure — most finds are reading, not editing — and
//     remembered per session, not forever, because the default posture is
//     reading;
//   * no `all`: that was Replace's job wearing Find's clothes.
//
// Case and regex deliberately stay OFF the bar (they live in the field's context
// menu): a bar that fits on one line is the point.

import { EditorView, type Panel } from '@codemirror/view';
import type { Extension } from '@codemirror/state';
import {
  getSearchQuery,
  setSearchQuery,
  findNext,
  findPrevious,
  closeSearchPanel,
  replaceNext,
  replaceAll,
  SearchQuery,
} from '@codemirror/search';

/** Where the caret sits among the matches, and how many there are. */
export interface MatchCount {
  readonly total: number;
  /** 1-based position of the current match, or 0 when the caret is before any. */
  readonly index: number;
}

/**
 * Scanning every match is O(document), and this runs on each keystroke in the
 * field. Real documents in a single-file editor are small, but a pathological
 * query (`.` under regex) on a large file would still walk millions of matches,
 * so the count saturates rather than blocking the UI.
 */
export const MATCH_SCAN_CAP = 5000;

/** Count matches and locate the caret among them. Pure over the state. */
export const countMatches = (view: EditorView, query: SearchQuery): MatchCount => {
  if (!query.valid) return { total: 0, index: 0 };
  const { state } = view;
  const head = state.selection.main.from;
  let total = 0;
  let index = 0;
  const cursor = query.getCursor(state);
  for (let next = cursor.next(); !next.done; next = cursor.next()) {
    total += 1;
    // The "current" match is the first one at or after the selection start —
    // which is where `findNext` has just left the caret.
    if (index === 0 && next.value.from >= head) index = total;
    if (total >= MATCH_SCAN_CAP) break;
  }
  return { total, index };
};

/** The bar's count text. Says the state in words when there is nothing to count. */
export const countLabel = (query: SearchQuery, count: MatchCount): string => {
  if (query.search === '') return '';
  if (count.total === 0) return 'no matches';
  return `${count.index === 0 ? 1 : count.index}/${count.total}`;
};

const CHEVRON_PREV = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>';
const CHEVRON_NEXT = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>';

const button = (doc: Document, cls: string, label: string, svg?: string): HTMLButtonElement => {
  const el = doc.createElement('button');
  el.type = 'button';
  el.className = cls;
  el.setAttribute('aria-label', label);
  if (svg === undefined) el.textContent = label;
  // audited-sink: `svg` is a module-private constant, never user input.
  else el.innerHTML = svg;
  return el;
};

/**
 * Build the Find band for a view. Returned to CodeMirror as its search panel, so
 * it inherits the panel machinery that PUSHES the document rather than covering
 * it — a find that hides what you are finding is broken.
 */
export const createFindPanel = (view: EditorView): Panel => {
  const doc = view.dom.ownerDocument;
  const dom = doc.createElement('div');
  dom.className = 'au-find';
  dom.setAttribute('role', 'search');

  const row = doc.createElement('div');
  row.className = 'au-find__row';

  const field = doc.createElement('input');
  field.type = 'text';
  field.name = 'search'; // CodeMirror's own key handling looks for this name
  field.className = 'au-find__field';
  field.placeholder = 'Find in document';
  field.setAttribute('aria-label', 'Find in document');
  field.spellcheck = false;
  field.autocomplete = 'off';

  const count = doc.createElement('span');
  count.className = 'au-find__count';
  count.setAttribute('aria-live', 'polite');

  const prev = button(doc, 'au-find__nav', 'Previous match', CHEVRON_PREV);
  const next = button(doc, 'au-find__nav', 'Next match', CHEVRON_NEXT);
  const toggle = button(doc, 'au-find__replace-toggle', 'Replace');
  const close = button(doc, 'au-find__close', 'Done');

  row.append(field, count, prev, next, toggle, close);

  // The Replace row is a SECOND row inside the same band — not a second band.
  const replaceRow = doc.createElement('div');
  replaceRow.className = 'au-find__row au-find__row--replace';
  replaceRow.hidden = true;
  const replaceField = doc.createElement('input');
  replaceField.type = 'text';
  replaceField.className = 'au-find__field';
  replaceField.placeholder = 'Replace with…';
  replaceField.setAttribute('aria-label', 'Replace with');
  replaceField.spellcheck = false;
  replaceField.autocomplete = 'off';
  const replaceOne = button(doc, 'au-find__act', 'Replace');
  const replaceEvery = button(doc, 'au-find__act', 'All');
  replaceRow.append(replaceField, replaceOne, replaceEvery);

  dom.append(row, replaceRow);

  const commit = (): void => {
    view.dispatch({
      effects: setSearchQuery.of(
        new SearchQuery({ search: field.value, replace: replaceField.value, caseSensitive: false, regexp: false }),
      ),
    });
  };

  const showReplace = (on: boolean): void => {
    replaceRow.hidden = !on;
    toggle.setAttribute('aria-expanded', String(on));
    dom.dataset.replace = on ? 'open' : 'closed';
  };
  showReplace(false);

  field.addEventListener('input', commit);
  replaceField.addEventListener('input', commit);
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      // ⇧Enter walks backwards — the chevrons say the same thing in 28px.
      (event.shiftKey ? findPrevious : findNext)(view);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeSearchPanel(view);
      view.focus();
    }
    event.stopPropagation();
  });
  replaceField.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeSearchPanel(view);
      view.focus();
    }
    event.stopPropagation();
  });

  prev.addEventListener('click', () => findPrevious(view));
  next.addEventListener('click', () => findNext(view));
  toggle.addEventListener('click', () => {
    // `hidden` is `boolean | 'until-found'` in the modern DOM lib, so coerce
    // rather than pass it straight through.
    const opening = Boolean(replaceRow.hidden);
    showReplace(opening);
    if (opening) replaceField.focus();
  });
  close.addEventListener('click', () => {
    closeSearchPanel(view);
    view.focus();
  });
  replaceOne.addEventListener('click', () => replaceNext(view));
  replaceEvery.addEventListener('click', () => replaceAll(view));

  const sync = (): void => {
    const query = getSearchQuery(view.state);
    if (field.value !== query.search) field.value = query.search;
    const matches = countMatches(view, query);
    count.textContent = countLabel(query, matches);
    dom.dataset.matches = query.search === '' ? 'empty' : matches.total === 0 ? 'none' : 'some';
    const idle = query.search === '' || matches.total === 0;
    // Chevrons grey out with nothing to step through — the same discipline as
    // the Edit menu's disabled Find Next / Previous: a control that would fail
    // silently says so instead.
    prev.disabled = idle;
    next.disabled = idle;
  };

  return {
    dom,
    top: true,
    mount: () => {
      sync();
      field.focus();
      field.select();
    },
    update: (update) => {
      if (update.docChanged || update.selectionSet || update.transactions.length > 0) sync();
    },
  };
};

/**
 * Reports the live Find query out to the host on every change (013 · 4e).
 *
 * The query lives in CodeMirror's search state, so a host that wants to grey
 * out "Find Next" until there is something to step through cannot mirror it —
 * it has to be told. Fires only when the string actually changes, so a host
 * that drops it into React state does not re-render on every keystroke in the
 * document.
 */
export const findQueryReporter = (onQuery: (query: string) => void): Extension => {
  let last: string | null = null;
  return EditorView.updateListener.of((update) => {
    const query = getSearchQuery(update.state).search;
    if (query === last) return;
    last = query;
    onQuery(query);
  });
};
