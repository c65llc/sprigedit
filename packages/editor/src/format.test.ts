// The `formatDocument` adapter (#629) against the SHIPPED wasm binding — the
// host-side wrapper over `format_source` that converts BOTH sides of the caret
// mapping between the core's character offsets and CodeMirror's UTF-16
// positions (the same boundary convention as `createToolbarCore`). Canonical
// STYLE behavior itself is pinned by the golden vectors (`golden.test.ts` +
// `crates/amicus-editor/tests/golden.rs`); this suite pins the adapter's
// conversion glue, astral characters included.

import { describe, it, expect } from 'vitest';
import { initEditorCoreSyncForTests } from './test-init';
import { formatDocument } from './index';

// Instantiate the committed wasm artifact AND flip the readiness flag (#735), so
// readiness-gated `formatDocument` calls the real core instead of degrading.
initEditorCoreSyncForTests();

describe('formatDocument (#629)', () => {
  it('returns the canonically formatted source', () => {
    expect(formatDocument('* a\n* b\n* c').newSource).toBe('- a\n- b\n- c\n');
  });

  it('returns the input unchanged for an already canonical document (the no-op signal)', () => {
    const canonical = '# Title\n\n- a\n- b\n';
    const result = formatDocument(canonical);
    expect(result.newSource).toBe(canonical);
    // Identity mapping on an identity format.
    expect(result.caretMap(0)).toBe(0);
    expect(result.caretMap(9)).toBe(9);
    expect(result.caretMap(canonical.length)).toBe(canonical.length);
  });

  it('maps the caret across deleted spans (blank-line collapse)', () => {
    // 'a\n\n\n\nb' collapses to 'a\n\nb\n' — the caret on 'b' (offset 4) must
    // follow it to offset 3 instead of staying put in dead space.
    const result = formatDocument('a\n\n\n\nb');
    expect(result.newSource).toBe('a\n\nb\n');
    expect(result.caretMap(4)).toBe(3);
  });

  it('converts the caret mapping at the UTF-16 boundary (astral characters)', () => {
    // '😀' is one CHARACTER (the core's offset unit) but two UTF-16 code units
    // (CodeMirror's). The caret sits on 'b' at CM position 7 in the original
    // (😀=2 units) and must land at CM position 5 in the formatted text — both
    // conversions (CM→char on the way in, char→CM on the way out) shift by one.
    const result = formatDocument('😀a\n\n\n\nb');
    expect(result.newSource).toBe('😀a\n\nb\n');
    expect(result.caretMap(7)).toBe(5);
  });

  it('keeps a caret after an astral character stable when nothing changes around it', () => {
    const result = formatDocument('* 😀a\n* b');
    expect(result.newSource).toBe('- 😀a\n- b\n');
    // CM position 4 = after the emoji in '* 😀a' — same position in '- 😀a'.
    expect(result.caretMap(4)).toBe(4);
  });

  it('clamps an end-of-document caret to the formatted end', () => {
    const result = formatDocument('a\n\n\n\nb');
    expect(result.caretMap('a\n\n\n\nb'.length)).toBe(result.newSource.length);
  });
});
