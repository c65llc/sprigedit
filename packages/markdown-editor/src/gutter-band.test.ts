import { describe, it, expect } from 'vitest';
import { gutterBandWidth } from './gutter-band';

// The web half of the `Line-number gutter` row's placement ruling (#2760): the
// reading column's inset floor rises to meet the band, so the numbers can never
// be drawn over the first characters of a line.
//
// **What this file can and cannot assert.** The formula is pure and belongs
// here. The PIXELS do not: jsdom has no layout, so a measured advance is zero
// and every case would collapse onto the floor — which is exactly why the
// overlap survived four implementations and was found by looking at a phone.
// Sprig Edit's `gutter-band.spec.ts` e2e is the assertion that fails without
// the fix; this one pins the arithmetic the three engines have to share.
describe('gutterBandWidth', () => {
  // macOS's own numbers, so a document that needs 52px on a Mac needs 52px here
  // (`LineNumberGutterView.bandWidth` — digits × the mono "9" advance, padded by
  // the gap on both sides, floored at 44).
  const advance = 9;
  const gap = 8;
  const floor = 44;

  it('floors short documents at the band floor', () => {
    // One, two and three digits all sit under the floor: 3 × 9 + 16 = 43.
    expect(gutterBandWidth(1, advance, gap, floor)).toBe(44);
    expect(gutterBandWidth(99, advance, gap, floor)).toBe(44);
    expect(gutterBandWidth(999, advance, gap, floor)).toBe(44);
  });

  it('widens past the floor at four digits — the case #2760 asked about', () => {
    // 4 × 9 + 16 = 52, which is what Chromium measured on a 1501-line document.
    expect(gutterBandWidth(1000, advance, gap, floor)).toBe(52);
    expect(gutterBandWidth(1501, advance, gap, floor)).toBe(52);
  });

  it('keeps widening at five digits rather than clipping', () => {
    // #2021 raised the floor so 99 → 100 would not clip; the same argument runs
    // out at four digits unless the width keeps tracking the count.
    expect(gutterBandWidth(10_000, advance, gap, floor)).toBe(61);
  });

  it('treats a zero- or negative-line document as one line', () => {
    // `doc.lines` is never below 1, but the floor is what a caller gets if it
    // ever is — never a band narrower than the one the CSS falls back to.
    expect(gutterBandWidth(0, advance, gap, floor)).toBe(44);
    expect(gutterBandWidth(-3, advance, gap, floor)).toBe(44);
  });

  it('is the floor when there is nothing to measure', () => {
    // The headless case the plugin declines to publish in: an advance of zero
    // would otherwise claim a 16px band and the column would inset to 16.
    expect(gutterBandWidth(5000, 0, gap, floor)).toBe(44);
  });
});
