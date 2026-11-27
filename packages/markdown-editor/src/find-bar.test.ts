import { describe, it, expect, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { SearchQuery, openSearchPanel, getSearchQuery, setSearchQuery } from '@codemirror/search';
import { markdownEditorExtensions } from './editor-extensions';
import { countMatches, countLabel, MATCH_SCAN_CAP } from './find-bar';

const DOC = 'alpha beta gamma\n\nbeta again here\n\nfinal beta line';

const mount = (doc = DOC, anchor = 0): EditorView =>
  new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor },
      extensions: [markdownEditorExtensions({ sigils: [], mentionSources: [], onChange: () => {} })],
    }),
    parent: document.body,
  });

const query = (search: string): SearchQuery => new SearchQuery({ search, caseSensitive: false, regexp: false });

describe('countMatches', () => {
  it('counts every match in the document', () => {
    const view = mount();
    expect(countMatches(view, query('beta')).total).toBe(3);
    view.destroy();
  });

  it('reports the caret position among them', () => {
    const view = mount(DOC, 18); // just past the first match
    expect(countMatches(view, query('beta')).index).toBe(2);
    view.destroy();
  });

  it('reports index 0 when the caret sits past every match', () => {
    // Not a bug and not a failure: the caret is simply not ON a match yet, and
    // the label resolves it to the one Enter would land on.
    const view = mount(DOC, DOC.length);
    expect(countMatches(view, query('beta')).index).toBe(0);
    view.destroy();
  });

  it('is zero for an empty or invalid query rather than matching everything', () => {
    const view = mount();
    expect(countMatches(view, query('')).total).toBe(0);
    view.destroy();
  });

  it('saturates rather than walking a pathological match set', () => {
    // A single-character query on a large document would otherwise scan millions
    // of matches on every keystroke in the field.
    const view = mount('a'.repeat(MATCH_SCAN_CAP + 500));
    expect(countMatches(view, query('a')).total).toBe(MATCH_SCAN_CAP);
    view.destroy();
  });
});

describe('countLabel', () => {
  it('reads position-first, because that is what you track pressing Enter', () => {
    expect(countLabel(query('beta'), { total: 17, index: 3 })).toBe('3/17');
  });

  it('says it in words when there is nothing to count — no red, no shake', () => {
    expect(countLabel(query('zzz'), { total: 0, index: 0 })).toBe('no matches');
  });

  it('shows nothing at all for an empty query', () => {
    expect(countLabel(query(''), { total: 0, index: 0 })).toBe('');
  });

  it('resolves an off-match caret to the match Enter would land on', () => {
    expect(countLabel(query('beta'), { total: 3, index: 0 })).toBe('1/3');
  });
});

describe('the Find band', () => {
  const band = () => document.querySelector('.au-find');

  it('replaces CodeMirror’s stock panel', () => {
    const view = mount();
    openSearchPanel(view);
    expect(band()).not.toBeNull();
    // The word-buttons are gone: Enter/⇧Enter and the chevrons already do it,
    // and `all` was Replace's job wearing Find's clothes.
    expect(document.querySelector('.cm-search')).toBeNull();
    view.destroy();
  });

  it('keeps Replace behind a disclosure — most finds are reading, not editing', () => {
    const view = mount();
    openSearchPanel(view);
    const replace = document.querySelector<HTMLElement>('.au-find__row--replace');
    expect(replace?.hidden).toBe(true);
    document.querySelector<HTMLButtonElement>('.au-find__replace-toggle')!.click();
    expect(document.querySelector<HTMLElement>('.au-find__row--replace')?.hidden).toBe(false);
    view.destroy();
  });

  it('publishes the match state so the count can style itself without colour logic', () => {
    const view = mount();
    openSearchPanel(view);
    view.dispatch({ effects: setSearchQuery.of(query('beta')) });
    expect(document.querySelector<HTMLElement>('.au-find')?.dataset.matches).toBe('some');
    view.dispatch({ effects: setSearchQuery.of(query('zzzz')) });
    expect(document.querySelector<HTMLElement>('.au-find')?.dataset.matches).toBe('none');
    view.destroy();
  });

  it('disables the chevrons when there is nothing to step through', () => {
    const view = mount();
    openSearchPanel(view);
    view.dispatch({ effects: setSearchQuery.of(query('zzzz')) });
    expect(document.querySelector<HTMLButtonElement>('.au-find__nav')?.disabled).toBe(true);
    view.destroy();
  });

  it('typing in the field drives the shared search query', () => {
    const view = mount();
    openSearchPanel(view);
    const field = document.querySelector<HTMLInputElement>('.au-find__field')!;
    field.value = 'gamma';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    expect(getSearchQuery(view.state).search).toBe('gamma');
    view.destroy();
  });

  it('Escape in the field closes the band', () => {
    const view = mount();
    openSearchPanel(view);
    const field = document.querySelector<HTMLInputElement>('.au-find__field')!;
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(band()).toBeNull();
    view.destroy();
  });

  it('Enter steps a match without closing', () => {
    const view = mount();
    openSearchPanel(view);
    view.dispatch({ effects: setSearchQuery.of(query('beta')) });
    const field = document.querySelector<HTMLInputElement>('.au-find__field')!;
    const before = view.state.selection.main.from;
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(band()).not.toBeNull();
    expect(view.state.selection.main.from).not.toBe(before);
    view.destroy();
  });

  it('does not leak field keystrokes to the editor keymaps', () => {
    const view = mount();
    openSearchPanel(view);
    const field = document.querySelector<HTMLInputElement>('.au-find__field')!;
    const event = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    const stop = vi.spyOn(event, 'stopPropagation');
    field.dispatchEvent(event);
    expect(stop).toHaveBeenCalled();
    view.destroy();
  });
});

describe('findQueryReporter (013 · 4e)', () => {
  /** A view whose extensions report the live query out to `onQuery`. */
  const mountReporting = (onQuery: (q: string) => void): EditorView =>
    new EditorView({
      state: EditorState.create({
        doc: DOC,
        extensions: [
          markdownEditorExtensions({ sigils: [], mentionSources: [], onChange: () => {}, onFindQuery: onQuery }),
        ],
      }),
      parent: document.body,
    });

  it('reports the query so the host can grey out Find Next until there is one', () => {
    const onQuery = vi.fn();
    const view = mountReporting(onQuery);
    onQuery.mockClear();
    view.dispatch({ effects: setSearchQuery.of(query('beta')) });
    expect(onQuery).toHaveBeenLastCalledWith('beta');
    view.dispatch({ effects: setSearchQuery.of(query('')) });
    expect(onQuery).toHaveBeenLastCalledWith('');
    view.destroy();
  });

  it('fires only when the string CHANGES — not on every keystroke in the document', () => {
    const onQuery = vi.fn();
    const view = mountReporting(onQuery);
    view.dispatch({ effects: setSearchQuery.of(query('beta')) });
    const afterQuery = onQuery.mock.calls.length;
    // Typing in the document leaves the query alone, so the host never
    // re-renders for it.
    view.dispatch({ changes: { from: 0, insert: 'x' } });
    view.dispatch({ changes: { from: 0, insert: 'y' } });
    expect(onQuery.mock.calls.length).toBe(afterQuery);
    view.destroy();
  });

  it('is absent unless the host asks for it', () => {
    // No `onFindQuery` → no update listener at all; the extension is opt-in.
    const view = mount();
    view.dispatch({ effects: setSearchQuery.of(query('beta')) });
    expect(getSearchQuery(view.state).search).toBe('beta');
    view.destroy();
  });
});

describe('the Replace disclosure (013 · 4a)', () => {
  // Query INSIDE the view's own DOM: several views mount over this file, and a
  // document-wide selector would find an earlier band.
  const q = <T extends HTMLElement>(view: EditorView, sel: string): T => view.dom.querySelector<T>(sel)!;
  const all = <T extends HTMLElement>(view: EditorView, sel: string): T[] => [...view.dom.querySelectorAll<T>(sel)];

  it('starts CLOSED — most finds are reading, not editing', () => {
    const view = mount();
    openSearchPanel(view);
    expect(q(view, '.au-find__row--replace').hasAttribute('hidden')).toBe(true);
    expect(q(view, '.au-find__replace-toggle').getAttribute('aria-expanded')).toBe('false');
    view.destroy();
  });

  it('opens on the disclosure and closes again', () => {
    const view = mount();
    openSearchPanel(view);
    const toggle = q<HTMLButtonElement>(view, '.au-find__replace-toggle');
    toggle.click();
    expect(q(view, '.au-find__row--replace').hasAttribute('hidden')).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    toggle.click();
    expect(q(view, '.au-find__row--replace').hasAttribute('hidden')).toBe(true);
    view.destroy();
  });

  it('Replace All rewrites every match through the core command', () => {
    const view = mount();
    openSearchPanel(view);
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'beta', replace: 'BETA' })) });
    q<HTMLButtonElement>(view, '.au-find__replace-toggle').click();
    all<HTMLButtonElement>(view, '.au-find__act')[1]!.click();
    expect(view.state.doc.toString()).not.toContain('beta');
    expect(view.state.doc.toString()).toContain('BETA');
    view.destroy();
  });

  it('Esc from the Replace field closes the whole band', () => {
    const view = mount();
    openSearchPanel(view);
    q<HTMLButtonElement>(view, '.au-find__replace-toggle').click();
    const replaceField = all<HTMLInputElement>(view, '.au-find__field')[1]!;
    replaceField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(view.dom.querySelector('.au-find')).toBeNull();
    view.destroy();
  });

  it('does not leak Replace-field keystrokes to the editor keymaps', () => {
    const view = mount();
    openSearchPanel(view);
    q<HTMLButtonElement>(view, '.au-find__replace-toggle').click();
    const replaceField = all<HTMLInputElement>(view, '.au-find__field')[1]!;
    const event = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    const stop = vi.spyOn(event, 'stopPropagation');
    replaceField.dispatchEvent(event);
    expect(stop).toHaveBeenCalled();
    view.destroy();
  });

  it('the chevrons step matches, and Done closes the band', () => {
    const view = mount();
    openSearchPanel(view);
    view.dispatch({ effects: setSearchQuery.of(query('beta')) });
    const [prev, next] = all<HTMLButtonElement>(view, '.au-find__nav');
    next!.click();
    const afterNext = view.state.selection.main.from;
    expect(afterNext).toBeGreaterThan(0);
    prev!.click();
    expect(view.state.selection.main.from).not.toBe(afterNext);
    q<HTMLButtonElement>(view, '.au-find__close').click();
    expect(view.dom.querySelector('.au-find')).toBeNull();
    view.destroy();
  });
});
