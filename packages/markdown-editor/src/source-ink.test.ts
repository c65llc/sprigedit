import { describe, it, expect, afterEach } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { forceParsing, syntaxTree } from '@codemirror/language';
import { sourceInkTable } from '@sprigedit/editor';
import {
  CORE_SOURCE_INK,
  INK_TOKEN_VAR,
  SOURCE_INK,
  WASH_TOKEN_VAR,
  SOURCE_ROLES,
  sourceInkThemeSpec,
  sourceRoleClass,
  type SourceRole,
} from './source-ink';
import { markdownEditorExtensions, reconfigureEditorMode } from './editor-extensions';
import type { RichModeOptions } from './rich-mode';

// Source ink (design 036 · R18). Source mode tints each role off the
// `--label-*` family at one of two intensities, FULL (default) or QUIET, chosen
// by a reader setting; weight survives on headings and strong in both. The
// table is the web's twin of Android's `styleFor` (031 · 6b) — one vocabulary,
// five homes — so these tests read the TABLE, then the theme built from it,
// then the DOM to prove the table is what Source mode paints.

const TOKEN = /^var\(--[a-z0-9-]+\)$/;

describe('SOURCE_INK — the role table', () => {
  it('is total over the roles, at both intensities', () => {
    for (const role of SOURCE_ROLES) {
      const entry = SOURCE_INK[role];
      expect(entry, role).toBeDefined();
      expect(entry.full, `${role} full`).toBeDefined();
      expect(entry.quiet, `${role} quiet`).toBeDefined();
    }
  });

  it('never carries a literal — every colour is a Daylight token', () => {
    for (const role of SOURCE_ROLES) {
      for (const intensity of ['full', 'quiet'] as const) {
        const ink = SOURCE_INK[role][intensity];
        expect(ink.color, `${role} ${intensity}`).toMatch(TOKEN);
        if (ink.background !== undefined) expect(ink.background, `${role} ${intensity} bg`).toMatch(TOKEN);
      }
    }
  });

  it('FULL tints the roles off the --label-* family, as Android does', () => {
    const full = (role: SourceRole) => SOURCE_INK[role].full;
    expect(full('bold')).toMatchObject({ color: 'var(--label-amber)', fontWeight: '700' });
    expect(full('italic')).toMatchObject({ color: 'var(--label-amber)', fontStyle: 'italic' });
    expect(full('code').color).toBe('var(--label-teal)');
    expect(full('quoteMark').color).toBe('var(--label-moss)');
    expect(full('listMarker')).toMatchObject({ color: 'var(--label-moss)', fontWeight: '700' });
    expect(full('linkUrl').color).toBe('var(--label-slate)');
    expect(full('tableDelimiter').color).toBe('var(--label-slate)');
    expect(full('superscript').color).toBe('var(--label-plum)');
    expect(full('footnote').color).toBe('var(--label-plum)');
    expect(full('frontmatterKey').color).toBe('var(--label-clay)');
    expect(full('math').color).toBe('var(--label-blue)');
    // The accent as TEXT (022 · 1f), never the fill.
    expect(full('headingMarker').color).toBe('var(--accent-ink)');
    expect(full('linkLabel').color).toBe('var(--link)');
  });

  it('QUIET keeps markers receding while prose stays plain', () => {
    const quiet = (role: SourceRole) => SOURCE_INK[role].quiet;
    for (const role of [
      'headingMarker',
      'quoteMark',
      'listMarker',
      'fenceDelimiter',
      'rule',
      'tableDelimiter',
      'marker',
    ] as const) {
      expect(quiet(role).color, role).toBe('var(--ink-faint)');
    }
    for (const role of [
      'headingText',
      'bold',
      'italic',
      'strike',
      'quoteText',
      'superscript',
      'footnote',
      'math',
    ] as const) {
      expect(quiet(role).color, role).toBe('var(--ink)');
    }
    // Structure a reader still needs to FIND stays legible.
    expect(quiet('linkLabel').color).toBe('var(--accent-ink)');
    expect(quiet('linkUrl').color).toBe('var(--accent-ink)');
  });

  it('keeps weight on headings and strong at BOTH intensities', () => {
    for (const intensity of ['full', 'quiet'] as const) {
      expect(SOURCE_INK.headingText[intensity].fontWeight, `headingText ${intensity}`).toBe('600');
      expect(SOURCE_INK.bold[intensity].fontWeight, `bold ${intensity}`).toBe('700');
    }
  });
});

// 031 · slice 4: "Bold and italic are distinguishable from body text by colour,
// not only by weight and slope" — from BODY, not from each other (#2816).
describe('bold and italic differ from body by colour at FULL', () => {
  it('in the table', () => {
    const body = SOURCE_INK.body.full.color;
    expect(SOURCE_INK.bold.full.color).not.toBe(body);
    expect(SOURCE_INK.italic.full.color).not.toBe(body);
  });
});

// 036 · R18: "the role → hue mapping lives once". The web paints from the
// core's table written out to a committed file (the core boots
// asynchronously; the table must not). This snapshot IS that file: the core's
// `sourceInkTable()`, verbatim, so the file is generated, never authored, and
// a core cell change fails here until `vitest run -u` rewrites it (#2816).
describe('CORE_SOURCE_INK — the core table, generated', () => {
  const normalise = (value: unknown): unknown =>
    JSON.parse(JSON.stringify(value, (_key, v: unknown) => (v === null ? undefined : v)));

  it('is the core table, written out verbatim', async () => {
    const table = sourceInkTable();
    expect(table, 'the editor core is initialised in tests/setup.ts').not.toBeNull();
    await expect(`${JSON.stringify(normalise(table), null, 2)}\n`).toMatchFileSnapshot(
      './source-ink-table.generated.json',
    );
  });

  it('covers every role, and every ink and wash resolves to a web token', () => {
    expect(Object.keys(CORE_SOURCE_INK).sort()).toEqual([...SOURCE_ROLES].sort());
    for (const role of SOURCE_ROLES) {
      for (const intensity of ['full', 'quiet'] as const) {
        const cell = CORE_SOURCE_INK[role][intensity];
        expect(INK_TOKEN_VAR[cell.ink], `${role} ${intensity} ink ${cell.ink}`).toBeDefined();
        if (cell.wash !== undefined) {
          expect(WASH_TOKEN_VAR[cell.wash], `${role} ${intensity} wash ${cell.wash}`).toBeDefined();
        }
      }
    }
  });
});

describe('sourceInkThemeSpec — the class → style map', () => {
  it('names every tagged role with a stable class and paints it from the table', () => {
    const full = sourceInkThemeSpec('full');
    const quiet = sourceInkThemeSpec('quiet');
    expect(sourceRoleClass('quoteMark')).toBe('cm-src-quote-mark');
    expect(full['& .cm-src-quote-mark']).toEqual({ color: 'var(--label-moss)' });
    expect(full['& .cm-src-bold']).toEqual({ color: 'var(--label-amber)', fontWeight: '700' });
    expect(quiet['& .cm-src-bold']).toEqual({ color: 'var(--ink)', fontWeight: '700' });
    expect(full['& .cm-src-strike']).toEqual({ color: 'var(--ink-faint)', textDecoration: 'line-through' });
    // Roles the tree cannot name have no rule to paint — and no orphan class.
    expect(full['& .cm-src-footnote']).toBeUndefined();
    for (const rules of [full, quiet]) {
      for (const [selector, rule] of Object.entries(rules)) {
        expect(selector).toMatch(/^& \.cm-src-[a-z-]+$/);
        expect(rule['color']).toMatch(TOKEN);
      }
    }
  });
});

describe('Source mode paints the table', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  const mount = (doc: string, sourceHighlighting: 'full' | 'quiet'): EditorView => {
    const view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: markdownEditorExtensions({
          sigils: [],
          mentionSources: [],
          onChange: () => undefined,
          mode: 'source',
          sourceHighlighting,
        }),
      }),
      parent: document.body,
    });
    // The highlighter paints off the tree in the STATE, and the initial parse
    // is time-sliced (20 ms): on a busy CI worker it stops after a line or
    // two, and the rest arrives on an idle callback after the assertions.
    // `ensureSyntaxTree` alone advances the parse WITHOUT dispatching it, so
    // the DOM kept the partial tree's decorations; `forceParsing` dispatches,
    // and the highlighter repaints from the whole tree (#3006).
    if (!forceParsing(view, view.state.doc.length, 5_000)) {
      view.destroy();
      throw new Error('The Source ink fixture did not finish syntax parsing');
    }
    return view;
  };

  const spanWithText = (view: EditorView, text: string): HTMLElement | null => {
    for (const el of Array.from(view.contentDOM.querySelectorAll('span'))) {
      if (el.textContent === text) return el;
    }
    return null;
  };

  // What the view held when a role went missing. The one CI failure (#3006)
  // left only `undefined` behind, and its log has expired.
  const painted = (view: EditorView): string =>
    `tree ${syntaxTree(view.state).length}/${view.state.doc.length}: ${view.contentDOM.innerHTML}`;

  it('tells a heading marker from a quote marker from an emphasis marker', () => {
    const view = mount('# Heading\n\n> quoted\n\n**bold** and *it*', 'full');
    expect(spanWithText(view, '#')?.classList.contains('cm-src-heading-marker'), painted(view)).toBe(true);
    expect(spanWithText(view, '>')?.classList.contains('cm-src-quote-mark'), painted(view)).toBe(true);
    expect(spanWithText(view, '**')?.classList.contains('cm-src-marker'), painted(view)).toBe(true);
    expect(spanWithText(view, 'bold')?.classList.contains('cm-src-bold'), painted(view)).toBe(true);
    expect(spanWithText(view, 'Heading')?.closest('.cm-src-heading-text')).not.toBeNull();
    expect(view.dom.getAttribute('data-source-ink')).toBe('full');
    view.destroy();
  });

  it('switches intensity on the live view without re-highlighting', () => {
    const view = mount('**bold**', 'full');
    const before = spanWithText(view, 'bold');
    expect(before?.classList.contains('cm-src-bold')).toBe(true);
    view.dispatch({ effects: reconfigureEditorMode('source', undefined, undefined, 'quiet') });
    expect(view.dom.getAttribute('data-source-ink')).toBe('quiet');
    // The class is the role's name, not the intensity's — it stays.
    expect(spanWithText(view, 'bold')?.classList.contains('cm-src-bold')).toBe(true);
    view.destroy();
  });

  it('does not name Source roles in Visual mode', () => {
    const view = mount('**bold**', 'full');
    // Real (if trivial) rich deps: without them the mode resolves to Source by
    // design, and the attribute would rightly stay.
    const rich: RichModeOptions = { segment: () => [], renderBlock: (source) => source, richProjection: () => null };
    view.dispatch({ effects: reconfigureEditorMode('rich', undefined, rich, 'full') });
    expect(view.dom.getAttribute('data-source-ink')).toBeNull();
    expect(spanWithText(view, 'bold')?.classList.contains('cm-src-bold') ?? false).toBe(false);
    view.destroy();
  });
});
