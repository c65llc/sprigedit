// Shared vitest setup helpers (#746). The five suite apps
// (tasks/sosta/wiki/drafts/edit) plus `@amicus/ui` repeated the same jsdom
// shims and Web-Storage teardown in their `tests/setup.ts`, with small drifts.
// This module centralizes the common pieces as composable helpers so each
// app's setup is a few compose-calls; app-specific shims (e.g. tasks's
// virtualizer `offsetHeight`) stay in the app's own setup file.
//
// Lives in `@sprigedit/editor` (alongside `test-init`) because the editor mock
// stubs *this* package's surface and every consumer already depends on
// `@sprigedit/editor`. Imports `vitest` types only; the editor mock is returned as
// a plain factory so callers pass it straight to `vi.mock('@sprigedit/editor', …)`
// (vitest hoists `vi.mock`, but its factory runs lazily, so the imported helper
// is callable at mock time).

import { afterEach } from 'vitest';

/**
 * No-op `ResizeObserver` for jsdom. CodeMirror 6 (inside `<MarkdownEditor>`)
 * observes its scroller via `ResizeObserver`, which jsdom doesn't implement; the
 * stub lets the editor mount headlessly. The constructor accepts the observer
 * callback so it structurally matches the DOM constructor CodeMirror calls.
 * Idempotent: a real/already-installed `ResizeObserver` is left untouched.
 */
export const installResizeObserverStub = (): void => {
  if (typeof globalThis.ResizeObserver !== 'undefined') return;
  globalThis.ResizeObserver = class {
    constructor(_callback: ResizeObserverCallback) {}
    observe(_target: Element, _options?: ResizeObserverOptions): void {}
    unobserve(_target: Element): void {}
    disconnect(): void {}
  };
};

const EMPTY_RECT: DOMRect = {
  x: 0,
  y: 0,
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
  toJSON: () => ({}),
};

/**
 * Stub `Range.getClientRects` / `getBoundingClientRect` for jsdom. CodeMirror
 * reads text-node rects to measure layout; jsdom implements neither, so the
 * editor would throw an unhandled measure error on mount. Real layout/caret
 * behaviour is covered by Playwright e2e. Idempotent.
 */
export const installRangeRectStubs = (): void => {
  // Stub each method independently — CodeMirror calls either, and a mixed jsdom
  // env may implement one but not the other, so an early "both exist" return
  // would leave the missing one unstubbed.
  const emptyList = Object.assign([], { item: () => null }) as unknown as DOMRectList;
  if (typeof Range.prototype.getClientRects !== 'function') {
    Range.prototype.getClientRects = (): DOMRectList => emptyList;
  }
  if (typeof Range.prototype.getBoundingClientRect !== 'function') {
    Range.prototype.getBoundingClientRect = (): DOMRect => EMPTY_RECT;
  }
};

/**
 * Register an `afterEach` that clears Web Storage between tests so state from
 * one test (draft entries, onboarding flags, theme) doesn't leak into the next.
 * `@testing-library/react` already auto-runs `cleanup()` via its own global
 * `afterEach`; this only handles the storage side.
 */
export const clearStorageAfterEach = (): void => {
  afterEach(() => {
    if (typeof localStorage !== 'undefined') localStorage.clear();
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear();
  });
};

/**
 * The `@sprigedit/editor` mock used by suites that DON'T init the real wasm core
 * (sosta/tasks). The wasm editor core can't instantiate under jsdom, and boot
 * eagerly warms it, so the whole module is stubbed to inert no-ops; Visual-mode
 * wiring renders without calling the core (`createVisualMode` yields empty
 * segments). Editor-core behaviour is covered by `@amicus/ui` + `@sprigedit/editor`
 * own tests and Playwright e2e.
 *
 * Pass the result straight to `vi.mock('@sprigedit/editor', editorCoreMock)`. Set
 * `withToolbarCore: true` for hosts that mount the floating toolbar (#647) and
 * therefore reference `createToolbarCore` (tasks).
 */
export const editorCoreMock = (options: { withToolbarCore?: boolean } = {}): Record<string, unknown> => {
  const base: Record<string, unknown> = {
    initEditorCore: () => Promise.resolve(),
    // Boot warms the core off the critical path (#735); inert under jsdom.
    warmEditorCore: () => undefined,
    // Visual-mode hosts re-segment when the core becomes ready (#735). The stub
    // never fires (the mocked core is always "not ready"); return a no-op cleanup.
    onEditorCoreReady: () => () => undefined,
    segmentForEditor: () => [],
    createVisualMode: (renderBlock: (s: string) => string) => ({ segment: () => [], renderBlock }),
    // Rich (seamless Visual) mode (#626/#1075/#1098). Under jsdom the core is
    // never ready, so `richProjection` yields `null` (the block stays raw,
    // editable source) — but the host's `taskCapture`/`resolveFacet` options are
    // threaded through so a test can still observe what was wired.
    createRichMode: (renderBlock: (s: string) => string, opts: { resolveFacet?: (token: string) => unknown } = {}) => ({
      segment: () => [],
      renderBlock,
      richProjection: () => null,
      ...(opts.resolveFacet !== undefined ? { resolveFacet: opts.resolveFacet } : {}),
    }),
    toCmBlocks: () => [],
  };
  if (options.withToolbarCore) {
    // Floating-toolbar core hooks (#647): return the same NEUTRAL shapes the real
    // core degrades to (#735), not `null` — `@amicus/ui`'s toolbar reads
    // `ctx.bold` etc. and applies the toggle's `newSource`/`selection`, so a
    // `null` would throw if the extension is exercised under jsdom.
    base.createToolbarCore = () => ({
      selectionContext: () => ({
        bold: false,
        italic: false,
        strike: false,
        inlineCode: false,
        inLink: false,
        headingLevel: 0,
        inBlockQuote: false,
        inCodeFence: false,
        listKind: 'none',
      }),
      toggleInline: (source: string, range: unknown) => ({ newSource: source, selection: range }),
      toggleBlock: (source: string, range: unknown) => ({ newSource: source, selection: range }),
      insertTemplate: (source: string, range: unknown) => ({ newSource: source, selection: range }),
    });
  }
  return base;
};
