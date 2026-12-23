// warmEditorCore's bounded-backoff retry (#799). Isolated in its own file so it
// can mock `@sprigedit/editor-wasm`'s init to reject on demand — the real-wasm
// readiness suite (readiness.test.ts) can't, since it instantiates the actual
// core. vitest isolates the module registry per file, so `coreReady`/`initPromise`
// start fresh here.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Controllable init; the named exports must exist or `index.ts`'s import fails.
// `vi.hoisted` so the fn exists before the hoisted `vi.mock` factory runs.
const { initEditorWasm } = vi.hoisted(() => ({ initEditorWasm: vi.fn<() => Promise<unknown>>() }));
vi.mock('@sprigedit/editor-wasm', () => ({
  default: initEditorWasm,
  segment: vi.fn(),
  offsetMap: vi.fn(),
  mapToSource: vi.fn(),
  mapToVisual: vi.fn(),
  selectionContext: vi.fn(),
  toggleBlock: vi.fn(),
  toggleInline: vi.fn(),
  insertTemplate: vi.fn(),
  highlightSpans: vi.fn(),
  formatSource: vi.fn(),
  parseGfmTable: vi.fn(),
  serializeGfmTable: vi.fn(),
  tableDisplayWidth: vi.fn(),
  tableNormalizeCellText: vi.fn(),
  tableSetCell: vi.fn(),
  tableInsertRow: vi.fn(),
  tableDeleteRow: vi.fn(),
  tableInsertColumn: vi.fn(),
  tableDeleteColumn: vi.fn(),
  tableSetColumnAlign: vi.fn(),
  tableMoveRow: vi.fn(),
  tableMoveColumn: vi.fn(),
}));

import { warmEditorCore, isEditorCoreReady } from './index';

describe('warmEditorCore bounded-backoff retry (#799)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    initEditorWasm.mockReset();
    // Run the idle warm-up immediately rather than waiting on requestIdleCallback.
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => cb());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('gives the idle callback a deadline, for a browser that never reports a quiet page as idle', async () => {
    vi.stubGlobal('requestIdleCallback', (cb: () => void, options?: { timeout?: number }) => {
      if (options?.timeout !== undefined) setTimeout(cb, options.timeout);
    });
    initEditorWasm.mockRejectedValueOnce(new Error('boom'));
    warmEditorCore();

    await vi.advanceTimersByTimeAsync(0);
    expect(initEditorWasm).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(initEditorWasm).toHaveBeenCalledOnce();
    vi.clearAllTimers();
  });

  it('retries on the [500, 2000, 8000] schedule then stops after the budget', async () => {
    initEditorWasm.mockRejectedValue(new Error('boom'));
    warmEditorCore();

    await vi.advanceTimersByTimeAsync(0); // initial attempt (idle cb is immediate)
    expect(initEditorWasm).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(initEditorWasm).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(initEditorWasm).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(8000);
    expect(initEditorWasm).toHaveBeenCalledTimes(4);

    // Budget spent (3 retries) — no further attempts no matter how long we wait.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(initEditorWasm).toHaveBeenCalledTimes(4);
    expect(isEditorCoreReady()).toBe(false);
  });

  it('stops retrying and becomes ready once a retry succeeds', async () => {
    initEditorWasm.mockRejectedValueOnce(new Error('boom')).mockResolvedValue({});
    warmEditorCore();

    await vi.advanceTimersByTimeAsync(0); // attempt 1 rejects
    await vi.advanceTimersByTimeAsync(500); // attempt 2 (after first delay) succeeds
    expect(initEditorWasm).toHaveBeenCalledTimes(2);
    expect(isEditorCoreReady()).toBe(true);

    // No further retries once ready.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(initEditorWasm).toHaveBeenCalledTimes(2);
  });
});
