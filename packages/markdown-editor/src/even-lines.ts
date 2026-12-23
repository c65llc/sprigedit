// Even line endings for rendered prose. The core (`evenLines` in
// `@sprigedit/editor-wasm`, injected here) chooses the breaks; this module
// measures the words and lays the lines out.
//
// The text itself never changes: no `<br>`, no removed space. The stylesheet
// starts a new line after each space the core chose, so copied text,
// find-in-page and text offsets are what they were. A paragraph that cannot be
// measured, or that does not land as planned, keeps the browser's own wrapping.

import './even-lines.css';

/** A measured word, in CSS pixels. */
export interface MeasuredWord {
  readonly text: string;
  readonly width: number;
  readonly spaceAfter: number;
}

/** Words `start..end` on one line, and the spacing (px) added to them. */
export interface EvenLine {
  readonly start: number;
  readonly end: number;
  readonly wordSpacing: number;
  readonly letterSpacing: number;
}

/** The core, as {@link attachEvenLines} needs it. `createEvenLines` in `@sprigedit/editor` builds one. */
export interface EvenLinesOptions {
  /** Choose the lines, or `null` while the core is still loading. */
  readonly breakLines: (
    words: readonly MeasuredWord[],
    column: { readonly measure: number; readonly em: number },
  ) => readonly EvenLine[] | null;
  /** Call back once the core can answer (at once if it already can). Returns an unsubscribe. */
  readonly onReady: (callback: () => void) => () => void;
}

const SET_CLASS = 'au-even-lines';
const MEASURE_CLASS = 'au-even-lines--measuring';
const LINE_CLASS = 'au-even-lines__line';
const BREAK_CLASS = 'au-even-lines__break';

/** Anything else inside a paragraph (an image, a checkbox, a nested list) leaves it alone. */
const NOT_PROSE = ':not(a, b, br, code, del, em, i, ins, kbd, mark, s, small, span, strong, sub, sup, u)';

/** Widths held back from the measure, in px: a plan that misses is tried once more with room to spare. */
const SLACK = [0, 4] as const;

/** Characters `from..to` of a text node. */
interface Piece {
  readonly node: Text;
  readonly from: number;
  readonly to: number;
}

interface Word {
  readonly pieces: Piece[];
  /** The collapsible white space after the word. */
  readonly space: Piece[];
  text: string;
}

interface Paragraph {
  readonly el: HTMLElement;
  /** The column's content edges, in viewport px. */
  readonly left: number;
  readonly right: number;
  readonly em: number;
  /** The words between hard breaks, each run measured on its own. */
  readonly runs: { readonly words: readonly Word[]; readonly measured: readonly MeasuredWord[] }[];
  /** Each text node's own letter and word spacing. */
  readonly spacing: ReadonlyMap<Text, { readonly letter: number; readonly word: number }>;
}

const reversed = <T>(items: readonly T[]): T[] => [...items].reverse();

const px = (value: string): number => Number.parseFloat(value) || 0;

/**
 * A piece's box, read through a shared `range`: every live Range slows each
 * later change to the document, and there would be one for each word.
 */
const rectOf = (range: Range, { node, from, to }: Piece): DOMRect => {
  range.setStart(node, from);
  range.setEnd(node, to);
  return range.getBoundingClientRect();
};

/** Whether `el` is plain left-to-right prose in a visible, unscaled column. */
const isProse = (el: HTMLElement): boolean => {
  if (el.querySelector(NOT_PROSE) !== null) return false;
  const width = el.getBoundingClientRect().width;
  if (width <= 0 || Math.abs(width - el.offsetWidth) > 1) return false;
  const style = getComputedStyle(el);
  return (
    style.direction === 'ltr' &&
    (style.textAlign === 'start' || style.textAlign === 'left') &&
    style.whiteSpace === 'normal' &&
    px(style.textIndent) === 0 &&
    Array.from(el.querySelectorAll(':not(br)')).every((child) => {
      const inline = getComputedStyle(child);
      return inline.display === 'inline' && inline.whiteSpace === 'normal';
    })
  );
};

/** Split an element's text into words, one list per hard-broken run. */
const readRuns = (el: HTMLElement): Word[][] => {
  const runs: Word[][] = [[]];
  let inWord = false;
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.nodeName === 'BR') {
      runs.push([]);
      inWord = false;
    }
    if (!(node instanceof Text)) continue;
    const words = runs[runs.length - 1]!;
    // Only the white space CSS collapses: a no-break space stays inside its word.
    for (const match of node.data.matchAll(/([ \t\n\r\f]+)|[^ \t\n\r\f]+/g)) {
      const piece = { node, from: match.index, to: match.index + match[0].length };
      if (match[1] !== undefined) {
        words[words.length - 1]?.space.push(piece);
        inWord = false;
        continue;
      }
      if (!inWord) words.push({ pieces: [], space: [], text: '' });
      const word = words[words.length - 1]!;
      word.pieces.push(piece);
      word.text += match[0];
      inWord = true;
    }
  }
  return runs.filter((words) => words.length > 0);
};

/** The right edge of a run's last word, with the padding of the inline elements that end there. */
const rightEdge = (range: Range, word: Word, el: HTMLElement): number => {
  const last = word.pieces[word.pieces.length - 1]!;
  let right = rectOf(range, last).right;
  let node: Node = last.node;
  while (node.nextSibling === null && node.parentElement !== null && node.parentElement !== el) {
    node = node.parentElement;
    right = Math.max(right, (node as Element).getBoundingClientRect().right);
  }
  return right;
};

/**
 * Measure a paragraph that is already on `nowrap`, where every run is one long
 * line. A word's width reaches to the space after it, so the padding of an
 * inline code chip counts. `null` when the words do not run left to right.
 */
const measure = (range: Range, el: HTMLElement): Paragraph | null => {
  const style = getComputedStyle(el);
  const box = el.getBoundingClientRect();
  const left = box.left + px(style.borderLeftWidth) + px(style.paddingLeft);
  const right = box.right - px(style.borderRightWidth) - px(style.paddingRight);
  const spacing = new Map<Text, { letter: number; word: number }>();

  const runs = readRuns(el).map((words) => {
    const starts = words.map((word) => rectOf(range, word.pieces[0]!).left);
    starts[0] = left;
    const measured = words.map((word, i): MeasuredWord => {
      for (const { node } of [...word.pieces, ...word.space]) {
        const own = getComputedStyle(node.parentElement!);
        spacing.set(node, { letter: px(own.letterSpacing), word: px(own.wordSpacing) });
      }
      const next = starts[i + 1];
      if (next === undefined) return { text: word.text, width: rightEdge(range, word, el) - starts[i]!, spaceAfter: 0 };
      const spaceAfter = word.space.reduce((sum, piece) => sum + rectOf(range, piece).width, 0);
      return { text: word.text, width: next - starts[i]! - spaceAfter, spaceAfter };
    });
    return { words, measured };
  });

  const fits = runs.every((run) => run.measured.every(({ width }) => width > 0 && width <= right - left));
  return fits && runs.length > 0 ? { el, left, right, em: px(style.fontSize), runs, spacing } : null;
};

/** Wrap one piece of a text node. The node keeps the text before the piece, so wrap from the end backwards. */
const wrap = ({ node, from, to }: Piece, className: string): HTMLElement => {
  const span = node.ownerDocument.createElement('span');
  span.className = className;
  const text = node.splitText(from);
  if (to - from < text.length) text.splitText(to - from);
  text.replaceWith(span);
  span.append(text);
  return span;
};

/** Lay out one run's lines. Returns each line's spans, in order. */
const applyLines = (
  words: readonly Word[],
  lines: readonly EvenLine[],
  spacing: Paragraph['spacing'],
): HTMLElement[][] =>
  reversed(
    reversed(lines).map((line, back) => {
      const onLine = words.slice(line.start, line.end);
      const last = onLine[onLine.length - 1]!;
      // The last piece only: a space can span elements, and each break starts a new line.
      const space = last.space[last.space.length - 1];
      if (back > 0 && space !== undefined) wrap(space, BREAK_CLASS);

      // One span for each text node the line touches.
      const spans = new Map<Text, Piece>();
      for (const piece of onLine.flatMap((word) => (word === last ? word.pieces : [...word.pieces, ...word.space]))) {
        spans.set(piece.node, { ...piece, from: spans.get(piece.node)?.from ?? piece.from });
      }
      return reversed(
        reversed(Array.from(spans.values())).map((piece) => {
          const own = spacing.get(piece.node);
          const span = wrap(piece, LINE_CLASS);
          span.style.letterSpacing = `${((own?.letter ?? 0) + line.letterSpacing).toFixed(3)}px`;
          span.style.wordSpacing = `${((own?.word ?? 0) + line.wordSpacing).toFixed(3)}px`;
          return span;
        }),
      );
    }),
  );

/** Whether every line is one row, starts below the one before it and ends inside the column. */
const landed = ({ em, right }: Paragraph, runs: readonly HTMLElement[][][]): boolean =>
  runs.every((lines) => {
    let above: DOMRect | null = null;
    return lines.every((spans) => {
      const first = spans[0]!.getBoundingClientRect();
      const last = spans[spans.length - 1]!.getBoundingClientRect();
      const below = above === null || first.top + first.height / 2 > above.top + above.height / 2 + em / 2;
      above = last;
      const oneRow =
        last.top + last.height / 2 < first.bottom && spans.every((span) => span.getClientRects().length < 2);
      return oneRow && below && last.right <= right + 0.5;
    });
  });

/** Put a paragraph back to the browser's own wrapping. */
const unset = (el: HTMLElement): void => {
  for (const span of el.querySelectorAll(`.${LINE_CLASS}, .${BREAK_CLASS}`)) span.replaceWith(...span.childNodes);
  el.normalize();
  el.classList.remove(SET_CLASS);
  if (el.className === '') el.removeAttribute('class');
};

/**
 * Set those of `blocks` that are prose; returns the ones that changed. Reads
 * and writes are batched, so the page is laid out a fixed number of times
 * however many there are.
 */
const setBlocks = (
  range: Range,
  blocks: readonly HTMLElement[],
  breakLines: EvenLinesOptions['breakLines'],
): HTMLElement[] => {
  const done: HTMLElement[] = [];
  let todo = blocks.filter(isProse);
  for (const slack of SLACK) {
    for (const el of todo) el.classList.add(SET_CLASS, MEASURE_CLASS);
    const measured = todo.map((el) => measure(range, el));
    for (const el of todo) el.classList.remove(MEASURE_CLASS);
    const laidOut = measured.flatMap((paragraph, i) => {
      const plans = paragraph?.runs.map(({ words, measured: widths }) => ({
        words,
        lines: breakLines(widths, { measure: paragraph.right - paragraph.left - slack, em: paragraph.em }) ?? [],
      }));
      if (
        paragraph === null ||
        !plans?.some(({ lines }) => lines.length > 1) ||
        plans.some((p) => p.lines.length === 0)
      ) {
        unset(todo[i]!);
        return [];
      }
      const runs = reversed(plans).map(({ words, lines }) => applyLines(words, lines, paragraph.spacing));
      return [{ paragraph, runs }];
    });
    const missed = laidOut
      .filter(({ paragraph, runs }) => !landed(paragraph, runs))
      .map(({ paragraph }) => paragraph.el);
    done.push(...laidOut.map(({ paragraph }) => paragraph.el).filter((el) => !missed.includes(el)));
    for (const el of missed) unset(el);
    todo = missed;
  }
  return done;
};

/** The paragraphs and list items under `root`, in document order. */
const blocksOf = (root: HTMLElement): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>('p, li'));

/** The element that scrolls `root`: itself or the nearest scrolling ancestor, or the page. */
const scrollerOf = (root: HTMLElement): Element => {
  const { body, documentElement, scrollingElement } = root.ownerDocument;
  for (let el: HTMLElement | null = root; el !== null && el !== documentElement; el = el.parentElement) {
    // The page takes over the body's `overflow` unless `html` has one of its own.
    if (el === body && getComputedStyle(documentElement).overflowY === 'visible') break;
    // `overflow-x: auto` alone also computes to `overflow-y: auto`, so ask for something to scroll.
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return scrollingElement ?? documentElement;
};

/** The part of the window that shows `root`, in viewport px. */
const viewOf = (scroller: Element): { readonly top: number; readonly bottom: number } => {
  if (scroller === scroller.ownerDocument.scrollingElement) return { top: 0, bottom: window.innerHeight };
  const box = scroller.getBoundingClientRect();
  return { top: Math.max(0, box.top), bottom: Math.min(window.innerHeight, box.bottom) };
};

/**
 * Run `change`, then scroll by however far it moved the first block on screen,
 * so the reader's place holds while text above it changes height. Browsers scroll
 * by whole pixels, so this takes the fraction `owed` from last time and returns
 * the new one; dropped, it would add up over a long document.
 */
const keepPlace = (scroller: Element, root: HTMLElement, owed: number, change: () => void): number => {
  const { top } = viewOf(scroller);
  // Not a list item around other blocks: its top stays put while the text inside it moves.
  const anchor = blocksOf(root).find(
    (block) => block.getBoundingClientRect().bottom > top && block.querySelector('p, li') === null,
  );
  // Past the last block, in a table or a code block say, the end of the content moves as the text on screen does.
  const edge = (): number =>
    anchor?.getBoundingClientRect().top ?? (root.lastElementChild ?? root).getBoundingClientRect().bottom;
  const place = edge() - owed;
  const moved = (): number => edge() - place;
  change();
  if (Math.abs(moved()) >= 1) scroller.scrollBy({ top: moved(), behavior: 'instant' });
  // A whole pixel or more left over means the page cannot scroll that far.
  return Math.abs(moved()) < 1 ? moved() : 0;
};

/** The scrollers with anchoring turned off: how many documents need that, and the inline value to put back. */
const holds = new WeakMap<Element, { holders: number; readonly own: string }>();

/**
 * Turn the browser's own scroll anchoring off in `scroller`; returns a function
 * that puts it back. It scrolls to make up for the same changes as `keepPlace`,
 * in WebKit even between the two measurements there, and the text then shifts.
 */
const holdAnchoring = (scroller: Element): (() => void) => {
  const { style } = scroller as HTMLElement;
  const hold = holds.get(scroller) ?? { holders: 0, own: style.getPropertyValue('overflow-anchor') };
  if (hold.holders === 0) style.setProperty('overflow-anchor', 'none');
  hold.holders += 1;
  holds.set(scroller, hold);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    hold.holders -= 1;
    if (hold.holders > 0) return;
    holds.delete(scroller);
    style.setProperty('overflow-anchor', hold.own);
    if (scroller.getAttribute('style') === '') scroller.removeAttribute('style');
  };
};

/** How long one idle turn may work, in ms, so scrolling and typing stay smooth. */
const TURN_MS = 8;
/** Blocks set between looks at the clock. Each batch lays the page out, so fewer would take longer in all. */
const BATCH = 12;

/** Call back when the browser is idle; Safari has no `requestIdleCallback`. Returns a cancel. */
const whenIdle = (callback: () => void): (() => void) => {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(callback, { timeout: 500 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(callback, 16);
  return () => clearTimeout(id);
};

/** What the layout depends on: when none of it moved, the lines still stand. */
const layoutKey = (root: HTMLElement): string => {
  const blocks = blocksOf(root);
  const style = getComputedStyle(blocks[0] ?? root);
  const { fontSize, fontFamily, letterSpacing, wordSpacing } = style;
  // The blocks' own widths: the host's padding can move them inside a root that keeps its size.
  const widths = blocks.map((block) => block.getBoundingClientRect().width);
  return [...widths, fontSize, fontFamily, letterSpacing, wordSpacing].join('|');
};

/**
 * Give the paragraphs under `root` evenly ending lines, and set them again
 * when the column, the type size or the loaded fonts change. Returns a function
 * that puts the browser's own wrapping back.
 *
 * Paragraphs within a screen of the view are set at once. The rest follow while
 * the browser is idle, nearest first, so a long document opens as fast as a
 * short one.
 *
 * For rendered, read-only prose. The content must not change while it is
 * attached: detach, replace it, and attach again.
 */
export const attachEvenLines = (root: HTMLElement, { breakLines, onReady }: EvenLinesOptions): (() => void) => {
  const range = root.ownerDocument.createRange();
  /** The paragraphs with lines. After a change of layout the old lines stay until their turn comes. */
  const set = new Set<HTMLElement>();
  let waiting: HTMLElement[] = [];
  let key = '';
  let frame = 0;
  let owed = 0;
  let cancelIdle = (): void => undefined;
  let releaseAnchoring = (): void => undefined;

  /** Move the waiting blocks nearest the view to the front; returns how many are within a screen of it. */
  const sortWaiting = (scroller: Element): number => {
    const { top, bottom } = viewOf(scroller);
    const away = new Map(
      waiting.map((el) => {
        const box = el.getBoundingClientRect();
        return [el, Math.max(top - box.bottom, box.top - bottom, 0)];
      }),
    );
    waiting.sort((a, b) => away.get(a)! - away.get(b)!);
    return waiting.filter((el) => away.get(el)! <= bottom - top).length;
  };
  const setNext = (count: number): void => {
    const next = waiting.splice(0, count);
    for (const el of next) if (set.delete(el)) unset(el);
    for (const el of setBlocks(range, next, breakLines)) set.add(el);
  };
  const setRestWhenIdle = (): void => {
    if (waiting.length === 0) {
      releaseAnchoring();
      return;
    }
    cancelIdle = whenIdle(() => {
      const until = performance.now() + TURN_MS;
      const scroller = scrollerOf(root);
      sortWaiting(scroller);
      owed = keepPlace(scroller, root, owed, () => {
        do setNext(BATCH);
        while (waiting.length > 0 && performance.now() < until);
      });
      setRestWhenIdle();
    });
  };

  const reset = (): void => {
    cancelIdle();
    releaseAnchoring();
    const scroller = scrollerOf(root);
    releaseAnchoring = holdAnchoring(scroller);
    waiting = blocksOf(root);
    owed = keepPlace(scroller, root, owed, () => {
      // Only these: to take all the old lines apart would pause a long document.
      setNext(sortWaiting(scroller));
    });
    key = layoutKey(root);
    setRestWhenIdle();
  };
  const { fonts } = root.ownerDocument as { fonts?: FontFaceSet };
  // Setting lines changes the height, so wait for the next frame rather than
  // resize inside the observer's own notification.
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (layoutKey(root) !== key) reset();
    });
  });
  const cancelReady = onReady(() => {
    reset();
    observer.observe(root);
    fonts?.addEventListener('loadingdone', reset);
  });

  return () => {
    cancelReady();
    cancelIdle();
    releaseAnchoring();
    observer.disconnect();
    cancelAnimationFrame(frame);
    fonts?.removeEventListener('loadingdone', reset);
    set.forEach(unset);
    set.clear();
  };
};
