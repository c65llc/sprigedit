import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachEvenLines, type EvenLine, type EvenLinesOptions } from './even-lines';

// jsdom has no layout, so this fakes the least the module reads: every character
// is 10px wide, a paragraph is one long line for each `<br>`, and each space the
// core chose starts a new line.
const CHAR = 10;
let column = 200;
let resized: () => void = () => undefined;
let frames: (() => void)[] = [];
/** What a paragraph's real layout adds to each line, to make a plan miss. */
let overrun: (line: string) => number = () => 0;

/** Where each block starts, in viewport px. */
let topOf: (block: Element) => number = () => 0;
/** The idle work asked for, oldest first. */
let idle: (() => void)[] = [];
const scrollBy = vi.fn();

const box = (left: number, top: number, width: number): DOMRect =>
  ({ left, top, width, height: 16, right: left + width, bottom: top + 16 }) as DOMRect;

const textBox = (node: Text, from: number, to: number): DOMRect => {
  const block = node.parentElement!.closest('p, li')!;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let [x, line] = [0, 0];
  for (let at = walker.nextNode(); at !== null && at !== node; at = walker.nextNode()) {
    if (at.nodeName === 'BR' || (at instanceof Text && at.parentElement!.className === 'au-even-lines__break')) {
      [x, line] = [0, line + 1];
    } else if (at instanceof Text) x += at.length * CHAR;
  }
  return box(x + from * CHAR, line * 20, (to - from) * CHAR + overrun(node.data));
};

/** Break greedily, as the core would for a paragraph with nothing to even out. */
const greedy: EvenLinesOptions['breakLines'] = (words, { measure }) => {
  const lines: EvenLine[] = [];
  let [start, width] = [0, 0];
  words.forEach((word, i) => {
    if (i > start && width + word.width > measure) {
      lines.push({ start, end: i, wordSpacing: 1, letterSpacing: 0.5 });
      [start, width] = [i, 0];
    }
    width += word.width + word.spaceAfter;
  });
  return [...lines, { start, end: words.length, wordSpacing: 0, letterSpacing: 0 }];
};

const ready = (callback: () => void): (() => void) => {
  callback();
  return () => undefined;
};

const page = (html: string): HTMLElement => {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  return root;
};

const attach = (root: HTMLElement, options: Partial<EvenLinesOptions> = {}): (() => void) =>
  attachEvenLines(root, { breakLines: greedy, onReady: ready, ...options });

/** The text of each line, as the chosen spaces split it. */
const linesOf = (el: Element): string[] => {
  const lines = [''];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let at = walker.nextNode(); at !== null; at = walker.nextNode()) {
    if (at.nodeName === 'BR' || (at instanceof Text && at.parentElement!.className === 'au-even-lines__break')) {
      lines.push('');
    } else if (at instanceof Text) lines[lines.length - 1] += at.data;
  }
  return lines;
};

beforeEach(() => {
  column = 200;
  overrun = () => 0;
  topOf = () => 0;
  frames = [];
  idle = [];
  scrollBy.mockClear();
  Object.defineProperty(document, 'scrollingElement', { value: document.documentElement, configurable: true });
  Element.prototype.scrollBy = scrollBy;
  vi.stubGlobal('requestIdleCallback', (callback: () => void) => idle.push(callback));
  vi.stubGlobal('cancelIdleCallback', () => (idle = []));
  const real = window.getComputedStyle.bind(window);
  vi.stubGlobal('getComputedStyle', (el: HTMLElement) => ({
    direction: el.style.direction || 'ltr',
    textAlign: el.style.textAlign || 'start',
    whiteSpace: el.style.whiteSpace || 'normal',
    letterSpacing: el.style.letterSpacing || 'normal',
    wordSpacing: 'normal',
    fontSize: '16px',
    overflowY: el.style.overflowY || 'visible',
    display: real(el).display,
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe(): void {}
      disconnect(): void {
        resized = () => undefined;
      }
    },
  );
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []));
  Range.prototype.getBoundingClientRect = function () {
    return textBox(this.startContainer as Text, this.startOffset, this.endOffset);
  };
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => column);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('p, li')) return box(0, topOf(this), column);
    // The host's own box keeps its width when its padding moves the paragraphs.
    if (getComputedStyle(this).display !== 'inline') return box(0, 0, 500);
    const texts = document.createTreeWalker(this, NodeFilter.SHOW_TEXT);
    const first = textBox(texts.nextNode() as Text, 0, 0);
    const last = texts.lastChild() as Text | null;
    const text = last ?? (this.firstChild as Text);
    return box(first.left, first.top, textBox(text, 0, text.length).right - first.left);
  });
});

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  Reflect.deleteProperty(document, 'fonts');
  Reflect.deleteProperty(document, 'scrollingElement');
  Reflect.deleteProperty(Element.prototype, 'scrollBy');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const PROSE = 'one two three four five six seven eight';

describe('attachEvenLines', () => {
  it('breaks at the chosen spaces, adds the spacing, and leaves the text as it was', () => {
    const root = page(`<p>${PROSE}</p>`);
    attach(root);
    const p = root.querySelector('p')!;
    expect(linesOf(p)).toEqual(['one two three four', 'five six seven eight']);
    expect(p.textContent).toBe(PROSE);
    expect(p.querySelector('br')).toBeNull();
    const [first, last] = p.querySelectorAll<HTMLElement>('.au-even-lines__line');
    expect(first!.style.letterSpacing).toBe('0.5px');
    expect(first!.style.wordSpacing).toBe('1px');
    expect(last!.style.letterSpacing).toBe('0px');
  });

  it('carries a line across inline markup, on top of its own spacing', () => {
    const html = 'one <strong style="letter-spacing: 2px">two three four five</strong> six seven eight';
    const root = page(`<p>${html}</p>`);
    attach(root);
    const p = root.querySelector('p')!;
    expect(linesOf(p)).toEqual(['one two three four', 'five six seven eight']);
    expect(p.querySelectorAll('strong')).toHaveLength(1);
    expect(p.querySelector<HTMLElement>('strong .au-even-lines__line')!.style.letterSpacing).toBe('2.5px');
  });

  it('keeps hard breaks and no-break spaces', () => {
    const root = page(`<p>${PROSE}<br>\nnine ten\u00a0eleven twelve thirteen</p>`);
    attach(root);
    expect(linesOf(root.querySelector('p')!)).toEqual([
      'one two three four',
      'five six seven eight',
      '\nnine ten\u00a0eleven',
      'twelve thirteen',
    ]);
  });

  it.each([
    ['one line', '<p>one two</p>'],
    ['no text', '<p></p>'],
    ['an image', `<p>${PROSE} <img src="a.png"></p>`],
    ['a nested list', `<li>${PROSE}<ul><li>one</li></ul></li>`],
    ['centred text', `<p style="text-align: center">${PROSE}</p>`],
    ['right-to-left text', `<p style="direction: rtl">${PROSE}</p>`],
    ['preserved white space', `<p style="white-space: pre-wrap">${PROSE}</p>`],
    ['an inline block', `<p><span style="display: inline-block">${PROSE}</span></p>`],
    ['a word wider than the column', `<p>${PROSE} ${'x'.repeat(30)}</p>`],
  ])('leaves %s to the browser', (_, html) => {
    const root = page(html);
    const before = root.innerHTML;
    attach(root);
    expect(root.innerHTML).toBe(before);
  });

  it('leaves a scaled or hidden column alone', () => {
    const root = page(`<p>${PROSE}</p>`);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100);
    attach(root);
    expect(root.querySelector('.au-even-lines')).toBeNull();
  });

  it('tries a plan that overflows once more with room to spare, then gives up', () => {
    const root = page(`<p>${PROSE}</p>`);
    const measures: number[] = [];
    overrun = (text) => (text.startsWith('five') ? 5 : 0);
    attach(root, {
      breakLines: (words, columnNow) => {
        measures.push(columnNow.measure);
        return greedy(words, columnNow);
      },
    });
    expect(measures).toEqual([200, 196]);
    // At 196px `eight` moves down, and the line that overflowed fits.
    expect(linesOf(root.querySelector('p')!)).toEqual(['one two three four', 'five six seven', 'eight']);

    overrun = () => 500;
    const hopeless = page(`<p>${PROSE}</p>`);
    attach(hopeless);
    expect(hopeless.innerHTML).toBe(`<p>${PROSE}</p>`);
  });

  it('sets the lines again only when the column changes', () => {
    const root = page(`<p>${PROSE}</p>`);
    const breakLines = vi.fn(greedy);
    attach(root, { breakLines });
    resized();
    frames.forEach((frame) => frame());
    expect(breakLines).toHaveBeenCalledTimes(1);

    column = 100;
    resized();
    frames.forEach((frame) => frame());
    expect(breakLines).toHaveBeenCalledTimes(2);
    expect(linesOf(root.querySelector('p')!)).toEqual(['one two', 'three four', 'five six', 'seven', 'eight']);
  });

  it('sets the lines again when a font arrives', () => {
    const fonts = new EventTarget();
    Object.defineProperty(document, 'fonts', { value: fonts, configurable: true });
    const root = page(`<p>${PROSE}</p>`);
    const breakLines = vi.fn(greedy);
    const detach = attach(root, { breakLines });
    fonts.dispatchEvent(new Event('loadingdone'));
    expect(breakLines).toHaveBeenCalledTimes(2);
    detach();
    fonts.dispatchEvent(new Event('loadingdone'));
    expect(breakLines).toHaveBeenCalledTimes(2);
  });

  it('waits for the core, and drops the wait when detached', () => {
    const root = page(`<p>${PROSE}</p>`);
    let arrive: () => void = () => undefined;
    const cancel = vi.fn();
    const detach = attach(root, {
      onReady: (callback) => {
        arrive = callback;
        return cancel;
      },
    });
    expect(root.querySelector('.au-even-lines')).toBeNull();
    arrive();
    expect(root.querySelector('.au-even-lines')).not.toBeNull();
    detach();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('leaves the text alone when the core has no answer', () => {
    const root = page(`<p>${PROSE}</p>`);
    attach(root, { breakLines: () => null });
    expect(root.innerHTML).toBe(`<p>${PROSE}</p>`);
  });

  it('starts one new line after a space that spans elements', () => {
    const root = page('<p>one two three four<em> </em> <b> </b>five six seven eight</p>');
    attach(root);
    const breaks = Array.from(root.querySelectorAll('.au-even-lines__break'));
    expect(breaks).toHaveLength(root.querySelectorAll('.au-even-lines__line').length - 1);
    // The last piece of the space, so that the rest of it stays on the line it ends.
    expect(breaks[0]!.parentElement!.tagName).toBe('B');
  });

  it('puts the page back exactly when detached', () => {
    const html = `<p class="lede">one <em>two three four five</em> six seven eight</p><ul><li>${PROSE}</li></ul>`;
    const root = page(html);
    const detach = attach(root);
    expect(root.innerHTML).not.toBe(html);
    detach();
    expect(root.innerHTML).toBe(html);
    expect(root.querySelector('li')!.childNodes).toHaveLength(1);
  });

  describe('in a long document', () => {
    const isSet = (root: HTMLElement): boolean[] =>
      Array.from(root.querySelectorAll('p'), (p) => p.classList.contains('au-even-lines'));
    /** Six paragraphs, a screen and a half apart, with the third one on screen. */
    const long = (): HTMLElement => {
      const root = page(`<p>${PROSE}</p>`.repeat(6));
      const paragraphs = Array.from(root.querySelectorAll('p'));
      topOf = (block) => (paragraphs.indexOf(block as HTMLParagraphElement) - 2) * window.innerHeight * 1.5;
      return root;
    };

    /** Make `el` scroll its own content, or, with nothing to scroll, only claim to. */
    const scrolls = (el: HTMLElement, range: number): void => {
      el.style.overflowY = 'auto';
      Object.defineProperties(el, { clientHeight: { value: 100 }, scrollHeight: { value: 100 + range } });
    };

    it('sets the paragraphs near the view at once and the rest when idle, nearest first', () => {
      const root = long();
      // Each look at the clock ends the turn, so one turn sets one batch.
      let now = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => (now += 100));
      attach(root);
      expect(isSet(root)).toEqual([false, false, true, true, false, false]);
      idle.shift()!();
      expect(isSet(root)).toEqual([true, true, true, true, true, true]);
      expect(idle).toHaveLength(0);
    });

    it('keeps the old lines of far paragraphs until their turn when the column narrows', () => {
      const root = long();
      const html = root.innerHTML;
      const detach = attach(root);
      while (idle.length > 0) idle.shift()!();
      const [far, , near] = root.querySelectorAll('p');
      const [farLines, nearLines] = [linesOf(far!), linesOf(near!)];

      column = 120;
      resized();
      frames.shift()!();
      expect(linesOf(near!).length).toBeGreaterThan(nearLines.length);
      expect(linesOf(far!)).toEqual(farLines);

      while (idle.length > 0) idle.shift()!();
      expect(linesOf(far!)).toEqual(linesOf(near!));

      column = 200;
      resized();
      frames.shift()!();
      detach();
      expect(root.innerHTML).toBe(html);
    });

    it('stops when detached', () => {
      const root = long();
      const detach = attach(root);
      expect(idle).toHaveLength(1);
      detach();
      expect(idle).toHaveLength(0);
      expect(isSet(root)).not.toContain(true);
    });

    it("turns the browser's own scroll anchoring off while it works", () => {
      const page = document.documentElement;
      const held = vi.spyOn(page.style, 'setProperty');
      const anchoring = (): unknown => held.mock.calls.filter(([name]) => name === 'overflow-anchor').at(-1)?.[1];

      attach(long());
      expect(anchoring()).toBe('none');
      while (idle.length > 0) idle.shift()!();
      expect(anchoring()).toBe('');

      const detach = attach(long());
      expect(anchoring()).toBe('none');
      detach();
      expect(anchoring()).toBe('');
      expect(page.hasAttribute('style')).toBe(false);
    });

    it('keeps the anchoring off until every document in the page is done', () => {
      const held = vi.spyOn(document.documentElement.style, 'setProperty');
      const detachFirst = attach(long());
      const detachSecond = attach(long());
      detachFirst();
      expect(held.mock.calls).toEqual([['overflow-anchor', 'none']]);
      detachSecond();
      detachSecond();
      expect(held.mock.calls.slice(1)).toEqual([['overflow-anchor', '']]);
    });

    it('uses a timer where the browser has no idle callback', () => {
      vi.stubGlobal('requestIdleCallback', undefined);
      vi.useFakeTimers();
      try {
        const root = long();
        attach(root);
        vi.runAllTimers();
        expect(isSet(root)).not.toContain(false);

        const detached = long();
        attach(detached)();
        vi.runAllTimers();
        expect(isSet(detached)).not.toContain(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('measures nearness from the pane that scrolls', () => {
      const pane = page(`<div><div><p>${PROSE}</p><p>${PROSE}</p></div></div>`);
      const scroller = pane.firstElementChild as HTMLElement;
      scrolls(scroller, 1000);
      const root = scroller.firstElementChild as HTMLElement;
      const second = root.querySelectorAll('p')[1]!;
      // The fake pane is 16px high, so 100px down is far away.
      topOf = (block) => (block === second ? 100 : 0);
      attach(root);
      expect(isSet(root)).toEqual([true, false]);
    });

    it('holds the text on screen still, carrying the fraction a scroll cannot reach', () => {
      const root = page(`<p>${PROSE}</p>`.repeat(3));
      const [far, farther, visible] = root.querySelectorAll('p');
      let scrolled = 0;
      // Setting a paragraph above makes it 20.4px shorter; the page scrolls by whole pixels.
      const shorter = (): number => [far!, farther!].filter((p) => p.className !== '').length * 20.4;
      topOf = (block) => (block === visible ? 0 - shorter() - scrolled : -5000);
      scrollBy.mockImplementation(({ top }: ScrollToOptions) => {
        scrolled += Math.round(top!);
      });
      attach(root);
      expect(scrollBy).not.toHaveBeenCalled();
      idle.shift()!();
      expect(scrollBy).toHaveBeenCalledOnce();
      expect(Math.abs(topOf(visible!))).toBeLessThan(1);
    });

    it('scrolls the root itself when it is the pane that scrolls', () => {
      const root = page(`<p>${PROSE}</p><p>${PROSE}</p>`);
      scrolls(root, 1000);
      const [far, visible] = root.querySelectorAll('p');
      const scrolled: Element[] = [];
      topOf = (block) => (block === visible ? (far!.className === '' ? 0 : -20) : -5000);
      scrollBy.mockImplementation(function (this: Element) {
        scrolled.push(this);
      });
      attach(root);
      idle.shift()!();
      expect(scrolled).toEqual([root]);
    });

    it('scrolls the page when the pane around the text has nothing to scroll', () => {
      const root = page(`<p>${PROSE}</p><p>${PROSE}</p>`);
      scrolls(root, 0);
      const [far, visible] = root.querySelectorAll('p');
      const scrolled: Element[] = [];
      topOf = (block) => (block === visible ? (far!.className === '' ? 0 : -20) : -5000);
      scrollBy.mockImplementation(function (this: Element) {
        scrolled.push(this);
      });
      attach(root);
      idle.shift()!();
      expect(scrolled).toEqual([document.documentElement]);
    });

    it.each([
      ['the body when the page itself does not scroll', 'hidden', 'BODY'],
      ['the page when it takes over the scrolling of the body', '', 'HTML'],
    ])('scrolls %s', (_, pageOverflow, expected) => {
      const root = page(`<p>${PROSE}</p><p>${PROSE}</p>`);
      const { body, documentElement } = document;
      documentElement.style.overflowY = pageOverflow;
      body.style.overflowY = 'auto';
      const sizes = [vi.spyOn(body, 'clientHeight', 'get'), vi.spyOn(body, 'scrollHeight', 'get')];
      sizes.forEach((size, i) => size.mockReturnValue(i === 0 ? 100 : 1100));
      const [far, visible] = root.querySelectorAll('p');
      const scrolled: string[] = [];
      topOf = (block) => (block === visible ? (far!.className === '' ? 0 : -20) : -5000);
      scrollBy.mockImplementation(function (this: Element) {
        scrolled.push(this.tagName);
      });
      try {
        attach(root);
        idle.shift()!();
        expect(scrolled).toEqual([expected]);
      } finally {
        documentElement.removeAttribute('style');
        body.removeAttribute('style');
        for (const size of sizes) size.mockRestore();
      }
    });

    it('holds a code block after the last paragraph still', () => {
      const root = page(`<p>${PROSE}</p><p>${PROSE}</p><pre>code</pre>`);
      const first = root.querySelector('p')!;
      topOf = () => -5000;
      root.querySelector('pre')!.getBoundingClientRect = () => {
        const top = first.className === '' ? 0 : -20;
        return { top, bottom: top + 300, left: 0, right: 400, width: 400, height: 300 } as DOMRect;
      };
      attach(root);
      idle.shift()!();
      expect(scrollBy).toHaveBeenCalledWith({ top: -20, behavior: 'instant' });
    });

    it('holds the paragraph being read still, not the list item around it', () => {
      const root = page(`<ul><li><p>${PROSE}</p><p>${PROSE}</p></li></ul>`);
      const item = root.querySelector('li')!;
      const [far, visible] = root.querySelectorAll('p');
      // The item starts far above and reaches past the view; its top never moves.
      item.getBoundingClientRect = () =>
        ({ top: -5000, bottom: 4000, left: 0, right: 400, width: 400, height: 9000 }) as DOMRect;
      topOf = (block) => (block === visible ? (far!.className === '' ? 0 : -20) : -5000);
      attach(root);
      idle.shift()!();
      expect(scrollBy).toHaveBeenCalledWith({ top: -20, behavior: 'instant' });
    });
  });
});
