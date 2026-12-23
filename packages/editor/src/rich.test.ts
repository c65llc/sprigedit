// Exercises the Rich-mode adapter (#626) against the SHIPPED wasm core: the
// character↔UTF-16 conversion wrapped around `highlight_spans`. The core's
// classification semantics are pinned by the golden vectors (golden.test.ts);
// this suite proves the CM-offset contract Rich mode consumes — UTF-16 out,
// astral characters included — and the `createRichMode` options shape. Unlike
// golden.test.ts (which calls into `@sprigedit/editor-wasm` directly), these
// wrappers ride the readiness gate (#797), so we bootstrap via
// `initEditorCoreSyncForTests` — it both instantiates the artifact AND flips the
// `coreReady` flag that `highlightBlock`/`segmentForEditor`/`mapVisualToSource`
// now check; raw `initSync` alone would leave them returning neutral values.

import { describe, it, expect } from 'vitest';
import {
  highlightBlock,
  createRichMode,
  segmentForEditor,
  mapVisualToSource,
  richProjectionForBlock,
  parseFenceBlockForEditor,
  setFenceLanguageForEditor,
} from './index';
import { initEditorCoreSyncForTests } from './test-init';

initEditorCoreSyncForTests();

describe('canonical fence adapter', () => {
  it('converts canonical ranges to UTF-16 and preserves authored spacing during mutation', () => {
    const source = '````  rust {#demo}\n😀\n```js\n````';
    const parsed = parseFenceBlockForEditor(source);
    expect(parsed?.language).toBe('rust');
    expect(parsed?.openingRange).toEqual({ start: 0, end: 18 });
    expect(parsed?.closingRange).toEqual({ start: 28, end: 32 });
    expect(setFenceLanguageForEditor(source, 'swift')).toBe('````  swift {#demo}\n😀\n```js\n````');
  });
});

describe('highlightBlock (CM UTF-16 adapter over highlight_spans)', () => {
  it('classifies a block with offsets in UTF-16 (identity for BMP text)', () => {
    expect(highlightBlock('a **b** c')).toEqual([
      { start: 0, end: 2, kind: 'bodyText' },
      { start: 2, end: 4, kind: 'boldDelimiter' },
      { start: 4, end: 5, kind: 'boldContent' },
      { start: 5, end: 7, kind: 'boldDelimiter' },
      { start: 7, end: 9, kind: 'bodyText' },
    ]);
  });

  it('shifts span offsets past an astral character (emoji before a bold span)', () => {
    // "😀 **b**": the core reports CHARACTER offsets (😀 = 1 char); CM positions
    // are UTF-16 (😀 = 2 units), so every span after it lands one unit later.
    const spans = highlightBlock('😀 **b**');
    expect(spans).toEqual([
      { start: 0, end: 3, kind: 'bodyText' },
      { start: 3, end: 5, kind: 'boldDelimiter' },
      { start: 5, end: 6, kind: 'boldContent' },
      { start: 6, end: 8, kind: 'boldDelimiter' },
    ]);
    // The converted offsets must slice the source correctly under UTF-16 rules.
    expect('😀 **b**'.slice(spans[2]?.start, spans[2]?.end)).toBe('b');
  });

  it('carries headingLevel through the conversion', () => {
    expect(highlightBlock('## Two')).toEqual([
      { start: 0, end: 3, kind: 'headingMarker' },
      { start: 3, end: 6, kind: 'headingText', headingLevel: 2 },
    ]);
  });

  it('returns no spans for an empty block', () => {
    expect(highlightBlock('')).toEqual([]);
  });
});

describe('richProjectionForBlock (CM UTF-16 adapter over rich_projection)', () => {
  it('conceals inline markers, keeps content, offsets in UTF-16', () => {
    const p = richProjectionForBlock('a **b** c');
    expect(p).not.toBeNull();
    expect(p?.affordance).toBe('none');
    // Runs: "a " copied / "**" concealed / "b" boldContent / "**" concealed / " c" copied.
    expect(p?.runs.map((r) => r.kind)).toEqual(['copied', 'concealed', 'copied', 'concealed', 'copied']);
    const bold = p?.runs.find((r) => r.class === 'boldContent');
    expect(bold).toBeDefined();
  });

  it('substitutes a quote bar and reports the glyph text', () => {
    const p = richProjectionForBlock('> hi');
    const bar = p?.runs.find((r) => r.class === 'quoteBar');
    expect(bar?.kind).toBe('substituted');
    expect(bar?.text).toBe('▎ ');
  });

  it('flags a fenced code block as an affordance', () => {
    expect(richProjectionForBlock('```\nx\n```')?.affordance).toBe('codeFence');
  });

  it('keeps UTF-16 offsets across an astral character', () => {
    // "# 💡 idea" — the emoji is one char / two UTF-16 units; the heading text
    // run must start at the UTF-16 offset of the emoji, not its char index.
    const p = richProjectionForBlock('# 💡 idea');
    const text = p?.runs.find((r) => r.class === 'headingText');
    expect(text?.start).toBe(2); // after "# " (UTF-16)
  });

  it('styles facet tokens as pills only in the task-capture context (#1075)', () => {
    // Default (no task-capture) leaves a facet token as ordinary prose.
    const plain = richProjectionForBlock('draft !fri *low');
    expect(plain?.runs.some((r) => r.class === 'facetPill')).toBe(false);
    // With task-capture on, `!fri` and `*low` become inline pills; the token
    // stays a copied run (still editable source), so the text is unchanged.
    const cap = richProjectionForBlock('draft !fri *low', true);
    expect(cap?.text).toBe('draft !fri *low');
    expect(cap?.runs.filter((r) => r.class === 'facetPill').length).toBe(2);
  });
});

describe('createRichMode', () => {
  it('extends the Visual-mode options with the rich projector (shared core sides)', () => {
    const renderBlock = (s: string): string => `<p>${s}</p>`;
    const rich = createRichMode(renderBlock);
    expect(rich.renderBlock('x')).toBe('<p>x</p>');
    expect(rich.segment).toBe(segmentForEditor);
    expect(rich.mapToSource).toBe(mapVisualToSource);
    // The projector wraps `richProjectionForBlock` with the surface's
    // task-capture flag (default off → no pills).
    expect(rich.richProjection('draft !fri', 0)?.runs.some((r) => r.class === 'facetPill')).toBe(false);
  });

  it('opts the task quick-add field into facet pills via taskCapture (#1075)', () => {
    const renderBlock = (s: string): string => `<p>${s}</p>`;
    const rich = createRichMode(renderBlock, { taskCapture: true });
    expect(rich.richProjection('draft !fri', 0)?.runs.some((r) => r.class === 'facetPill')).toBe(true);
  });

  it('threads the host facet-label resolver through (#1098)', () => {
    const renderBlock = (s: string): string => `<p>${s}</p>`;
    const resolveFacet = (token: string): { marker: string; value: string } | null =>
      token === '!fri' ? { marker: 'due', value: 'Fri' } : null;
    const rich = createRichMode(renderBlock, { taskCapture: true, resolveFacet });
    expect(rich.resolveFacet).toBe(resolveFacet);
    expect(rich.resolveFacet?.('!fri')).toEqual({ marker: 'due', value: 'Fri' });
    // Omitted by default — non-capture surfaces never resolve facets.
    expect(createRichMode(renderBlock).resolveFacet).toBeUndefined();
  });
});
