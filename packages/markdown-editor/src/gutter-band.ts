import { ViewPlugin, type PluginValue, type ViewUpdate, type EditorView } from '@codemirror/view';
import { Facet, type Extension } from '@codemirror/state';

/**
 * The line-number band's width, published to the cascade.
 *
 * **Why this exists at all.** The `Line-number gutter` row rules that the band
 * OVERLAYS the reading column's inset rather than taking a column of its own,
 * and that **the inset floor rises to meet the band** — macOS's arrangement,
 * where `ProjectionEditor.updateSheetInset` uses `LineNumberGutterView.bandWidth`
 * as its side-padding floor. CSS cannot do that half on its own: the band's
 * width depends on the document's digit count, and the column's padding is on a
 * different element. So the width is computed here and read there, which is the
 * same shape as the Swift, in a different engine.
 *
 * **It is published in EVERY mode, and that is the point.** ⌘E is a reveal, not
 * a navigation: Source and the rendered modes share one left edge, pinned by
 * `seamless.spec.ts`. Visual has no band, but it must be inset as though it had
 * one, or the fix for the overlap becomes a new defect where the text jumps on
 * a mode toggle. The digit count is a property of the DOCUMENT, which is the
 * same in both — so this plugin never asks what mode it is in.
 *
 * ⚠️ The property name is spelled as a LITERAL at both call sites below rather
 * than substituted from this constant, and that is deliberate:
 * `check-dangling-properties.mjs` counts a `setProperty('--x', …)` as the
 * declaration of a property CSS only reads, and it reads literals. Behind a
 * constant it reported "declared nowhere" — correctly, since it cannot follow
 * an identifier — and a gate that cannot see a declaration is a gate that fails
 * the next person for the right reason at the wrong time.
 */
export const GUTTER_BAND_WIDTH = '--gutter-band-w';

/**
 * **Whether the reader has the band at all** — "Show line numbers in Source"
 * (#2929). Stated by `editorModeExtension` in every mode, because the answer
 * moves the inset floor in every mode: with the band off there is nothing for
 * the column to clear, so the published width is `0px` and the shared
 * `max(--page-inset-x, …)` expression falls back to the inset in Visual and
 * Source alike — the first line's x still holds across ⌘E. Unstated means ON,
 * which is every host without the setting.
 */
export const gutterBandEnabled = Facet.define<boolean, boolean>({
  combine: (values) => values.every(Boolean),
});

/** The band's floor, declared in `gutter-band.css`. Read, never restated. */
const GUTTER_BAND_FLOOR = '--gutter-band-floor';

/** The gap between a number's right edge and the text edge, on both sides. */
const GUTTER_BAND_GAP = '--space-2';

/** Digits measured at once, so one layout read serves the whole advance. */
const PROBE = '0000000000';

/**
 * The band width a document of `lines` lines needs: its digit count times the
 * mono advance, padded by the gap on both sides, floored.
 *
 * The twin of `LineNumberGutterView.bandWidth` (`LineNumberGutter.swift`) and of
 * the iOS one beside it — same formula, same three inputs, so a document that
 * needs 52px on a Mac needs 52px here.
 */
export const gutterBandWidth = (lines: number, digitAdvance: number, gap: number, floor: number): number => {
  const digits = String(Math.max(1, Math.trunc(lines))).length;
  return Math.max(floor, digits * digitAdvance + 2 * gap);
};

/** A custom property's value in px, or `null` when it is absent or not a length. */
const pxProperty = (host: HTMLElement, name: string): number | null => {
  const raw = host.ownerDocument.defaultView?.getComputedStyle(host).getPropertyValue(name).trim();
  if (raw === undefined || !raw.endsWith('px')) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

/**
 * The advance of one digit at the band's own measure.
 *
 * Measured rather than tabulated, for the reason macOS caches
 * `("9" as NSString).size(...)` rather than writing a number: the mono face is a
 * token and the size is a token, and a number here would be a third copy that
 * nothing checks. The probe states both explicitly instead of inheriting them,
 * because in Visual mode the scroller is NOT mono and the answer must not
 * change with the mode.
 */
const measureDigitAdvance = (host: HTMLElement): number => {
  const probe = host.ownerDocument.createElement('span');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText =
    'position:absolute;top:0;left:-9999px;visibility:hidden;pointer-events:none;' +
    'white-space:pre;font-family:var(--font-mono);font-size:var(--fs-list)';
  probe.textContent = PROBE;
  host.appendChild(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width / PROBE.length;
};

class GutterBandPlugin implements PluginValue {
  private digits = 0;
  private destroyed = false;
  private readonly density: MutationObserver | undefined;

  constructor(private readonly view: EditorView) {
    this.publish();
    // Re-measure once the webfont has actually arrived: the first measurement
    // can land against the fallback face, and a band sized to the wrong advance
    // is exactly the overlap this publishes to prevent.
    void this.view.dom.ownerDocument.fonts?.ready.then(() => {
      this.publish(true);
    });

    // **The width is a function of the DENSITY as well as the digit count.**
    // `--space-2` is the gap on both sides of the number and it rides the axis
    // (`--size-tight-2` at Compact, `--size-loose-2` at Relaxed), so a density
    // change makes the band's padding — and therefore the width the column has
    // to clear — change with no document edit behind it. Density is stamped on
    // `<html>` and never remounts the editor, so without this the published
    // width stays at the old density's value while the band redraws at the new
    // one, and a four-digit band walks back over the words.
    const root = this.view.dom.ownerDocument.documentElement;
    this.density = new MutationObserver(() => {
      this.publish(true);
    });
    this.density.observe(root, { attributes: true, attributeFilter: ['data-density'] });
  }

  update(u: ViewUpdate): void {
    if (u.startState.facet(gutterBandEnabled) !== u.state.facet(gutterBandEnabled)) this.publish(true);
    else if (u.docChanged) this.publish();
  }

  destroy(): void {
    this.destroyed = true;
    this.density?.disconnect();
    this.view.dom.style.removeProperty('--gutter-band-w');
  }

  /**
   * Republish when the digit count changes — not on every keystroke. A document
   * crosses 9 → 10 → 100 → 1000 lines a handful of times in its life, and this
   * costs a forced layout each time it runs.
   */
  private publish(force = false): void {
    if (this.destroyed) return;
    const host = this.view.dom;
    // Switched off: no band, so no floor to raise. Published as an explicit
    // zero rather than removed — removed, the CSS falls back to the 44px floor,
    // which is the band's width and not the absence of one.
    if (!this.view.state.facet(gutterBandEnabled)) {
      this.digits = 0;
      host.style.setProperty('--gutter-band-w', '0px');
      return;
    }
    const digits = String(Math.max(1, this.view.state.doc.lines)).length;
    if (!force && digits === this.digits) return;
    this.digits = digits;

    const floor = pxProperty(host, GUTTER_BAND_FLOOR);
    const gap = pxProperty(host, GUTTER_BAND_GAP);
    const advance = measureDigitAdvance(host);
    // No cascade to read and nothing to measure — a headless DOM, where there is
    // no layout to be wrong about. Publish nothing and let the CSS fall back to
    // the floor, rather than publishing a number measured from no font.
    if (floor === null || gap === null || !(advance > 0)) {
      host.style.removeProperty('--gutter-band-w');
      return;
    }
    host.style.setProperty('--gutter-band-w', `${gutterBandWidth(this.view.state.doc.lines, advance, gap, floor)}px`);
  }
}

/** Publishes {@link GUTTER_BAND_WIDTH} on the editor, in every mode. */
export const gutterBand: Extension = ViewPlugin.fromClass(GutterBandPlugin);
