// Scrollblock (design 013 · 2a/2b) — the shared treatment for any
// paragraph-level object that cannot wrap: a fenced code block, a table, a
// mermaid diagram.
//
// The rule the whole pass turns on: **inline content breaks, block content
// scrolls, and the page never widens.** Containment alone is not enough — a
// block that stops at its own edge with no signal is arguably worse than one
// that dragged the page, because the overflow is now *silently* unreachable.
// So a contained block is treated as a viewport, not a clipped box, and gets
// three things:
//
//   1. a head that PINS (outside the scroller), so a copy affordance never
//      scrolls out of reach — and copy always takes the whole block, never the
//      visible part;
//   2. an edge FADE on the side that has more, 16px in the block's own surface;
//   3. a persistent TRACK — a 3px rail, not an overlay scrollbar that vanishes
//      and takes the only "how much more" signal with it.
//
// Only (2) and (3) need script: which edges are live is scroll state, and CSS
// has no portable way to ask. Scroll-driven animations could express the fade
// declaratively but are Chromium-only, and Safari is a first-class target for
// this app — so a scroll listener sets `data-sb` and the stylesheet does the
// rest. Everything else is CSS.

/** Which edges have content beyond them: what the fades key off. */
export type ScrollblockOverflow = 'none' | 'start' | 'end' | 'both';

/** Sub-pixel slack: a scroller one rounding error from its end reads as "at the end". */
const EPSILON = 1;

/** The overflow state of a horizontal scroller, from its own metrics. */
export const overflowOf = (scrollLeft: number, clientWidth: number, scrollWidth: number): ScrollblockOverflow => {
  if (scrollWidth - clientWidth <= EPSILON) return 'none';
  const atStart = scrollLeft <= EPSILON;
  const atEnd = scrollLeft + clientWidth >= scrollWidth - EPSILON;
  if (atStart && atEnd) return 'none';
  if (atStart) return 'end';
  if (atEnd) return 'start';
  return 'both';
};

/**
 * Attach the fade/track state to one scroller, and keep it current.
 *
 * Writes `data-sb` (the {@link ScrollblockOverflow} value) on `host`, which the
 * stylesheet reads. Returns a teardown. Idempotent per element: re-attaching is
 * a no-op, so a re-render that re-enhances a tree does not stack listeners.
 */
export const attachScrollblock = (host: HTMLElement, scroller: HTMLElement): (() => void) => {
  if (host.dataset.sbAttached === 'true') return () => undefined;
  host.dataset.sbAttached = 'true';

  const sync = (): void => {
    host.dataset.sb = overflowOf(scroller.scrollLeft, scroller.clientWidth, scroller.scrollWidth);
  };

  scroller.addEventListener('scroll', sync, { passive: true });
  // A block can start fitting and stop fitting without ever being scrolled —
  // the window narrows, the density changes, a font loads late, the page inset
  // ramps at a breakpoint. Without this the fades would be correct only until
  // the first resize.
  const view = host.ownerDocument.defaultView;
  const observer = typeof view?.ResizeObserver === 'function' ? new view.ResizeObserver(sync) : null;
  observer?.observe(scroller);
  sync();

  return () => {
    scroller.removeEventListener('scroll', sync);
    observer?.disconnect();
    delete host.dataset.sbAttached;
    delete host.dataset.sb;
  };
};
