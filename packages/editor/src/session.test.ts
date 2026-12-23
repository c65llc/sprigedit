// Replays the language-neutral session-replay fixtures
// (`crates/amicus-editor/tests/sessions.json`) against the SHIPPED wasm binding
// (`@sprigedit/editor-wasm`) — the wasm leg of the #478 conformance contract.
// Where `golden.test.ts` pins single facade calls, each session here is a
// recorded EDIT SEQUENCE (inserts, deletes, inline/block toggles) with the
// expected text + selection after every step and at the end. The Rust core
// replays the same file in `crates/amicus-editor/tests/sessions.rs` and the
// native apps' Swift binding replays it too — one fixture source.
//
// Replay semantics (identical on every platform; offsets are CHAR offsets,
// i.e. Unicode scalar counts, never UTF-16 units):
//   - insert       — splice `text` at char offset `at`; selection collapses
//                    to after the inserted text. Buffer-only (no core call).
//   - delete       — remove the chars in `range`; selection collapses to
//                    `range.start`. Buffer-only.
//   - toggleInline — `toggleInline(buffer, range, mark)`; buffer becomes
//                    `newSource`, selection the result's.
//   - toggleBlock  — `toggleBlock(buffer, range, kind)`; ditto.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  initSync,
  toggleInline,
  toggleBlock,
  type BlockToggle,
  type InlineMark,
  type Range,
} from '@sprigedit/editor-wasm';

// Repo root is three levels up (src → editor → packages → root).
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

initSync({ module: readFileSync(resolve(repoRoot, 'packages/editor-wasm/pkg/amicus_editor_bg.wasm')) });

interface SessionStep {
  readonly type: 'insert' | 'delete' | 'toggleInline' | 'toggleBlock';
  /** insert */
  readonly at?: number;
  readonly text?: string;
  /** delete + toggleInline + toggleBlock */
  readonly range?: Range;
  readonly mark?: InlineMark;
  readonly kind?: BlockToggle;
  /** optional per-step assertions */
  readonly expectSource?: string;
  readonly expectSelection?: Range;
}

interface SessionCase {
  readonly name: string;
  readonly initialSource: string;
  readonly steps: SessionStep[];
  readonly expectSource: string;
  readonly expectSelection: Range;
}

const cases = JSON.parse(
  readFileSync(resolve(repoRoot, 'crates/amicus-editor/tests/sessions.json'), 'utf8'),
) as SessionCase[];

/** One replayed editing surface: a char buffer + a selection. */
const apply = (state: { buffer: string; selection: Range }, step: SessionStep): void => {
  switch (step.type) {
    case 'insert': {
      if (step.at === undefined || step.text === undefined) throw new Error('insert step missing at/text');
      const chars = [...state.buffer];
      chars.splice(step.at, 0, ...step.text);
      state.buffer = chars.join('');
      const caret = step.at + [...step.text].length;
      state.selection = { start: caret, end: caret };
      break;
    }
    case 'delete': {
      if (step.range === undefined) throw new Error('delete step missing range');
      const chars = [...state.buffer];
      chars.splice(step.range.start, step.range.end - step.range.start);
      state.buffer = chars.join('');
      state.selection = { start: step.range.start, end: step.range.start };
      break;
    }
    case 'toggleInline': {
      if (step.range === undefined || step.mark === undefined) throw new Error('toggleInline step missing range/mark');
      const r = toggleInline(state.buffer, step.range, step.mark);
      state.buffer = r.newSource;
      state.selection = r.selection;
      break;
    }
    case 'toggleBlock': {
      if (step.range === undefined || step.kind === undefined) throw new Error('toggleBlock step missing range/kind');
      const r = toggleBlock(state.buffer, step.range, step.kind);
      state.buffer = r.newSource;
      state.selection = r.selection;
      break;
    }
    default:
      throw new Error(`session replay: no runner for step type ${JSON.stringify(step.type)}`);
  }
};

describe('amicus-editor session fixtures replay clean on the wasm binding', () => {
  it('carries the full session set', () => {
    // Mirrors the floor `sessions.rs` asserts, so a dropped fixture fails here too.
    expect(cases.length).toBeGreaterThanOrEqual(10);
  });

  for (const c of cases) {
    it(c.name, () => {
      const state = { buffer: c.initialSource, selection: { start: 0, end: 0 } };
      c.steps.forEach((step, i) => {
        apply(state, step);
        if (step.expectSource !== undefined) {
          expect(state.buffer, `step ${i} source`).toBe(step.expectSource);
        }
        if (step.expectSelection !== undefined) {
          expect(state.selection, `step ${i} selection`).toEqual(step.expectSelection);
        }
      });
      expect(state.buffer, 'final source').toBe(c.expectSource);
      expect(state.selection, 'final selection').toEqual(c.expectSelection);
    });
  }
});
