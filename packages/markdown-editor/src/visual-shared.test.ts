// Unit coverage for the plumbing Visual + Rich modes share (visual-shared.ts).
// The widget/click integration paths are exercised end-to-end by the
// visual-mode/rich-mode suites; these pin the pure helpers' edge cases and the
// bounded cache's eviction policy directly.

import { describe, it, expect, vi } from 'vitest';
import {
  BlockWidget,
  BoundedCache,
  activeIndex,
  blockDeletionRange,
  mapBlocks,
  charIndexAtUtf16,
  utf16AtCharIndex,
} from './visual-shared';
import type { VisualBlock } from './visual-shared';
import { ChangeSet, Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

describe('BoundedCache', () => {
  it('stores and returns entries like a Map', () => {
    const cache = new BoundedCache<string>(4);
    cache.set('a', 'A');
    expect(cache.get('a')).toBe('A');
    expect(cache.get('missing')).toBeUndefined();
    expect(cache.size).toBe(1);
  });

  it('evicts the oldest entry once the cap is exceeded', () => {
    const cache = new BoundedCache<number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3); // over cap → 'a' (oldest) evicted
    expect(cache.has('a')).toBe(false);
    expect(cache.get('b')).toBe(2);
    expect(cache.get('c')).toBe(3);
    expect(cache.size).toBe(2);
  });

  it('get refreshes recency, protecting hot entries from eviction (LRU-ish)', () => {
    const cache = new BoundedCache<number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.get('a'); // 'a' is now most recent
    cache.set('c', 3); // evicts 'b', not 'a'
    expect(cache.has('a')).toBe(true);
    expect(cache.has('b')).toBe(false);
    expect(cache.has('c')).toBe(true);
  });

  it('re-setting an existing key updates in place without evicting', () => {
    const cache = new BoundedCache<number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('a', 10); // same key — no growth, refreshed recency
    expect(cache.size).toBe(2);
    expect(cache.get('a')).toBe(10);
    cache.set('c', 3); // evicts 'b' ('a' was refreshed by the re-set)
    expect(cache.has('a')).toBe(true);
    expect(cache.has('b')).toBe(false);
  });

  it('stays bounded under keystroke-style churn (every key distinct)', () => {
    const cache = new BoundedCache<number>(8);
    for (let i = 0; i < 100; i += 1) cache.set(`source-${i}`, i);
    expect(cache.size).toBe(8);
    expect(cache.get('source-99')).toBe(99); // newest survive
    expect(cache.has('source-0')).toBe(false); // oldest evicted
  });
});

describe('activeIndex', () => {
  const blocks: VisualBlock[] = [
    { start: 0, end: 5 },
    { start: 7, end: 11 },
  ];

  it('returns the block whose range contains the position (edges inclusive)', () => {
    expect(activeIndex(blocks, 0)).toBe(0);
    expect(activeIndex(blocks, 5)).toBe(0);
    expect(activeIndex(blocks, 9)).toBe(1);
  });

  it('returns -1 for a position in a gap', () => {
    expect(activeIndex(blocks, 6)).toBe(-1);
  });
});

describe('mapBlocks', () => {
  it('maps ranges through a change and drops collapsed blocks', () => {
    const blocks: VisualBlock[] = [
      { start: 0, end: 5 },
      { start: 7, end: 11 },
    ];
    // Delete the whole first block ("alpha") from "alpha\n\nbeta".
    const changes = ChangeSet.of([{ from: 0, to: 5, insert: '' }], 11);
    expect(mapBlocks(blocks, changes)).toEqual([{ start: 2, end: 6 }]);
  });
});

describe('charIndexAtUtf16 / utf16AtCharIndex', () => {
  it('are identity for BMP text', () => {
    expect(charIndexAtUtf16('hello', 3)).toBe(3);
    expect(utf16AtCharIndex('hello', 3)).toBe(3);
  });

  it('account for surrogate pairs preceding the offset', () => {
    const text = '🦤ab'; // the dodo is 2 UTF-16 units, 1 char
    expect(charIndexAtUtf16(text, 2)).toBe(1); // past the pair → 1 char
    expect(charIndexAtUtf16(text, 3)).toBe(2);
    expect(utf16AtCharIndex(text, 1)).toBe(2);
    expect(utf16AtCharIndex(text, 2)).toBe(3);
  });

  it('clamp to the end of the text', () => {
    expect(charIndexAtUtf16('ab', 99)).toBe(2);
    expect(utf16AtCharIndex('ab', 99)).toBe(2);
  });
});

describe('BlockWidget — the fence seam', () => {
  const view = { contentDOM: document.createElement('div') } as unknown as EditorView;

  it('renders a fence with NO editing controls when it has no host', () => {
    // This is the read view's shape. The absence of a host is what makes
    // `<Markdown>` unable to grow an editing control, so it is worth pinning
    // rather than leaving to the fact that nobody currently passes undefined.
    const widget = new BlockWidget('<pre><code class="language-js">let x</code></pre>', '```js\nlet x\n```');
    const dom = widget.toDOM(view);
    expect(dom.querySelector('.au-md-fence__pick')).toBeNull();
    expect(dom.querySelector('.au-md-fence__delete')).toBeNull();
  });

  it('renders them when it has one', () => {
    const host = { setLanguage: vi.fn(), deleteBlock: vi.fn() };
    const widget = new BlockWidget('<pre><code class="language-js">let x</code></pre>', '```js\nlet x\n```', host);
    const dom = widget.toDOM(view);
    expect(dom.querySelector('.au-md-fence__pick')).not.toBeNull();
    expect(dom.querySelector('.au-md-fence__delete')).not.toBeNull();
  });

  it('binds the view into BOTH host calls, so a control acts on the right editor', () => {
    const host = { setLanguage: vi.fn(), deleteBlock: vi.fn() };
    const widget = new BlockWidget('<pre><code class="language-js">let x</code></pre>', '```js\nlet x\n```', host);
    const dom = widget.toDOM(view);
    const figure = dom.querySelector('.au-md-fence') as HTMLElement;

    (dom.querySelector('.au-md-fence__pick') as HTMLElement).dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
    );
    const rust = [...document.querySelectorAll('.au-md-fence__menu-item')].find((b) => b.textContent === 'Rust');
    (rust as HTMLElement | undefined)?.click();
    expect(host.setLanguage).toHaveBeenCalledWith(view, figure, 'rust');

    (dom.querySelector('.au-md-fence__delete') as HTMLElement).dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
    );
    expect(host.deleteBlock).toHaveBeenCalledWith(view, figure);
  });

  it('compares by source only — the host is mode-stable, not widget state', () => {
    const host = { setLanguage: vi.fn(), deleteBlock: vi.fn() };
    expect(new BlockWidget('<p>a</p>', 'a').eq(new BlockWidget('<p>a</p>', 'a', host))).toBe(true);
    expect(new BlockWidget('<p>a</p>', 'a').eq(new BlockWidget('<p>b</p>', 'b'))).toBe(false);
  });
});

describe('blockDeletionRange', () => {
  const doc = (text: string): Text => Text.of(text.split('\n'));

  it('takes the block plus the blank line that separated it from the next', () => {
    // Without the separator, deleting the middle block stacks the blank line
    // above onto the one below and leaves a visible hole where it used to be.
    const text = 'one\n\n```js\ncode\n```\n\ntwo';
    const { from, to } = blockDeletionRange(doc(text), { start: 5, end: 19 });
    expect(text.slice(from, to)).toBe('```js\ncode\n```\n\n');
    expect(text.slice(0, from) + text.slice(to)).toBe('one\n\ntwo');
  });

  it('reaches BACKWARDS for the separator when the block ends the document', () => {
    const text = 'one\n\n```js\ncode\n```';
    const { from, to } = blockDeletionRange(doc(text), { start: 5, end: 19 });
    expect(text.slice(0, from) + text.slice(to)).toBe('one');
  });

  it('keeps extra blank lines the author wrote', () => {
    // ADR 0014: we preserve what we did not write. Exactly one separator goes.
    const text = 'one\n\n```\nx\n```\n\n\n\ntwo';
    const { from, to } = blockDeletionRange(doc(text), { start: 5, end: 14 });
    expect(text.slice(0, from) + text.slice(to)).toBe('one\n\n\n\ntwo');
  });

  it('handles a block that is the whole document', () => {
    const text = '```js\ncode\n```';
    expect(blockDeletionRange(doc(text), { start: 0, end: 14 })).toEqual({ from: 0, to: 14 });
  });
});
