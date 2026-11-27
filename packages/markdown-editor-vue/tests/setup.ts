// CodeMirror 6 observes its scroller via ResizeObserver, which jsdom doesn't
// implement. A no-op stub lets the editor mount headlessly; layout-dependent
// behaviour is covered by Playwright.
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
