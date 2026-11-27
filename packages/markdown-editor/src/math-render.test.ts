// The TeX renderer's FAILURE policy (design 014 · 3). Half-written TeX is the
// normal condition of writing TeX, so these are the tests that matter: a
// renderer that simply reflected the current parse would pass a "renders a
// formula" test and still flash, jump and reflow on every keystroke.
//
// Driven against an injected fake runtime — the real KaTeX is exercised in the
// browser, and pulling it into a unit test would make the lazy-load this module
// exists to protect meaningless.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MathIsland, MATH_IDLE_MS, faultLine, renderMath, __setKatexForTests } from './math-render';

/** A fake runtime: anything containing `!` fails to parse. */
const fake = {
  renderToString: (tex: string) => {
    if (tex.includes('!')) throw new Error('KaTeX parse error: Undefined control sequence at position 4: \\bad');
    return `<span class="katex">${tex}</span>`;
  },
};

beforeEach(() => {
  __setKatexForTests(fake);
  vi.useRealTimers();
});

describe('renderMath', () => {
  it('returns sanitized HTML for TeX that parses', async () => {
    const r = await renderMath('x = 1', true);
    expect(r.html).toContain('katex');
    expect(r.error).toBeNull();
  });

  it('reports a fault instead of throwing, because failing is an ordinary state', async () => {
    const r = await renderMath('\\bad!', true);
    expect(r.html).toBeNull();
    expect(r.error).toBe('Undefined control sequence');
  });
});

describe('faultLine', () => {
  it('keeps the sentence a writer can act on and drops the rest', () => {
    // The prefix is noise in a one-line strip, and the trailing source echo
    // duplicates what is already on screen two lines below.
    expect(faultLine(new Error("KaTeX parse error: Expected 'EOF', got '}' at position 12: x^{1}}"))).toBe(
      "Expected 'EOF', got '}'",
    );
  });
});

describe('MathIsland — the three rules that hold the screen still', () => {
  it('shows its own TeX before any successful parse, not an empty box', () => {
    const island = new MathIsland('\\bad!', true);
    expect(island.dom.textContent).toContain('\\bad!');
    island.dispose();
  });

  it('renders on mount and clears the fault strip', async () => {
    const island = new MathIsland('x = 1', true);
    await island.renderNow();
    expect(island.dom.querySelector('.katex')).not.toBeNull();
    expect(island.dom.dataset.state).toBe('ok');
    island.dispose();
  });

  it('KEEPS the last good render when the next parse fails', async () => {
    const island = new MathIsland('x = 1', true);
    await island.renderNow();
    const good = island.dom.querySelector('.au-math__render')?.innerHTML;

    island.update('x = 1 \\bad!');
    await island.renderNow();

    // Rule 2: the render is replaced only on SUCCESS — so the formula on screen
    // is still the last one that parsed, dimmed rather than blanked.
    expect(island.dom.querySelector('.au-math__render')?.innerHTML).toBe(good);
    expect(island.dom.dataset.state).toBe('fault');
    expect(island.dom.querySelector('.au-math__fault')?.textContent).toContain('showing the last good render');
    island.dispose();
  });

  it('recovers silently once the TeX parses again', async () => {
    const island = new MathIsland('x = 1', true);
    await island.renderNow();
    island.update('\\bad!');
    await island.renderNow();
    island.update('y = 2');
    await island.renderNow();
    expect(island.dom.dataset.state).toBe('ok');
    expect((island.dom.querySelector('.au-math__fault') as HTMLElement).hidden).toBe(true);
    island.dispose();
  });

  it('waits for idle rather than re-rendering per keystroke', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(fake, 'renderToString');
    const island = new MathIsland('x', true);
    spy.mockClear();
    // Five keystrokes in quick succession — the whole point is that they cost
    // ONE parse between them, not five.
    for (const tex of ['x ', 'x =', 'x = ', 'x = 1', 'x = 12']) island.update(tex);
    await vi.advanceTimersByTimeAsync(MATH_IDLE_MS - 1);
    expect(spy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('x = 12', expect.anything());
    island.dispose();
    spy.mockRestore();
  });

  it('does nothing at all when the TeX is unchanged', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(fake, 'renderToString');
    const island = new MathIsland('x = 1', true);
    spy.mockClear();
    island.update('x = 1');
    await vi.advanceTimersByTimeAsync(MATH_IDLE_MS * 2);
    expect(spy).not.toHaveBeenCalled();
    island.dispose();
    spy.mockRestore();
  });

  it('drops a stale render so a slow parse cannot overwrite a newer one', async () => {
    const island = new MathIsland('x = 1', true);
    const slow = island.renderNow();
    island.update('y = 2');
    await island.renderNow();
    await slow;
    expect(island.dom.querySelector('.au-math__render')?.textContent).toContain('y = 2');
    island.dispose();
  });

  it('gives an inline formula no fault strip — a sentence has no room for one', async () => {
    const island = new MathIsland('\\bad!', false);
    await island.renderNow();
    // The element exists for symmetry but CSS hides it inline; what matters is
    // that the characters survive and nothing was blanked.
    expect(island.dom.textContent).toContain('\\bad!');
    expect(island.dom.className).toContain('au-math--inline');
    island.dispose();
  });
});
