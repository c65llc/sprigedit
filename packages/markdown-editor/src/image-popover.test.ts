import { describe, it, expect, vi, afterEach } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { richMode, type RichBlockProjection } from './rich-mode';
import type { VisualBlock } from './visual-mode';
import { findImageInBlock, openImagePopoverEffect } from './image-popover';

describe('findImageInBlock', () => {
  it('bounds the alt and source slices, excluding the framing', () => {
    const src = '![alt text](https://x.com/i.png)';
    const found = findImageInBlock(0, src);
    expect(found).not.toBeNull();
    expect(src.slice(found!.altStart, found!.altEnd)).toBe('alt text');
    expect(src.slice(found!.srcStart, found!.srcEnd)).toBe('https://x.com/i.png');
    expect(found!.alt).toBe('alt text');
    expect(found!.src).toBe('https://x.com/i.png');
  });

  it('offsets by the block start so the ranges are absolute document positions', () => {
    const found = findImageInBlock(100, '![a](u.png)');
    expect(found?.altStart).toBe(102);
    expect(found?.srcEnd).toBe(110);
  });

  it('keeps a url containing parentheses intact — it takes the LAST `)`', () => {
    // The same discipline as the link popover: never re-guess where a url ends
    // by scanning for the first paren.
    const found = findImageInBlock(0, '![a](https://x.com/i(1).png)');
    expect(found?.src).toBe('https://x.com/i(1).png');
  });

  it('handles an empty alt — the common case for a decorative image', () => {
    const found = findImageInBlock(0, '![](u.png)');
    expect(found?.alt).toBe('');
    expect(found?.altStart).toBe(found?.altEnd);
    expect(found?.src).toBe('u.png');
  });

  it('handles an empty source', () => {
    const found = findImageInBlock(0, '![a]()');
    expect(found?.src).toBe('');
    expect(found?.srcStart).toBe(found?.srcEnd);
  });

  it('tolerates surrounding whitespace in the block', () => {
    const found = findImageInBlock(0, '  ![a](u.png)  ');
    expect(found?.alt).toBe('a');
    expect(found?.altStart).toBe(4); // 2 spaces + `![`
  });

  it('rejects anything that is not a whole-block image', () => {
    for (const src of ['text ![a](u.png)', '![a](u.png) trailing', 'no image here', '![a]', '![a(u.png)', '']) {
      expect(findImageInBlock(0, src)).toBeNull();
    }
  });

  it('rejects a plain link — an image needs its `!`', () => {
    expect(findImageInBlock(0, '[a](u.png)')).toBeNull();
  });
});

// --- The popover itself -----------------------------------------------------

const blockSegment = (source: string): VisualBlock[] => {
  const blocks: VisualBlock[] = [];
  let offset = 0;
  for (const chunk of source.split('\n\n')) {
    if (chunk.trim().length > 0) blocks.push({ start: offset, end: offset + chunk.length });
    offset += chunk.length + 2;
  }
  return blocks;
};

const IMAGE_DOC = 'Before.\n\n![old alt](u.png)\n\nAfter.';

const projection = (source: string): RichBlockProjection => ({
  text: source,
  affordance: source.startsWith('![') ? 'image' : 'none',
  runs: [{ start: 0, end: source.length, kind: 'copied', class: 'plain' }],
});

const imageAtIn = (state: EditorState, pos: number) => {
  for (const b of blockSegment(state.doc.toString())) {
    if (pos < b.start || pos > b.end) continue;
    return findImageInBlock(b.start, state.doc.sliceString(b.start, b.end));
  }
  return null;
};

// `richMode` already wires an imagePopover, so the harness must NOT add a
// second — two instances both answer the module-level open effect and the
// document sprouts two popovers.
const mount = (doc: string): EditorView =>
  new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        richMode({
          segment: vi.fn(blockSegment),
          renderBlock: (s) => `<p>${s}</p>`,
          richProjection: vi.fn(projection),
        }),
      ],
    }),
    parent: document.body,
  });

const fields = (): HTMLInputElement[] => [...document.querySelectorAll<HTMLInputElement>('.au-md-imgpop__input')];

const openOn = (doc = IMAGE_DOC): EditorView => {
  const view = mount(doc);
  const image = imageAtIn(view.state, 9);
  view.dispatch({ effects: openImagePopoverEffect.of(image!) });
  return view;
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('imagePopover', () => {
  it('opens with both fields, pre-filled from the source', () => {
    const view = openOn();
    expect(fields().map((f) => f.value)).toEqual(['old alt', 'u.png']);
    view.destroy();
  });

  it('commits alt and src into their own slices, leaving the framing untouched', () => {
    const view = openOn();
    const [alt, src] = fields();
    alt!.value = 'new alt';
    src!.value = 'v.png';
    alt!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(view.state.doc.toString()).toBe('Before.\n\n![new alt](v.png)\n\nAfter.');
    view.destroy();
  });

  it('leaves the buffer byte-for-byte when nothing changed (ADR 0014 exact-preservation)', () => {
    const view = openOn();
    fields()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(view.state.doc.toString()).toBe(IMAGE_DOC);
    view.destroy();
  });

  it('Escape cancels without touching the document, and closes', () => {
    const view = openOn();
    const [alt] = fields();
    alt!.value = 'discarded';
    alt!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(view.state.doc.toString()).toBe(IMAGE_DOC);
    expect(fields()).toHaveLength(0);
    view.destroy();
  });

  it('does NOT commit when focus moves between its own two fields', () => {
    // The two-field trap: a blur on the way to the sibling field must not
    // commit and tear the popover down mid-edit. The single-field link popover
    // never had this problem, which is why its blur handler is simpler.
    const view = openOn();
    const [alt, src] = fields();
    alt!.value = 'edited';
    alt!.dispatchEvent(new FocusEvent('blur', { relatedTarget: src! }));
    expect(fields()).toHaveLength(2);
    expect(view.state.doc.toString()).toBe(IMAGE_DOC);
    view.destroy();
  });

  it('commits when focus leaves the popover entirely', () => {
    const view = openOn();
    const [alt] = fields();
    alt!.value = 'committed';
    alt!.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }));
    expect(view.state.doc.toString()).toContain('![committed](u.png)');
    view.destroy();
  });

  it('closes when an edit invalidates the captured ranges', () => {
    const view = openOn();
    view.dispatch({ changes: { from: 0, to: 7, insert: 'X' } });
    expect(fields()).toHaveLength(0);
    view.destroy();
  });

  it('stays open across an edit that leaves the image alone', () => {
    const view = openOn();
    // Offset 30 is inside the trailing `After.` paragraph. This used to say 26,
    // which is the image LINE's own end — the `!` landed on `![old alt](u.png)`
    // and the case only passed because the block table was mapped rather than
    // re-segmented, so `imageAt` never saw the character. The case below pins
    // what actually happens there.
    view.dispatch({ changes: { from: 30, to: 30, insert: '!' } });
    expect(fields()).toHaveLength(2);
    view.destroy();
  });

  it('closes when an edit appends to the image line', () => {
    const view = openOn();
    view.dispatch({ changes: { from: 26, to: 26, insert: '!' } });
    // `![old alt](u.png)!` is no longer an image-only block, so there is no
    // image left for the popover to be editing.
    expect(view.state.doc.toString()).toContain('![old alt](u.png)!');
    expect(fields()).toHaveLength(0);
    view.destroy();
  });

  it('rewrites only the source when only the source changed', () => {
    const view = openOn();
    const [, src] = fields();
    src!.value = 'v.png';
    src!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(view.state.doc.toString()).toBe('Before.\n\n![old alt](v.png)\n\nAfter.');
    view.destroy();
  });

  it('swallows a mousedown on bare chrome so the popover cannot blur itself away', () => {
    const view = openOn();
    const chrome = document.querySelector('.au-md-imgpop')!;
    const onChrome = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    chrome.dispatchEvent(onChrome);
    expect(onChrome.defaultPrevented).toBe(true);
    // A mousedown on a FIELD keeps its default, or the field could never take
    // focus or place a caret.
    const onField = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    fields()[0]!.dispatchEvent(onField);
    expect(onField.defaultPrevented).toBe(false);
    view.destroy();
  });

  it('commits at most once — a blur after Enter does not double-apply', () => {
    const view = openOn();
    const [alt] = fields();
    alt!.value = 'once';
    alt!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    alt!.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }));
    expect(view.state.doc.toString()).toBe('Before.\n\n![once](u.png)\n\nAfter.');
    view.destroy();
  });

  it('ignores other keys, leaving them to the field', () => {
    const view = openOn();
    const [alt] = fields();
    alt!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(fields()).toHaveLength(2);
    expect(view.state.doc.toString()).toBe(IMAGE_DOC);
    view.destroy();
  });

  it('anchors at 0 for an image that opens the document', () => {
    // `blockStart - 1` would be -1; the anchor clamps.
    const view = mount('![a](u.png)\n\nAfter.');
    const image = imageAtIn(view.state, 0);
    view.dispatch({ effects: openImagePopoverEffect.of(image!) });
    expect(fields().map((f) => f.value)).toEqual(['a', 'u.png']);
    view.destroy();
  });
});
