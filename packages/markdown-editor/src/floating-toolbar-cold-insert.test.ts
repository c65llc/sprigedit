// Cold-core Insert templates (#1018 follow-up / #1049): the wasm editor core
// warms post-paint via requestIdleCallback, so an Insert (Table / HR / Link /
// Image) fired in the tiny window before it resolves used to be a silent no-op
// (the readiness-gated core hooks degrade to `newSource === source`). The
// dispatch layer now warms the core on demand and re-runs the splice once it's
// ready, so the action always lands — exercised here against `formatCommands`
// with a controllable readiness fake.

import { describe, it, expect, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { installRangeRectStubs } from '@sprigedit/editor/test-preset';
import { formatCommands } from './floating-toolbar-dispatch';
import type { EditResult, FloatingToolbarOptions, InsertTemplate, ToolbarRange } from './floating-toolbar-types';

// The deferred (warm-then-insert) splice mounts the view into the DOM, so a
// later `requestAnimationFrame` measure runs; jsdom doesn't implement
// `Range.getClientRects`, so install the shared rect stubs (#1018 test note).
installRangeRectStubs();

const IDLE = {
  bold: false,
  italic: false,
  strike: false,
  highlight: false,
  inlineCode: false,
  inLink: false,
  headingLevel: 0,
  inBlockQuote: false,
  inCodeFence: false,
  listKind: 'none' as const,
};

/** A live (warm) `insert_template`: splices a `---` block at the caret. */
const liveInsert = (source: string, range: ToolbarRange, template: InsertTemplate): EditResult => {
  if (template !== 'horizontalRule') return { newSource: source, selection: range };
  const insert = '\n\n---\n';
  const newSource = source.slice(0, range.start) + insert + source.slice(range.end);
  const caret = range.start + insert.length;
  return { newSource, selection: { start: caret, end: caret } };
};

/**
 * Build toolbar options whose readiness is controlled by `ready`. While cold the
 * core hooks degrade (no-op `newSource === source`); `whenReady` flips the flag
 * the way the real singleton warm does and counts how many times it's invoked so
 * the test can assert a single shared init across concurrent callers.
 */
const coldCore = () => {
  const state = { ready: false };
  const warmCalls = { count: 0 };
  let inflight: Promise<void> | null = null;
  const insertTemplate = vi.fn((source: string, range: ToolbarRange, template: InsertTemplate): EditResult =>
    state.ready ? liveInsert(source, range, template) : { newSource: source, selection: range },
  );
  const opts: FloatingToolbarOptions = {
    selectionContext: () => IDLE,
    toggleInline: (source, range) => ({ newSource: source, selection: range }),
    toggleBlock: (source, range) => ({ newSource: source, selection: range }),
    insertTemplate,
    isReady: () => state.ready,
    // Singleton warm: concurrent callers share one in-flight promise and one
    // "init" — the same de-dup the production `whenEditorCoreReady` provides.
    whenReady: () => {
      inflight ??= (async () => {
        warmCalls.count += 1;
        await Promise.resolve();
        state.ready = true;
      })();
      return inflight;
    },
  };
  return { opts, state, warmCalls, insertTemplate };
};

// Mounted into document.body so the deferred (warm-then-insert) splice's
// `view.dom.isConnected` guard sees a live editor — the production case. The
// caret sits at end-of-doc so the `---` block splices after the text.
const view = (doc: string): EditorView =>
  new EditorView({
    state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [] }),
    parent: document.body,
  });

describe('cold-core Insert warms then lands (#1018)', () => {
  it('warm core: inserts synchronously, no warm kicked', () => {
    const { opts, state, warmCalls } = coldCore();
    state.ready = true; // already warm
    const v = view('hi');
    formatCommands(opts).horizontalRule(v);
    expect(v.state.doc.toString()).toBe('hi\n\n---\n');
    expect(warmCalls.count).toBe(0);
    v.destroy();
  });

  it('cold core: does NOT drop the insert — warms then lands', async () => {
    const { opts } = coldCore();
    const v = view('hi');
    const handled = formatCommands(opts).horizontalRule(v);
    // The command reports handled (key swallowed) even though nothing changed yet.
    expect(handled).toBe(true);
    expect(v.state.doc.toString()).toBe('hi'); // not synchronously
    // After the warm resolves, the splice re-runs against the live view.
    await vi.waitFor(() => expect(v.state.doc.toString()).toBe('hi\n\n---\n'));
    v.destroy();
  });

  it('cold core: concurrent inserts share ONE warm/init (no double-init)', async () => {
    const { opts, warmCalls } = coldCore();
    const v = view('hi');
    const cmds = formatCommands(opts);
    cmds.horizontalRule(v);
    cmds.horizontalRule(v);
    cmds.horizontalRule(v);
    await vi.waitFor(() => expect(warmCalls.count).toBeGreaterThan(0));
    // Exactly one init despite three cold inserts racing.
    expect(warmCalls.count).toBe(1);
    v.destroy();
  });

  it('cold core without `whenReady`: best-effort sync splice, no silent drop', () => {
    // A host that reports `isReady` but provides no on-demand warm: there's
    // nothing to await, so the command must still attempt the splice rather than
    // swallow the key. The cold core no-ops, so the command reports NOT handled
    // and the keymap falls through (the key is not silently dropped).
    const { insertTemplate } = coldCore();
    // A host that reports readiness (cold) but offers no `whenReady` to await.
    const noWarm: FloatingToolbarOptions = {
      selectionContext: () => IDLE,
      toggleInline: (source, range) => ({ newSource: source, selection: range }),
      toggleBlock: (source, range) => ({ newSource: source, selection: range }),
      insertTemplate,
      isReady: () => false,
    };
    const v = view('hi');
    const handled = formatCommands(noWarm).horizontalRule(v);
    expect(insertTemplate).toHaveBeenCalled();
    expect(handled).toBe(false);
    expect(v.state.doc.toString()).toBe('hi');
    v.destroy();
  });

  it('cold core: re-running after warm against a destroyed view does not throw', async () => {
    const { opts } = coldCore();
    const v = view('hi');
    formatCommands(opts).horizontalRule(v);
    v.destroy(); // disconnect before the warm resolves
    // The deferred splice guards on isConnected, so this just settles cleanly.
    await Promise.resolve();
    await Promise.resolve();
    expect(opts.isReady?.()).toBe(true);
  });
});
