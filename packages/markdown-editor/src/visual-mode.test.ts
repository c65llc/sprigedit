import { describe, it, expect, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { visualMode, type VisualBlock } from './visual-mode';
import { settleVisualMode } from './visual-shared';

// A deterministic blank-line block segmenter over CM positions — stands in for
// `@sprigedit/editor-wasm` `segment()` so the test asserts the surface contract
// (call counts + active-block behaviour), not the core's parsing.
const blockSegment = (source: string): VisualBlock[] => {
  const blocks: VisualBlock[] = [];
  let offset = 0;
  for (const chunk of source.split('\n\n')) {
    if (chunk.trim().length > 0) blocks.push({ start: offset, end: offset + chunk.length });
    offset += chunk.length + 2; // + the "\n\n" separator
  }
  return blocks;
};

const setup = (doc: string) => {
  const segment = vi.fn(blockSegment);
  const renderBlock = vi.fn((src: string) => `<p>${src}</p>`);
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [visualMode({ segment, renderBlock })] }),
  });
  return { view, segment, renderBlock };
};

/** Count replace decorations currently in the view (one per inactive block). */
const replaceCount = (view: EditorView): number => {
  let n = 0;
  const deco = view.state.facet(EditorView.decorations);
  for (const get of deco) {
    const set = typeof get === 'function' ? get(view) : get;
    set.between(0, view.state.doc.length, () => {
      n += 1;
    });
  }
  return n;
};

// Three blocks: "alpha" [0,5], "beta" [7,11], "gamma" [13,18]; cursor starts at 0 (in block 0).
const DOC = 'alpha\n\nbeta\n\ngamma';

describe('visualMode', () => {
  it('replaces every block except the one holding the cursor', () => {
    const { view } = setup(DOC); // cursor at 0 → block 0 active
    expect(replaceCount(view)).toBe(2); // beta + gamma rendered, alpha is raw source
    view.destroy();
  });

  it('renders inactive blocks through the injected renderer on first build', () => {
    const { view, renderBlock } = setup(DOC);
    expect(renderBlock).toHaveBeenCalledWith('beta');
    expect(renderBlock).toHaveBeenCalledWith('gamma');
    expect(renderBlock).not.toHaveBeenCalledWith('alpha'); // active block is never rendered
    view.destroy();
  });

  it('plain typing maps decorations — never re-segments or re-renders', () => {
    const { view, segment, renderBlock } = setup(DOC);
    segment.mockClear();
    renderBlock.mockClear();

    // Type 3 chars inside the active block (cursor at 0).
    for (const ch of ['X', 'Y', 'Z']) {
      view.dispatch({ changes: { from: view.state.selection.main.head, insert: ch } });
    }

    expect(segment).not.toHaveBeenCalled(); // off the per-keystroke hot path
    expect(renderBlock).not.toHaveBeenCalled(); // active block edits never render
    expect(replaceCount(view)).toBe(2); // still beta + gamma
    view.destroy();
  });

  it('re-segments immediately on a whole-document replacement (#1981)', () => {
    const { view, segment } = setup(DOC);
    segment.mockClear();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'one\n\ntwo\n\nthree' } });
    // Select-all → paste/retype: mapped ranges are meaningless; without an
    // immediate re-segment the doc renders nothing until the idle settle.
    expect(segment).toHaveBeenCalledWith('one\n\ntwo\n\nthree');
    expect(replaceCount(view)).toBe(2); // cursor in block 1 → two rendered widgets
    view.destroy();
  });

  it('drops every decoration when the whole document is deleted (#1981)', () => {
    const { view } = setup(DOC);
    // Move the caret out of block 0 so ALL blocks carry replace widgets, then
    // select-all → delete. Mapping the old set through the deletion left the
    // collapsed widgets rendering ghost content over the empty doc, which
    // swallowed every subsequent keystroke (sosta edit-entry e2e regression).
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '' } });
    expect(view.state.doc.length).toBe(0);
    expect(replaceCount(view)).toBe(0);
    // The now-empty editor accepts input again; typing into an empty doc stays
    // block-less (raw) until the idle settle — segmenting the first keystroke
    // would leave a stale one-char block that corrupts DOM reconciliation.
    // `userEvent` is load-bearing: it is the only thing separating typing from
    // a document arriving in one change, and CM tags real keystrokes this way.
    view.dispatch({
      changes: { from: 0, insert: 'one\n\ntwo' },
      selection: { anchor: 3 },
      userEvent: 'input.type',
    });
    expect(String(view.state.doc)).toBe('one\n\ntwo');
    expect(replaceCount(view)).toBe(0);
    view.dispatch({ effects: settleVisualMode.of() });
    expect(replaceCount(view)).toBe(1); // caret in block 0 → block 1 rendered
    view.destroy();
  });

  it('re-segments when a partial delete collapses every cached block', () => {
    const { view, segment } = setup('\n\nalpha\n\nbeta');
    segment.mockClear();
    // Delete everything but the leading blank lines: not a whole-doc replace,
    // but every cached block collapses — the empty-map fallback re-segments
    // with what remains, clearing the stale decorations.
    view.dispatch({ changes: { from: 2, to: view.state.doc.length, insert: '' } });
    expect(segment).toHaveBeenCalledWith('\n\n');
    expect(replaceCount(view)).toBe(0);
    // Typing into the now block-less doc stays raw (no eager block minting —
    // see the whole-doc-delete test); the settle re-conceals.
    view.dispatch({ changes: { from: 2, to: 2, insert: 'one\n\ntwo' } });
    expect(replaceCount(view)).toBe(0);
    view.dispatch({ effects: settleVisualMode.of() });
    expect(segment).toHaveBeenCalledWith('\n\none\n\ntwo');
    view.destroy();
  });

  it('moving the cursor to another block re-derives the active block without re-segmenting', () => {
    const { view, segment, renderBlock } = setup(DOC);
    segment.mockClear();
    renderBlock.mockClear();

    // Move the caret into "gamma" (offset 14).
    view.dispatch({ selection: { anchor: 14 } });

    expect(segment).not.toHaveBeenCalled(); // uses the cached segmentation
    // alpha (block 0) was active → now inactive → rendered once (cache miss).
    expect(renderBlock).toHaveBeenCalledWith('alpha');
    // beta + gamma were already cached on the initial build → not re-rendered.
    expect(renderBlock).not.toHaveBeenCalledWith('beta');
    // gamma is now the active block → it is revealed as source (not replaced).
    expect(replaceCount(view)).toBe(2); // alpha + beta now rendered
    view.destroy();
  });

  it('a settle effect re-segments the whole document', () => {
    const { view, segment } = setup(DOC);
    segment.mockClear();

    view.dispatch({ effects: settleVisualMode.of() });

    expect(segment).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it('bounds the html cache (LRU) — an evicted block source re-renders (#739)', () => {
    // Two blocks per doc: "active\n\n<seed>". The caret stays at 0, so block 0
    // ("active") is always the source block and block 1 (the seed) renders +
    // caches. Settling a series of docs with DISTINCT seeds pushes >256 unique
    // sources through the memo; the first seed ("s0") is evicted. Re-rendering
    // it (settle back to a doc containing "s0") is a cache miss → renderBlock is
    // called for "s0" again, proving the cache is bounded (not unbounded).
    const seg = (source: string): VisualBlock[] => {
      const blocks: VisualBlock[] = [];
      let offset = 0;
      for (const chunk of source.split('\n\n')) {
        if (chunk.trim().length > 0) blocks.push({ start: offset, end: offset + chunk.length });
        offset += chunk.length + 2;
      }
      return blocks;
    };
    const renderBlock = vi.fn((src: string) => `<p>${src}</p>`);
    const docFor = (seed: string): string => `active\n\n${seed}`;
    const view = new EditorView({
      state: EditorState.create({ doc: docFor('s0'), extensions: [visualMode({ segment: vi.fn(seg), renderBlock })] }),
    });
    // Block 0 "active" is the cursor block; "s0" rendered + cached once.
    expect(renderBlock).toHaveBeenCalledWith('s0');

    // Settle 300 distinct seeds (> the 256 cap) → "s0" is evicted from the memo.
    for (let i = 1; i <= 300; i += 1) {
      const seed = `s${i}`;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: docFor(seed) },
        selection: { anchor: 0 },
      });
      view.dispatch({ effects: settleVisualMode.of() });
    }
    renderBlock.mockClear();

    // Settle back to a doc containing "s0": evicted, so it re-renders (cache miss).
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: docFor('s0') }, selection: { anchor: 0 } });
    view.dispatch({ effects: settleVisualMode.of() });
    expect(renderBlock).toHaveBeenCalledWith('s0');
    view.destroy();
  });

  it('keeps a hot block source cached across re-renders (#739 — no needless re-render)', () => {
    // Counterpart to the eviction test: a seed that stays within the LRU window
    // is NOT re-rendered when revisited, confirming the cache still memoizes.
    const renderBlock = vi.fn((src: string) => `<p>${src}</p>`);
    const view = new EditorView({
      state: EditorState.create({ doc: DOC, extensions: [visualMode({ segment: blockSegment, renderBlock })] }),
    });
    // "beta" + "gamma" cached on first build.
    renderBlock.mockClear();
    // Move caret into gamma then back to alpha — beta stays inactive throughout
    // and well within the cache window, so it is never re-rendered.
    view.dispatch({ selection: { anchor: 14 } });
    view.dispatch({ selection: { anchor: 0 } });
    expect(renderBlock).not.toHaveBeenCalledWith('beta');
    view.destroy();
  });

  it('no block is active when the cursor sits in a blank gap — everything renders', () => {
    const { view } = setup(DOC);
    view.dispatch({ selection: { anchor: 6 } }); // the blank line between alpha and beta
    expect(replaceCount(view)).toBe(3); // all three blocks rendered
    view.destroy();
  });

  it('clicking a rendered block places the caret inside it (activating it)', () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: DOC,
        extensions: [visualMode({ segment: blockSegment, renderBlock: (s) => `<p>${s}</p>` })],
      }),
      parent: document.body, // needs a live DOM so the mousedown routes through CM
    });
    // Cursor at 0 → "alpha" active; "beta" + "gamma" are widgets ("beta" first in DOM order).
    expect(view.contentDOM.querySelectorAll('.cm-visual-block').length).toBe(2);
    const beta = view.contentDOM.querySelector('.cm-visual-block');
    expect(beta).not.toBeNull();

    beta?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

    // The caret landed inside "beta" [7,11], so the StateField re-derives it as
    // the active block and reveals its source.
    const head = view.state.selection.main.head;
    expect(head).toBeGreaterThanOrEqual(7);
    expect(head).toBeLessThanOrEqual(11);
    view.destroy();
  });

  describe('caret lands at the clicked character within a widget (#435)', () => {
    const mountForClick = () => {
      const view = new EditorView({
        state: EditorState.create({
          doc: DOC,
          extensions: [visualMode({ segment: blockSegment, renderBlock: (s) => `<p>${s}</p>` })],
        }),
        parent: document.body,
      });
      // Cursor at 0 → "beta" [7,11] is the first rendered widget in DOM order.
      const widget = view.contentDOM.querySelector('.cm-visual-block') as HTMLElement;
      const textNode = widget.firstChild?.firstChild as Text; // <p>"beta"</p>
      return { view, widget, textNode };
    };
    const click = (widget: HTMLElement) =>
      widget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10 }));

    // Reset the coordinate→caret primitives jsdom doesn't implement after each case.
    const stub = (key: 'caretPositionFromPoint' | 'caretRangeFromPoint', fn: unknown) => {
      (document as unknown as Record<string, unknown>)[key] = fn;
      return () => delete (document as unknown as Record<string, unknown>)[key];
    };

    it('offsets the caret by the clicked text position (caretPositionFromPoint)', () => {
      const { view, widget, textNode } = mountForClick();
      const restore = stub('caretPositionFromPoint', () => ({ offsetNode: textNode, offset: 2 }));
      click(widget);
      expect(view.state.selection.main.head).toBe(9); // block start 7 + offset 2
      restore();
      view.destroy();
    });

    it('falls back to caretRangeFromPoint when caretPositionFromPoint is absent', () => {
      const { view, widget, textNode } = mountForClick();
      const restore = stub('caretRangeFromPoint', () => ({ startContainer: textNode, startOffset: 3 }));
      click(widget);
      expect(view.state.selection.main.head).toBe(10); // 7 + 3
      restore();
      view.destroy();
    });

    it('lands at the block end when the hit node is the widget element itself', () => {
      const { view, widget } = mountForClick();
      const restore = stub('caretPositionFromPoint', () => ({ offsetNode: widget, offset: 0 }));
      click(widget);
      expect(view.state.selection.main.head).toBe(11); // 7 + full "beta" length 4
      restore();
      view.destroy();
    });

    it('falls back to the block start when the hit is outside the widget', () => {
      const { view, widget } = mountForClick();
      const restore = stub('caretPositionFromPoint', () => ({ offsetNode: document.body, offset: 0 }));
      click(widget);
      expect(view.state.selection.main.head).toBe(7); // outside → block start
      restore();
      view.destroy();
    });

    it('falls back to the block start when no caret can be resolved', () => {
      const { view, widget } = mountForClick();
      const restore = stub('caretPositionFromPoint', () => null);
      click(widget);
      expect(view.state.selection.main.head).toBe(7);
      restore();
      view.destroy();
    });
  });

  describe('caret maps through the source↔visual offset map when provided (#451)', () => {
    // A renderer that drops a leading "# " — so the widget's rendered text differs
    // from the block source by exactly the collapsed delimiter, the case the
    // rendered-text approximation (#435) lands a couple characters early on.
    const headingRender = (src: string) => `<p>${src.replace(/^# /, '')}</p>`;
    // A faithful stand-in for the core's source↔visual map: a heading block's
    // visual chars all sit `# ` (2 chars) later in the source. (The real mapping
    // is the crate's offset map + golden vectors; here we only test the wiring.)
    const headingMap = (blockSource: string, visualChar: number): number =>
      visualChar + (blockSource.startsWith('# ') ? 2 : 0);

    const mount = (doc: string, mapToSource?: typeof headingMap) => {
      const view = new EditorView({
        state: EditorState.create({
          doc,
          extensions: [
            visualMode(
              mapToSource
                ? { segment: blockSegment, renderBlock: headingRender, mapToSource }
                : { segment: blockSegment, renderBlock: headingRender },
            ),
          ],
        }),
        parent: document.body,
      });
      const widget = view.contentDOM.querySelector('.cm-visual-block') as HTMLElement;
      const textNode = widget.firstChild?.firstChild as Text; // <p>"…"</p>
      return { view, widget, textNode };
    };
    // Resolve the click to `offset` within the widget's rendered text node.
    const clickAt = (widget: HTMLElement, textNode: Text, offset: number) => {
      (document as unknown as Record<string, unknown>).caretPositionFromPoint = () => ({
        offsetNode: textNode,
        offset,
      });
      widget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10 }));
      delete (document as unknown as Record<string, unknown>).caretPositionFromPoint;
    };

    // 'p' [0,1] active; '# beta' is block [3,9] → rendered "beta". Doc positions:
    // p0 ·1 ·2 #3 ' '4 b5 e6 t7 a8.
    it('lands on the exact source character, skipping the dropped "# " delimiter', () => {
      const { view, widget, textNode } = mount('p\n\n# beta', headingMap);
      clickAt(widget, textNode, 2); // click between 'e' and 't' in rendered "beta"
      // visual char 2 → source char 4 (+"# ") → doc pos 3 + 4 = 7, i.e. before 't'.
      expect(view.state.selection.main.head).toBe(7);
      view.destroy();
    });

    it('without the map, the same click lands early (in the collapsed delimiter)', () => {
      const { view, widget, textNode } = mount('p\n\n# beta'); // no mapToSource injected
      clickAt(widget, textNode, 2);
      // The rendered-text approximation adds the offset straight to the block
      // start: 3 + 2 = 5 (before 'b') — two characters early. This is the drift
      // #451 fixes; the assertion documents the contrast with the case above.
      expect(view.state.selection.main.head).toBe(5);
      view.destroy();
    });

    it('converts UTF-16↔character offsets around an astral char on both sides', () => {
      // '# 😀bc' is block [3,9] → rendered "😀bc". Doc: p0 ·1 ·2 #3 ' '4 😀5,6 b7 c8.
      const { view, widget, textNode } = mount('p\n\n# 😀bc', headingMap);
      clickAt(widget, textNode, 2); // UTF-16 offset 2 in "😀bc" = start of 'b' (😀 = 2 units)
      // visual UTF-16 2 → visual char 1 → source char 3 (+"# ") → UTF-16 4 (past
      // the surrogate pair) → doc pos 3 + 4 = 7, exactly on source 'b'.
      expect(view.state.selection.main.head).toBe(7);
      view.destroy();
    });

    it('resolves the clicked block by exact start, not a previous adjacent block', () => {
      // Two ADJACENT blocks: block 0 [0,3] "# a" ends exactly where block 1 [3,6]
      // "# b" begins. Clicking block 1's widget must map against block 1's source.
      // An inclusive containment check would have matched block 0 (its exclusive
      // end == block 1's start) and mapped the click against "# a".
      const adjacentSegment = (): VisualBlock[] => [
        { start: 0, end: 3 },
        { start: 3, end: 6 },
      ];
      const view = new EditorView({
        state: EditorState.create({
          doc: '# a# b', // #0 ' '1 a2 #3 ' '4 b5
          extensions: [visualMode({ segment: adjacentSegment, renderBlock: headingRender, mapToSource: headingMap })],
        }),
        parent: document.body,
      });
      // Cursor at 0 → block 0 active; block 1 ("b") is the only rendered widget.
      const widget = view.contentDOM.querySelector('.cm-visual-block') as HTMLElement;
      const textNode = widget.firstChild?.firstChild as Text;
      clickAt(widget, textNode, 0); // start of rendered "b"
      // block 1 [3,6] "# b": visual 0 → source 2 (+"# ") → doc 3 + 2 = 5, on 'b'.
      expect(view.state.selection.main.head).toBe(5);
      view.destroy();
    });
  });
});
