// The GFM table model bridged from the Rust editor core (#722). These are the
// web (wasm) replay of the model that used to be a hand-ported TS copy in
// the suite's UI package (`gfm-table.test.ts`) — moved here because the bridge
// runs over `@sprigedit/editor-wasm`, which node instantiates synchronously via
// `initSync` (the same pattern as `golden.test.ts`). The crate replays the same
// behavior in `crates/amicus-editor/src/table.rs` unit tests + the shared
// golden vectors (`crates/amicus-editor/tests/vectors.json`).
//
// We import the `@sprigedit/editor` wrappers (which normalize the wasm
// `T | undefined` fallible results to the `T | null` contract `@amicus/ui`
// consumes), not the raw `@sprigedit/editor-wasm` exports, so this asserts the
// host-side glue too.

import { describe, it, expect } from 'vitest';
import { initEditorCoreSyncForTests } from './test-init';

// Instantiate the committed wasm artifact synchronously before the describe
// blocks' module-level table constants are built (the node `initSync` bootstrap;
// the browser path inits async via `@sprigedit/editor`'s `initEditorCore`).
initEditorCoreSyncForTests();

import {
  parseGfmTable,
  serializeGfmTable,
  displayWidth,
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

/** parse, asserting success — most cases below start from a valid table. */
const parsed = (source: string): GfmTable => {
  const table = parseGfmTable(source);
  expect(table).not.toBeNull();
  return table as GfmTable;
};

describe('parseGfmTable', () => {
  it('parses a basic two-column table', () => {
    const t = parsed('| a | b |\n| --- | --- |\n| c | d |');
    expect(t.align).toEqual(['none', 'none']);
    expect(t.cells).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('parses without outer pipes', () => {
    const t = parsed('a | b\n--- | ---\nc | d');
    expect(t.cells).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('reads alignment colons from the delimiter row', () => {
    const t = parsed('| a | b | c | d |\n| :-- | :-: | --: | --- |\n| 1 | 2 | 3 | 4 |');
    expect(t.align).toEqual(['left', 'center', 'right', 'none']);
  });

  it('accepts minimal delimiters (single dash, `:-:`)', () => {
    const t = parsed('| a | b |\n| - | :-: |');
    expect(t.align).toEqual(['none', 'center']);
    expect(t.cells).toEqual([['a', 'b']]);
  });

  it('parses a header-only table (no body rows)', () => {
    const t = parsed('| a |\n| --- |');
    expect(t.cells).toEqual([['a']]);
  });

  it('pads short body rows with empty cells and truncates overflow', () => {
    const t = parsed('| a | b | c |\n| - | - | - |\n| 1 |\n| 1 | 2 | 3 | 4 |');
    expect(t.cells[1]).toEqual(['1', '', '']);
    expect(t.cells[2]).toEqual(['1', '2', '3']);
  });

  it('keeps empty cells empty', () => {
    const t = parsed('| a |  | c |\n| - | - | - |\n|  | x |  |');
    expect(t.cells[0]).toEqual(['a', '', 'c']);
    expect(t.cells[1]).toEqual(['', 'x', '']);
  });

  it('decodes escaped pipes into cell text', () => {
    const t = parsed('| a \\| b | c |\n| --- | --- |\n| \\| | \\|\\| |');
    expect(t.cells[0]?.[0]).toBe('a | b');
    expect(t.cells[1]).toEqual(['|', '||']);
  });

  it('treats a pipe after a double backslash as escaped (markdown-it dialect)', () => {
    const t = parsed('| a\\\\| b |\n| --- |');
    expect(t.cells[0]).toEqual(['a\\| b']);
  });

  it('keeps non-pipe backslash escapes verbatim (inline content)', () => {
    const t = parsed('| \\*x\\* |\n| --- |');
    expect(t.cells[0]?.[0]).toBe('\\*x\\*');
  });

  it('preserves inline formatting inside cells as raw text', () => {
    const t = parsed('| **bold** | [link](x) |\n| --- | --- |\n| `co|de` | _it_ |');
    expect(t.cells[0]).toEqual(['**bold**', '[link](x)']);
    expect(t.cells[1]).toEqual(['`co', 'de`']);
  });

  it('allows up to three leading spaces, rejects four (code block)', () => {
    expect(parseGfmTable('   | a |\n   | - |')).not.toBeNull();
    expect(parseGfmTable('    | a |\n    | - |')).toBeNull();
    expect(parseGfmTable('\t| a |\n\t| - |')).toBeNull();
  });

  it.each([
    ['plain prose', 'just a paragraph'],
    ['single line', '| a | b |'],
    ['no pipes in header', 'a b\n--- ---'],
    ['delimiter count mismatch', '| a | b |\n| --- |'],
    ['bad delimiter cell', '| a |\n| -x- |'],
    ['colon only delimiter', '| a |\n| : |'],
    ['blank line inside', '| a |\n| - |\n\n| b |'],
    ['non-row body line', '| a |\n| - |\nno pipes here'],
    ['zero columns', '|\n|'],
  ])('rejects %s', (_name, source) => {
    expect(parseGfmTable(source)).toBeNull();
  });
});

describe('displayWidth', () => {
  it('counts ASCII as 1 column each', () => {
    expect(displayWidth('abc')).toBe(3);
  });

  it('counts CJK and emoji as 2 columns', () => {
    expect(displayWidth('日本')).toBe(4);
    expect(displayWidth('🙂')).toBe(2);
    expect(displayWidth('a日')).toBe(3);
  });

  it('counts combining marks as 0 columns', () => {
    expect(displayWidth('é')).toBe(1); // e + combining acute
  });
});

describe('serializeGfmTable (canonical form)', () => {
  it('emits outer pipes, single-space padding, and aligned columns', () => {
    const t = parsed('a|b\n-|-\nlong|x');
    expect(serializeGfmTable(t)).toBe('| a    | b   |\n| ---- | --- |\n| long | x   |');
  });

  it('stretches delimiter cells to the column width per alignment', () => {
    const t = parsed('| left | center | right |\n| :- | :-: | -: |');
    expect(serializeGfmTable(t)).toBe('| left | center | right |\n| :--- | :----: | ----: |');
  });

  it('pads cells per column alignment (right pads left, center splits)', () => {
    const t = parsed('| aaaaa | bbbbb | ccccc |\n| :-: | -: | :- |\n| x | y | z |');
    expect(serializeGfmTable(t)).toBe(
      '| aaaaa | bbbbb | ccccc |\n| :---: | ----: | :---- |\n|   x   |     y | z     |',
    );
  });

  it('uses a minimum width of three (one-letter columns)', () => {
    const t = parsed('| a |\n| - |');
    expect(serializeGfmTable(t)).toBe('| a   |\n| --- |');
  });

  it('re-escapes literal pipes in cell text', () => {
    const t: GfmTable = { align: ['none'], cells: [['a | b']] };
    expect(serializeGfmTable(t)).toBe('| a \\| b |\n| ------ |');
  });

  it('pads to display width for wide characters so pipes line up', () => {
    const t = parsed('| 日本語 | x |\n| --- | --- |\n| a | b |');
    expect(serializeGfmTable(t)).toBe('| 日本語 | x   |\n| ------ | --- |\n| a      | b   |');
  });

  it('normalizes untrimmed / multiline cell text defensively', () => {
    const t: GfmTable = { align: ['none'], cells: [[' a\nb ']] };
    expect(serializeGfmTable(t)).toBe('| a b |\n| --- |');
  });
});

describe('round-trips', () => {
  const CANONICAL = [
    '| a   | b   |\n| --- | --- |\n| c   | d   |',
    '| a   |\n| --- |',
    '| x   |   y |\n| :-- | --: |\n|     |   z |',
    '| a \\| b | c   |\n| ------ | --- |',
    '| **bold** | `code` |\n| -------- | ------ |\n| _it_     | [l](u) |',
    '| 日本語 | は  |\n| -----: | --- |\n|      a | b   |',
    '| 🙂  | é   |\n| --- | --- |',
  ];

  it.each(CANONICAL.map((s) => [s]))('serialize ∘ parse is identity on canonical source %#', (source) => {
    expect(serializeGfmTable(parsed(source))).toBe(source);
  });

  const MESSY = [
    '| a | b |\n| --- | --- |\n| c | d |',
    'a|b\n-|-\nc|d',
    '|a|b|\n|:-:|--:|\n|c|',
    '| a \\| b |\n| --- |\n| \\|\\| |',
    '| ragged | row |\n| - | - |\n| just-one |\n| one | two | three |',
    '|  spaced   |  out  |\n|   ---   |   ---  |\n| x |  |',
    '   | indented | ok |\n   | --- | --- |',
    '| ★ unicode ✓ | 中文字 |\n| :-: | - |\n| ' + '\\|' + ' | 🙂 |',
  ];

  it.each(MESSY.map((s) => [s]))('parse ∘ serialize is identity on the model for %#', (source) => {
    const model = parsed(source);
    const reparsed = parseGfmTable(serializeGfmTable(model));
    expect(reparsed).toEqual(model);
  });

  it.each(MESSY.map((s) => [s]))('serialization is idempotent for %#', (source) => {
    const once = serializeGfmTable(parsed(source));
    expect(serializeGfmTable(parsed(once))).toBe(once);
  });

  it('round-trips a cell edit without disturbing other cells', () => {
    const t = parsed('| a | b |\n| --- | --- |\n| c | d |');
    const edited = setCell(t, 1, 1, 'new | value') as GfmTable;
    const reparsed = parseGfmTable(serializeGfmTable(edited)) as GfmTable;
    expect(reparsed.cells).toEqual([
      ['a', 'b'],
      ['c', 'new | value'],
    ]);
  });
});

describe('structural edits', () => {
  const BASE = parseGfmTable('| h1 | h2 |\n| :-- | --: |\n| a | b |\n| c | d |') as GfmTable;

  it('setCell replaces one cell and normalizes the text', () => {
    const t = setCell(BASE, 0, 1, '  spaced	out ') as GfmTable;
    expect(t.cells[0]).toEqual(['h1', 'spaced out']);
    expect(t.cells[1]).toEqual(['a', 'b']); // untouched
  });

  it('setCell rejects out-of-range coordinates', () => {
    expect(setCell(BASE, 3, 0, 'x')).toBeNull();
    expect(setCell(BASE, 0, 2, 'x')).toBeNull();
    expect(setCell(BASE, -1, 0, 'x')).toBeNull();
  });

  it('insertRow adds an empty body row at the index', () => {
    const t = insertRow(BASE, 1) as GfmTable;
    expect(t.cells).toEqual([
      ['h1', 'h2'],
      ['', ''],
      ['a', 'b'],
      ['c', 'd'],
    ]);
    const atEnd = insertRow(BASE, 3) as GfmTable;
    expect(atEnd.cells[3]).toEqual(['', '']);
  });

  it('insertRow cannot displace the header or skip past the end', () => {
    expect(insertRow(BASE, 0)).toBeNull();
    expect(insertRow(BASE, 4)).toBeNull();
  });

  it('deleteRow removes a body row but never the header', () => {
    const t = deleteRow(BASE, 1) as GfmTable;
    expect(t.cells).toEqual([
      ['h1', 'h2'],
      ['c', 'd'],
    ]);
    expect(deleteRow(BASE, 0)).toBeNull();
    expect(deleteRow(BASE, 3)).toBeNull();
  });

  it('insertColumn adds an unaligned empty column to every row', () => {
    const t = insertColumn(BASE, 1) as GfmTable;
    expect(t.align).toEqual(['left', 'none', 'right']);
    expect(t.cells).toEqual([
      ['h1', '', 'h2'],
      ['a', '', 'b'],
      ['c', '', 'd'],
    ]);
    expect(insertColumn(BASE, 3)).toBeNull();
    expect(insertColumn(BASE, -1)).toBeNull();
  });

  it('deleteColumn removes a column but never the last one', () => {
    const t = deleteColumn(BASE, 0) as GfmTable;
    expect(t.align).toEqual(['right']);
    expect(t.cells).toEqual([['h2'], ['b'], ['d']]);
    expect(deleteColumn(t, 0)).toBeNull(); // single column
    expect(deleteColumn(BASE, 2)).toBeNull();
  });

  it('structural edits keep round-tripping', () => {
    let t: GfmTable = BASE;
    t = insertColumn(t, 2) as GfmTable;
    t = setCell(t, 0, 2, 'h3') as GfmTable;
    t = insertRow(t, 3) as GfmTable;
    t = setCell(t, 3, 0, 'tail | end') as GfmTable;
    const reparsed = parseGfmTable(serializeGfmTable(t));
    expect(reparsed).toEqual(t);
  });
});

describe('reorder + alignment edits (#630)', () => {
  const BASE = parseGfmTable('| h1 | h2 |\n| :-- | --: |\n| a | b |\n| c | d |') as GfmTable;

  it('setColumnAlign rewrites one column of the divider row', () => {
    const t = setColumnAlign(BASE, 0, 'center') as GfmTable;
    expect(t.align).toEqual(['center', 'right']);
    expect(t.cells).toEqual(BASE.cells); // grid untouched
    expect(setColumnAlign(BASE, 2, 'left')).toBeNull();
    expect(setColumnAlign(BASE, -1, 'left')).toBeNull();
  });

  it('moveRow moves one body line; the header never moves', () => {
    const t = moveRow(BASE, 1, 2) as GfmTable;
    expect(t.cells).toEqual([
      ['h1', 'h2'],
      ['c', 'd'],
      ['a', 'b'],
    ]);
    expect(moveRow(BASE, 0, 1)).toBeNull(); // header is not a body row
    expect(moveRow(BASE, 1, 3)).toBeNull();
    expect(moveRow(BASE, 1, 1)).toEqual(BASE); // identity
  });

  it('moveColumn swaps the index across header, divider, and every row', () => {
    const t = moveColumn(BASE, 0, 1) as GfmTable;
    expect(t.align).toEqual(['right', 'left']);
    expect(t.cells).toEqual([
      ['h2', 'h1'],
      ['b', 'a'],
      ['d', 'c'],
    ]);
    expect(moveColumn(BASE, 0, 2)).toBeNull();
    expect(moveColumn(BASE, 0, 0)).toEqual(BASE); // identity
  });

  it('reorder + alignment edits keep round-tripping', () => {
    let t: GfmTable = BASE;
    t = moveColumn(t, 0, 1) as GfmTable;
    t = setColumnAlign(t, 0, 'center') as GfmTable;
    t = moveRow(t, 2, 1) as GfmTable;
    expect(parseGfmTable(serializeGfmTable(t))).toEqual(t);
  });

  it('a trailing-pipe row parses to exactly the header width (no phantom column)', () => {
    const t = parsed('| a | b |\n| --- | --- |\n| c | d |');
    expect(t.align.length).toBe(2);
    expect(t.cells.every((row) => row.length === 2)).toBe(true);
  });
});
