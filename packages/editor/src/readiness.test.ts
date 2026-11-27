// Readiness gating of the synchronous wasm adapters (#735/#797) and the
// warm-up/recovery contract (#799). The whole barrel (`index.ts`) gates its
// sync entry points on `coreReady` so a Visual/Rich surface that mounts before
// the deferred core warm-up resolves degrades to neutral values instead of
// crashing on an uninitialized wasm core ("wasm-bindgen not initialized").
//
// This file deliberately does its NOT-READY assertions FIRST, while the core is
// still cold, then flips readiness via the test bootstrap and asserts the real
// (wasm-backed) results. vitest isolates each test file in its own module
// registry, so `coreReady` starts false here even though sibling suites
// (`table.test.ts` etc.) init the core at their own module load.

import { describe, it, expect, vi } from 'vitest';
import {
  isEditorCoreReady,
  whenEditorCoreReady,
  onEditorCoreReady,
  warmEditorCore,
  mapVisualToSource,
  highlightBlock,
  parseGfmTable,
  serializeGfmTable,
  displayWidth,
  normalizeCellText,
  setCell,
  insertRow,
  deleteRow,
  insertColumn,
  deleteColumn,
  setColumnAlign,
  moveRow,
  moveColumn,
  type GfmTable,
} from './index';
import { initEditorCoreSyncForTests } from './test-init';

// A minimal valid table model for the model-mutating ops; the wasm boundary is
// never reached while the core is cold, so the shape only needs to typecheck.
const TABLE: GfmTable = { align: ['none', 'none'], cells: [['a', 'b']] };

describe('sync adapters degrade to neutral values before the core is ready (#797)', () => {
  it('the core starts cold in an un-initialized test file', () => {
    expect(isEditorCoreReady()).toBe(false);
  });

  it('mapVisualToSource is identity', () => {
    expect(mapVisualToSource('**bold**', 3)).toBe(3);
  });

  it('highlightBlock yields no spans', () => {
    expect(highlightBlock('# heading')).toEqual([]);
  });

  it('parseGfmTable is null', () => {
    expect(parseGfmTable('| a | b |\n| --- | --- |\n| c | d |')).toBeNull();
  });

  it('serializeGfmTable is the empty string', () => {
    expect(serializeGfmTable(TABLE)).toBe('');
  });

  it('displayWidth is 0', () => {
    expect(displayWidth('wide')).toBe(0);
  });

  it('normalizeCellText is identity', () => {
    expect(normalizeCellText('  spaced  ')).toBe('  spaced  ');
  });

  it('the fallible model ops are all null', () => {
    expect(setCell(TABLE, 0, 0, 'x')).toBeNull();
    expect(insertRow(TABLE, 1)).toBeNull();
    expect(deleteRow(TABLE, 0)).toBeNull();
    expect(insertColumn(TABLE, 1)).toBeNull();
    expect(deleteColumn(TABLE, 0)).toBeNull();
    expect(setColumnAlign(TABLE, 0, 'left')).toBeNull();
    expect(moveRow(TABLE, 0, 0)).toBeNull();
    expect(moveColumn(TABLE, 0, 1)).toBeNull();
  });
});

describe('warm-up + readiness notification (#799)', () => {
  it('onEditorCoreReady fires its listeners exactly once when the core readies', () => {
    const fired = vi.fn();
    const unsubscribe = onEditorCoreReady(fired);
    expect(fired).not.toHaveBeenCalled();

    // Flip readiness through the same path `initEditorCore` uses on resolve.
    initEditorCoreSyncForTests();

    expect(isEditorCoreReady()).toBe(true);
    expect(fired).toHaveBeenCalledTimes(1);
    // The one-shot listener is drained; unsubscribe is a safe no-op afterwards.
    unsubscribe();
  });

  it('onEditorCoreReady invokes a late subscriber synchronously once ready', () => {
    const fired = vi.fn();
    onEditorCoreReady(fired);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it('whenEditorCoreReady resolves immediately once ready', async () => {
    await expect(whenEditorCoreReady()).resolves.toBeUndefined();
  });

  it('warmEditorCore is an inert no-op once the core is ready', () => {
    expect(() => warmEditorCore()).not.toThrow();
  });
});

describe('sync adapters return real wasm results once the core is ready (#797)', () => {
  it('parse + serialize round-trip', () => {
    const table = parseGfmTable('| a | b |\n| --- | --- |\n| c | d |');
    expect(table).not.toBeNull();
    expect(serializeGfmTable(table as GfmTable)).toContain('a');
  });

  it('displayWidth measures non-zero for real text', () => {
    expect(displayWidth('wide')).toBe(4);
  });

  it('normalizeCellText trims', () => {
    expect(normalizeCellText('  spaced  ')).toBe('spaced');
  });

  it('highlightBlock classifies a heading into spans', () => {
    expect(highlightBlock('# heading').length).toBeGreaterThan(0);
  });
});
