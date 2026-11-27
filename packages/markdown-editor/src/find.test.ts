// Find-in-document (⌘F) wiring. The panel itself is CodeMirror's; what is ours
// — and what these cover — is that it is INSTALLED, docked at the top, reachable
// by ⌘F, and that adding its keymap did not steal Escape from the host's
// focus-mode exit. That ⌘F is also the key the host ADVERTISES is checked where
// the advertised registry lives (`@amicus/ui`'s keymap-binding.test.ts).
import { describe, it, expect } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { searchPanelOpen, openSearchPanel } from '@codemirror/search';
import { markdownEditorExtensions } from './editor-extensions';

const mount = (doc: string): EditorView =>
  new EditorView({
    state: EditorState.create({
      doc,
      extensions: [markdownEditorExtensions({ sigils: [], mentionSources: [], onChange: () => {} })],
    }),
    parent: document.body,
  });

const press = (view: EditorView, key: string, mods: KeyboardEventInit = {}): boolean =>
  runScopeHandlers(view, new KeyboardEvent('keydown', { key, ...mods }), 'editor');

describe('find-in-document (⌘F)', () => {
  it('is closed until asked for', () => {
    const view = mount('alpha beta');
    expect(searchPanelOpen(view.state)).toBe(false);
    view.destroy();
  });

  it('opens on the advertised Mod-f shortcut', () => {
    const view = mount('alpha beta gamma');
    expect(press(view, 'f', { ctrlKey: true })).toBe(true);
    expect(searchPanelOpen(view.state)).toBe(true);
    view.destroy();
  });

  it('docks the band at the TOP, clear of the mobile keyboard and block toolbar', () => {
    const view = mount('alpha beta');
    openSearchPanel(view);
    // CM6 renders top-docked panels into `.cm-panels-top`; a bottom dock would
    // land in `.cm-panels-bottom` and collide with the on-screen keyboard.
    // (`.au-find` is our band — CodeMirror's stock `.cm-search` is replaced.)
    expect(view.dom.querySelector('.cm-panels-top .au-find')).not.toBeNull();
    expect(view.dom.querySelector('.cm-panels-bottom .au-find')).toBeNull();
    view.destroy();
  });

  it('closes on Escape while open', () => {
    const view = mount('alpha beta');
    openSearchPanel(view);
    expect(searchPanelOpen(view.state)).toBe(true);
    press(view, 'Escape');
    expect(searchPanelOpen(view.state)).toBe(false);
    view.destroy();
  });

  it('leaves Escape alone when no panel is open, so focus-mode exit still fires', () => {
    // The regression this guards: `searchKeymap` binds Escape. If it claimed the
    // key unconditionally, ⌃⌘F focus mode would become inescapable — the host's
    // window-level Esc listener would never see the event.
    const view = mount('alpha beta');
    expect(searchPanelOpen(view.state)).toBe(false);
    expect(press(view, 'Escape')).toBe(false);
    view.destroy();
  });
});
