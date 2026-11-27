// The source-mode line-number gutter reaches the SCREEN on the web — #816's
// fourth home, beside macOS's AppKit band, Android's Compose one and iOS's
// viewport-tracked UIKit one.
//
// ## Why this suite exists
// Design pass 033 found no web surface mounting CodeMirror's `lineNumbers()`.
// The row now rules the band ON by default and easy to switch off on every
// home (#2929), so the switch is asserted here in both positions.
//
// What the assertions pin is the part a reader can see and the part that could
// silently regress: that the gutter exists in Source and ONLY in Source, that
// it numbers document lines rather than visual rows, and that it renumbers as
// the document changes. The mounting is one line of production code; the risk
// is that a later mode refactor moves that line somewhere Visual can reach.
import { describe, it, expect } from 'vitest';
import { EditorView } from '@codemirror/view';
import { markdownEditorExtensions, reconfigureEditorMode, type EditorMode } from './editor-extensions';
import type { RichModeOptions } from './rich-mode';

/**
 * The smallest Rich mode that mounts: one block for the whole document, an
 * identity projection, and an escaping renderer. Rich needs real options to
 * install at all — `editorModeExtension` falls back to Source without them —
 * so a test asserting Rich has NO gutter has to supply them or it asserts
 * nothing.
 */
const richOptions: RichModeOptions = {
  segment: (source: string) => [{ start: 0, end: source.length, kind: 'paragraph' as const }],
  renderBlock: (source: string) => source,
  richProjection: (blockSource: string) => ({
    text: blockSource,
    affordance: 'none' as const,
    runs: [{ start: 0, end: blockSource.length, kind: 'copied' as const, class: 'plain' as const }],
  }),
};

const mount = (
  doc: string,
  mode: EditorMode = 'source',
  lineNumbers?: boolean,
): { view: EditorView; container: HTMLElement } => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const view = new EditorView({
    doc,
    extensions: markdownEditorExtensions({
      mode,
      sigils: [],
      mentionSources: [],
      rich: richOptions,
      ...(lineNumbers !== undefined ? { lineNumbers } : {}),
      onChange: () => {},
    }),
    parent: container,
  });
  return { view, container };
};

/**
 * The numbers the gutter actually drew, in order.
 *
 * CodeMirror keeps a hidden SPACER element in the gutter to measure its width —
 * it holds a `9` (the widest digit) and is inline-styled out of sight. Filtering
 * on empty text does not remove it, so the filter is on the hiding itself.
 */
const numbers = (c: HTMLElement): string[] =>
  Array.from(c.querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement'))
    .filter((el) => !(el.getAttribute('style') ?? '').includes('hidden'))
    .map((el) => el.textContent?.trim() ?? '');

describe('the source-mode line-number gutter (#816, ruled by 033)', () => {
  it('numbers every line of the document', () => {
    const { view, container } = mount('one\ntwo\nthree');
    try {
      expect(numbers(container)).toEqual(['1', '2', '3']);
    } finally {
      view.destroy();
    }
  });

  it('draws by default — a host that states nothing keeps the band', () => {
    // Drafts and Wiki mount MarkdownEditor with no line-number setting; the
    // row's default is ON (#2929), so absent must mean drawn.
    const { view, container } = mount('a\nb');
    try {
      expect(container.querySelector('.cm-lineNumbers')).not.toBeNull();
    } finally {
      view.destroy();
    }
  });

  it('is ABSENT in Source when the reader switches it off (#2929)', () => {
    const { view, container } = mount('a\nb', 'source', false);
    try {
      expect(container.querySelector('.cm-lineNumbers')).toBeNull();
      expect(container.querySelector('.cm-gutters')).toBeNull();
    } finally {
      view.destroy();
    }
  });

  it('follows the switch on the live view without a remount', () => {
    const { view, container } = mount('one\ntwo');
    try {
      view.dispatch({ effects: reconfigureEditorMode('source', undefined, richOptions, 'full', false) });
      expect(container.querySelector('.cm-lineNumbers')).toBeNull();
      view.dispatch({ effects: reconfigureEditorMode('source', undefined, richOptions, 'full', true) });
      expect(numbers(container)).toEqual(['1', '2']);
    } finally {
      view.destroy();
    }
  });

  it('drops the inset floor in EVERY mode when off, so ⌘E does not move the text', () => {
    // `--gutter-band-w` is what the column's `max(--page-inset-x, …)` reads in
    // both modes. Off, it is an explicit 0px — removed, the CSS would fall back
    // to the 44px floor and keep making room for a band that is not there.
    const { view } = mount('one\ntwo', 'rich', false);
    try {
      expect(view.dom.style.getPropertyValue('--gutter-band-w')).toBe('0px');
      view.dispatch({ effects: reconfigureEditorMode('source', undefined, richOptions, 'full', false) });
      expect(view.dom.style.getPropertyValue('--gutter-band-w')).toBe('0px');
      view.dispatch({ effects: reconfigureEditorMode('source', undefined, richOptions, 'full', true) });
      expect(view.dom.style.getPropertyValue('--gutter-band-w')).not.toBe('0px');
    } finally {
      view.destroy();
    }
  });

  it('gives a wrapped paragraph ONE number, on its first row', () => {
    // The rule all four implementations state in their own words. CodeMirror
    // numbers document lines, so a paragraph that soft-wraps over three visual
    // rows still contributes exactly one gutter entry — which is what makes
    // this the same instrument as the native bands rather than a lookalike.
    const long = 'x'.repeat(400);
    const { view, container } = mount(`${long}\nsecond`);
    try {
      expect(numbers(container)).toEqual(['1', '2']);
    } finally {
      view.destroy();
    }
  });

  it('renumbers when a line is inserted above', () => {
    const { view, container } = mount('one\ntwo');
    try {
      view.dispatch({ changes: { from: 0, insert: 'zero\n' } });
      expect(numbers(container)).toEqual(['1', '2', '3']);
    } finally {
      view.destroy();
    }
  });

  it('is ABSENT in Rich mode, where storage lines are not source lines', () => {
    // Structural rather than a check: the gutter is returned from the source
    // branch of `editorModeExtension`, so a projection mode never installs it.
    // A number beside a projected line would name a line that is not there.
    const { view, container } = mount('one\ntwo', 'rich');
    try {
      expect(container.querySelector('.cm-lineNumbers')).toBeNull();
    } finally {
      view.destroy();
    }
  });

  it('leaves when the reader switches to Rich, and comes back with Source', () => {
    // The mode lives in a compartment the wrapper reconfigures in place, so the
    // gutter has to survive a round trip rather than only a first mount.
    const { view, container } = mount('one\ntwo');
    try {
      expect(container.querySelector('.cm-lineNumbers')).not.toBeNull();
      view.dispatch({ effects: reconfigureEditorMode('rich', undefined, richOptions) });
      expect(container.querySelector('.cm-lineNumbers')).toBeNull();
      view.dispatch({ effects: reconfigureEditorMode('source', undefined, richOptions) });
      expect(numbers(container)).toEqual(['1', '2']);
    } finally {
      view.destroy();
    }
  });
});
