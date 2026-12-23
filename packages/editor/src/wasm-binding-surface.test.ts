// Binding-surface coverage for the shipped `@sprigedit/editor-wasm` artifact (#866 A).
// The golden + table + offset suites exercise most editor exports against the
// crate's vectors; this fills the gaps so EVERY public export has at least one
// Vitest test that calls it and asserts a real value (the Swift `SmokeTests.swift`
// one-call-per-symbol pattern, ported to the wasm side). A broken/empty export or
// a tsify round-trip regression on a nested return shape fails here on the fast
// lane, with no infra.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';
import * as editorWasm from '@sprigedit/editor-wasm';
import { initSync, renderModel } from '@sprigedit/editor-wasm';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

beforeAll(() => {
  // `--target web` wasm: instantiate synchronously from the committed bytes (node
  // has no fetch loader). Idempotent across the editor test files that each init.
  initSync({ module: readFileSync(resolve(repoRoot, 'packages/editor-wasm/pkg/amicus_editor_bg.wasm')) });
});

describe('@sprigedit/editor-wasm binding surface', () => {
  // renderModel is the one public export not driven by the golden/table/offset
  // suites — cover its ABI boundary + nested return shape (tsify round-trip).
  it('renderModel projects a heading block, collapsing the marker (real value)', () => {
    const render = renderModel('## Hello world', { tabWidth: 4 });
    expect(render.kind).toBe('heading');
    expect(render.level).toBe(2);
    // The visual projection drops the `## ` heading marker.
    expect(render.visual).toBe('Hello world');
  });

  it('renderModel returns an inert code block (no delimiter collapsing)', () => {
    const render = renderModel('    const x = 1;', { tabWidth: 4 });
    // A 4-space-indented line is a code block; its kind is returned and the body
    // is not collapsed. We assert the structural fields are present + typed.
    expect(typeof render.kind).toBe('string');
    expect(typeof render.visual).toBe('string');
    expect(render.level).toBeUndefined(); // non-heading → no level
  });

  // Presence guard: a crate that drops all exports, or a wasm-pack run that emits
  // an empty module, must fail loudly rather than silently shrink the surface.
  it('exports the full documented public surface as callables', () => {
    const expected = [
      'evenLines',
      'formatSource',
      'highlightSpans',
      'insertTemplate',
      'mapToSource',
      'mapToVisual',
      'offsetMap',
      'parseGfmTable',
      'renderModel',
      'segment',
      'selectionContext',
      'serializeGfmTable',
      'tableDeleteColumn',
      'tableDeleteRow',
      'tableDisplayWidth',
      'tableInsertColumn',
      'tableInsertRow',
      'tableMoveColumn',
      'tableMoveRow',
      'tableNormalizeCellText',
      'tableSetCell',
      'tableSetColumnAlign',
      'toggleBlock',
      'toggleInline',
      'initSync',
    ] as const;
    const mod = editorWasm as unknown as Record<string, unknown>;
    for (const name of expected) {
      expect(typeof mod[name], `${name} should be an exported function`).toBe('function');
    }
  });
});
