// Exercises `createToolbarCore` (#468) against the SHIPPED wasm core — the
// character↔UTF-16 adapter wrapped around `selection_context` / `toggle_inline`
// / `toggle_block`. The core's own semantics are pinned by the golden vectors
// (golden.test.ts); this suite proves the CM-offset contract the floating
// toolbar consumes: UTF-16 in, UTF-16 out, astral characters included. Like
// golden.test.ts, node instantiates the committed artifact via `initSync`.

import { describe, it, expect } from 'vitest';
import { initEditorCoreSyncForTests } from './test-init';
import { createToolbarCore } from './index';

// Instantiate the committed wasm artifact AND flip the readiness flag (#735), so
// the readiness-gated toolbar adapters call the real core instead of degrading.
initEditorCoreSyncForTests();

const core = createToolbarCore();

describe('createToolbarCore (CM UTF-16 adapter over the wasm toolbar facade)', () => {
  it('reports selection context for a CM range (BMP text)', () => {
    const source = 'plain **bold** text';
    // CM range over "bold" (inside the delimiters): positions 8..12.
    const ctx = core.selectionContext(source, { start: 8, end: 12 });
    expect(ctx.bold).toBe(true);
    expect(ctx.italic).toBe(false);
    expect(ctx.headingLevel).toBe(0);
  });

  it('converts a CM range past an astral character before querying the core', () => {
    // "😀 " is 3 UTF-16 units / 2 characters; "**bold**" then starts at CM 3.
    const source = '😀 **bold**';
    const ctx = core.selectionContext(source, { start: 5, end: 9 }); // CM range over "bold"
    expect(ctx.bold).toBe(true);
  });

  it('returns toggle_inline selections in CM offsets on the NEW source', () => {
    const source = '😀 bold';
    // CM range over "bold": 3..7 (😀=2 units + space).
    const result = core.toggleInline(source, { start: 3, end: 7 }, 'bold');
    expect(result.newSource).toBe('😀 **bold**');
    // The returned CM range must slice the affected text out of the new source.
    const { start, end } = result.selection;
    expect(result.newSource.slice(start, end)).toContain('bold');
  });

  it('returns toggle_block selections in CM offsets on the NEW source', () => {
    const source = '😀 heading line';
    const result = core.toggleBlock(source, { start: 3, end: 3 }, 'heading2');
    expect(result.newSource).toBe('## 😀 heading line');
    const { start, end } = result.selection;
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeLessThanOrEqual(result.newSource.length);
    expect(end).toBeGreaterThanOrEqual(start);
  });

  it('round-trips an inline toggle (apply twice restores the source)', () => {
    const source = 'some words here';
    const once = core.toggleInline(source, { start: 5, end: 10 }, 'italic');
    const twice = core.toggleInline(once.newSource, once.selection, 'italic');
    expect(twice.newSource).toBe(source);
  });

  it('splices a link template, selecting the placeholder URL in CM offsets (#1018)', () => {
    const source = '😀 link here';
    // CM range over "link": 3..7 (😀=2 units + space).
    const result = core.insertTemplate(source, { start: 3, end: 7 }, 'link');
    expect(result.newSource).toBe('😀 [link](url) here');
    const { start, end } = result.selection;
    expect(result.newSource.slice(start, end)).toBe('url');
  });

  it('no-ops a link template on an empty selection (newSource === source)', () => {
    const source = 'nothing selected';
    const result = core.insertTemplate(source, { start: 3, end: 3 }, 'link');
    expect(result.newSource).toBe(source);
  });

  it('splices a table template padded onto its own block (#1018)', () => {
    const source = 'intro';
    const result = core.insertTemplate(source, { start: 5, end: 5 }, 'table');
    expect(result.newSource).toBe('intro\n\n| Column | Column |\n| --- | --- |\n| Cell | Cell |\n');
    const { start, end } = result.selection;
    expect(result.newSource.slice(start, end)).toBe('Column');
  });
});
