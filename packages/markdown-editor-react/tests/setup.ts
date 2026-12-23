import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { initEditorCoreSyncForTests } from '@sprigedit/editor/test-init';

// The GFM table model now lives in the Rust editor core (#722), bridged through
// `@sprigedit/editor`/`@sprigedit/editor-wasm`; the table widget calls it
// synchronously while mounted. Apps init the wasm core at boot via
// `@sprigedit/editor`'s `initEditorCore()`; under jsdom we instantiate the
// committed artifact synchronously so `TableWidget` and friends work in
// component tests.
initEditorCoreSyncForTests();

// CodeMirror 6 (used by <MarkdownEditor>) observes its scroller via
// ResizeObserver, which jsdom doesn't implement. A no-op stub lets the editor
// mount headlessly; layout-dependent behaviour is covered by Playwright.
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    // Accept the observer callback so the stub structurally matches the DOM
    // ResizeObserver constructor (CodeMirror instantiates it with one).
    constructor(_callback: ResizeObserverCallback) {}
    observe(_target: Element, _options?: ResizeObserverOptions): void {}
    unobserve(_target: Element): void {}
    disconnect(): void {}
  };
}

// Reset Web Storage and the theme attribute between tests so persisted
// preferences from one test don't leak into the next. @testing-library/react
// auto-runs cleanup() via its own global afterEach when vitest exposes the hook.
afterEach(() => {
  if (typeof localStorage !== 'undefined') localStorage.clear();
  if (typeof document !== 'undefined') delete document.documentElement.dataset.theme;
});
