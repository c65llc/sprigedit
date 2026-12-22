import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachEvenLines, type EvenLine, type EvenLinesOptions } from './even-lines';

// jsdom has no layout, so this fakes the least the module reads: every character
// is 10px wide, a set paragraph is one long line for each `<br>`, and each space
// it was told may wrap starts a new line.
const CHAR = 10;
let column = 200;
let resized: () => void = () => undefined;
let frames: (() => void)[] = [];
/** What a paragraph's real layout adds to each line, to make a plan miss. */
let overrun: (line: string) => number = () => 0;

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
  frames = [];
  const real = window.getComputedStyle.bind(window);
  vi.stubGlobal('getComputedStyle', (el: HTMLElement) => ({
    direction: el.style.direction || 'ltr',
    textAlign: el.style.textAlign || 'start',
    whiteSpace: el.style.whiteSpace || 'normal',
    letterSpacing: el.style.letterSpacing || 'normal',
    wordSpacing: 'normal',
    fontSize: '16px',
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
    if (this.matches('p, li')) return box(0, 0, column);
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

  it('puts the page back exactly when detached', () => {
    const html = `<p class="lede">one <em>two three four five</em> six seven eight</p><ul><li>${PROSE}</li></ul>`;
    const root = page(html);
    const detach = attach(root);
    expect(root.innerHTML).not.toBe(html);
    detach();
    expect(root.innerHTML).toBe(html);
    expect(root.querySelector('li')!.childNodes).toHaveLength(1);
  });
});
