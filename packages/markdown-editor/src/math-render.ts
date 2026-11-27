// TeX rendering and — the part that matters more — its FAILURE state
// (design 014 · 3, wave 3).
//
// Half-written TeX is the normal condition of writing TeX. A renderer that
// simply reflects the current parse would flash, jump and reflow the paragraph
// on every keystroke, which is worse than not rendering at all. So this module
// is built around three rules that hold the screen still:
//
//   1. Re-render on **400ms idle**, never per keystroke.
//   2. Replace the render only when the new parse **succeeds**.
//   3. Hold the block's **height at the last good render** while a parse is
//      failing, so a briefly-invalid formula cannot shorten the block and
//      scroll the document out from under the caret.
//
// A formula mid-typing is not an error and never takes `--danger` — that hue is
// reserved for destruction. It takes `--warn-ink` on a `--warn-wash` strip, the
// same calm "couldn't render" line design 012 gave the mermaid island.

import DOMPurify from 'dompurify';
import { loadKatex, type KatexApi } from './katex-loader';
import './math-render.css';

/** The idle the renderer waits for before re-parsing. */
export const MATH_IDLE_MS = 400;

/** How far a stale render dims while its successor is failing to parse. */
const STALE_OPACITY = '0.55';

/** The resolved runtime, or `null` until a document with math asks for it. */
let katex: KatexApi | null = null;
let loading: Promise<KatexApi> | null = null;

/** @internal Inject a fake runtime (tests) or clear it (`null`). */
export const __setKatexForTests = (api: KatexApi | null): void => {
  katex = api;
  loading = null;
};

/** Whether the runtime has been fetched. A document with no math never has. */
export const isMathRuntimeLoaded = (): boolean => katex !== null;

/** Fetch the runtime once; concurrent callers share the one in-flight import. */
const runtime = async (): Promise<KatexApi> => {
  if (katex !== null) return katex;
  loading ??= loadKatex().then((api) => {
    katex = api;
    return api;
  });
  return loading;
};

/** What one render attempt produced. */
export interface MathRender {
  /** Sanitized HTML, or `null` when the TeX did not parse. */
  readonly html: string | null;
  /** One line naming the fault, or `null` on success. */
  readonly error: string | null;
}

/**
 * KaTeX's own message, trimmed to the one sentence a writer can act on.
 *
 * Its errors read `KaTeX parse error: Expected 'EOF', got '}' at position 12: …`
 * — the prefix is noise in a one-line strip, and the trailing source echo
 * duplicates what is already on screen two lines below.
 */
export const faultLine = (err: unknown): string => {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/^KaTeX parse error:\s*/, '')
    .replace(/\s*at position \d+:[\s\S]*$/, '')
    .trim();
};

/**
 * Render one formula. Returns `{ html: null }` when the TeX does not parse —
 * never throws, because a failing parse is an ordinary state here, not an
 * exception.
 *
 * The output crosses the same sanitization boundary as every other rendered
 * fragment in this package (#763). KaTeX runs with `trust: false` and emits no
 * scriptable markup, so this is belt-and-braces rather than the only line of
 * defence — but the boundary is the invariant the guard test protects, and a
 * second renderer must not be the exception to it.
 */
export const renderMath = async (tex: string, displayMode: boolean): Promise<MathRender> => {
  const api = await runtime();
  try {
    const raw = api.renderToString(tex, {
      displayMode,
      throwOnError: true,
      trust: false,
      strict: false,
      output: 'html',
    });
    return { html: DOMPurify.sanitize(raw, { USE_PROFILES: { html: true } }), error: null };
  } catch (err: unknown) {
    return { html: null, error: faultLine(err) };
  }
};

/**
 * A live formula: a DOM node that re-renders on idle and never flashes.
 *
 * The caller owns the node and feeds it TeX; this owns the debounce, the
 * last-good render, and the height hold. Everything the design's failure rules
 * ask for lives in `apply`, in one place, so the block and inline surfaces
 * cannot drift apart on it.
 */
export class MathIsland {
  /** The rendered formula (or, before any successful parse, the raw TeX). */
  readonly dom: HTMLElement;
  private readonly strip: HTMLElement;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private tex: string;
  /** The last TeX that PARSED. `null` until one does — the never-parsed case. */
  private lastGood: string | null = null;
  /** Serialises overlapping renders so a slow one cannot land after a fast one. */
  private seq = 0;

  constructor(
    tex: string,
    readonly displayMode: boolean,
  ) {
    this.tex = tex;
    this.dom = document.createElement(displayMode ? 'div' : 'span');
    this.dom.className = displayMode ? 'au-math au-math--block' : 'au-math au-math--inline';

    const render = document.createElement(displayMode ? 'div' : 'span');
    render.className = 'au-math__render';
    // Until the first successful parse there is no render to show, so the block
    // shows its own TeX at its own width: raw text, contained — not a broken
    // graphic, and not an empty box either.
    render.textContent = tex;
    this.dom.append(render);

    this.strip = document.createElement(displayMode ? 'div' : 'span');
    this.strip.className = 'au-math__fault';
    this.strip.hidden = true;
    this.dom.append(this.strip);
  }

  /** The element the rendered HTML is written into. */
  private get render(): HTMLElement {
    return this.dom.firstElementChild as HTMLElement;
  }

  /** Feed new TeX. Schedules a re-render on idle; identical TeX is a no-op. */
  update(tex: string): void {
    if (tex === this.tex) return;
    this.tex = tex;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.apply();
    }, MATH_IDLE_MS);
  }

  /** Render now, skipping the idle wait — the mount path. */
  async renderNow(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.apply();
  }

  /** Stop any pending work. Call from the widget's `destroy`. */
  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.seq += 1;
  }

  private async apply(): Promise<void> {
    const tex = this.tex;
    const ticket = (this.seq += 1);
    const result = await renderMath(tex, this.displayMode);
    // A later update already superseded this render; dropping it is what keeps
    // a slow parse from overwriting a newer one.
    if (ticket !== this.seq) return;

    if (result.html !== null) {
      // Rule 2: the render is replaced only on SUCCESS.
      // `result.html` came back from `renderMath`, which sanitizes with
      // DOMPurify before returning; KaTeX itself runs with `trust: false`.
      // audited-sink: DOMPurify.sanitize(...) in `renderMath` above (#763).
      this.render.innerHTML = result.html;
      this.render.style.opacity = '';
      this.render.style.minHeight = '';
      this.lastGood = tex;
      this.strip.hidden = true;
      this.dom.dataset.state = 'ok';
      return;
    }

    // Rule 3: hold the last good render at its last good height. Measured
    // BEFORE anything changes, so a formula that is briefly invalid cannot
    // shorten the block and scroll the document under the caret.
    if (this.lastGood !== null && this.displayMode) {
      const held = this.render.getBoundingClientRect().height;
      if (held > 0) this.render.style.minHeight = `${String(Math.round(held))}px`;
    }
    if (this.lastGood === null) {
      // Never parsed: there is no render to hold, so show the TeX itself.
      this.render.textContent = tex;
    }
    this.render.style.opacity = STALE_OPACITY;
    this.strip.hidden = false;
    this.strip.textContent =
      this.lastGood === null ? result.error : `${result.error ?? 'could not render'} — showing the last good render`;
    this.dom.dataset.state = 'fault';
  }
}
