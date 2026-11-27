import { describe, it, expect, vi, afterEach } from 'vitest';
import { overflowOf, attachScrollblock } from './scrollblock';

describe('overflowOf', () => {
  it('reports none when the content fits', () => {
    expect(overflowOf(0, 300, 300)).toBe('none');
    expect(overflowOf(0, 300, 250)).toBe('none');
  });

  it('reports end at the start of an overflowing scroller', () => {
    expect(overflowOf(0, 300, 900)).toBe('end');
  });

  it('reports both in the middle', () => {
    expect(overflowOf(120, 300, 900)).toBe('both');
  });

  it('reports start at the end', () => {
    expect(overflowOf(600, 300, 900)).toBe('start');
  });

  it('tolerates sub-pixel rounding at either edge', () => {
    // Fractional layout is the norm at a zoom level or a fractional DPR; a
    // scroller one rounding error from its end must not keep claiming there is
    // more to the right.
    expect(overflowOf(0.4, 300, 900)).toBe('end');
    expect(overflowOf(599.6, 300, 900)).toBe('start');
    expect(overflowOf(0, 300, 300.5)).toBe('none');
  });
});

// A DOM scroller is inert in jsdom (no layout), so drive the metrics directly.
const makeScroller = (clientWidth: number, scrollWidth: number) => {
  const host = document.createElement('div');
  const scroller = document.createElement('pre');
  Object.defineProperty(scroller, 'clientWidth', { value: clientWidth, configurable: true });
  Object.defineProperty(scroller, 'scrollWidth', { value: scrollWidth, configurable: true });
  scroller.scrollLeft = 0;
  host.appendChild(scroller);
  document.body.appendChild(host);
  return { host, scroller };
};

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('attachScrollblock', () => {
  it('publishes the initial state so the fades are right before any scroll', () => {
    const { host, scroller } = makeScroller(300, 900);
    attachScrollblock(host, scroller);
    expect(host.dataset.sb).toBe('end');
  });

  it('updates on scroll', () => {
    const { host, scroller } = makeScroller(300, 900);
    attachScrollblock(host, scroller);
    scroller.scrollLeft = 120;
    scroller.dispatchEvent(new Event('scroll'));
    expect(host.dataset.sb).toBe('both');
    scroller.scrollLeft = 600;
    scroller.dispatchEvent(new Event('scroll'));
    expect(host.dataset.sb).toBe('start');
  });

  it('is idempotent — re-attaching does not stack listeners', () => {
    const { host, scroller } = makeScroller(300, 900);
    const add = vi.spyOn(scroller, 'addEventListener');
    attachScrollblock(host, scroller);
    attachScrollblock(host, scroller);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('teardown removes the listener and its published state', () => {
    const { host, scroller } = makeScroller(300, 900);
    const detach = attachScrollblock(host, scroller);
    detach();
    expect(host.dataset.sb).toBeUndefined();
    scroller.scrollLeft = 120;
    scroller.dispatchEvent(new Event('scroll'));
    expect(host.dataset.sb).toBeUndefined();
  });

  it('re-syncs on resize — a block can stop fitting without being scrolled', () => {
    // The window narrows, the density changes, a font loads late, the page
    // inset ramps at a breakpoint. Without the observer the fades would be
    // correct only until the first resize.
    const observed: Array<() => void> = [];
    class FakeRO {
      constructor(cb: () => void) {
        observed.push(cb);
      }
      observe(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', FakeRO);
    const { host, scroller } = makeScroller(900, 900);
    attachScrollblock(host, scroller);
    expect(host.dataset.sb).toBe('none');
    Object.defineProperty(scroller, 'clientWidth', { value: 300, configurable: true });
    observed[0]?.();
    expect(host.dataset.sb).toBe('end');
  });

  it('works without ResizeObserver rather than throwing', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const { host, scroller } = makeScroller(300, 900);
    expect(() => attachScrollblock(host, scroller)).not.toThrow();
    expect(host.dataset.sb).toBe('end');
  });
});
