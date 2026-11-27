import { describe, it, expect, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { blockRangeAt, SplitPaneSync } from './split-sync';
import { externalSync } from './editor-extensions';

const DOC = '# Title\n\nFirst paragraph line one.\nline two.\n\nSecond block.\n';

describe('blockRangeAt', () => {
  it('expands a caret to its contiguous non-blank block', () => {
    // Caret inside "line two." — the block is both paragraph lines.
    const offset = DOC.indexOf('line two');
    const block = blockRangeAt(DOC, offset);
    expect(DOC.slice(block.from, block.to)).toBe('First paragraph line one.\nline two.');
  });

  it('a single-line block is just that line', () => {
    const offset = DOC.indexOf('# Title') + 2;
    const block = blockRangeAt(DOC, offset);
    expect(DOC.slice(block.from, block.to)).toBe('# Title');
  });

  it('a caret on a blank separator anchors to the blank line itself', () => {
    const offset = DOC.indexOf('\n\nSecond') + 1;
    const block = blockRangeAt(DOC, offset);
    expect(DOC.slice(block.from, block.to)).toBe('');
  });

  it('clamps out-of-range offsets', () => {
    expect(() => blockRangeAt(DOC, 10_000)).not.toThrow();
    expect(() => blockRangeAt(DOC, -5)).not.toThrow();
    const last = blockRangeAt(DOC, DOC.length);
    expect(last.from).toBeLessThanOrEqual(last.to);
  });

  it('handles a document with no blank lines (one block)', () => {
    const text = 'a\nb\nc';
    expect(blockRangeAt(text, 2)).toEqual({ from: 0, to: 5 });
  });
});

describe('SplitPaneSync', () => {
  const mount = (): { sync: SplitPaneSync; visual: EditorView; source: EditorView } => {
    const sync = new SplitPaneSync();
    const visual = new EditorView({
      state: EditorState.create({ doc: DOC, extensions: [sync.extension('visual')] }),
      parent: document.body,
    });
    const source = new EditorView({
      state: EditorState.create({ doc: DOC, extensions: [sync.extension('source')] }),
      parent: document.body,
    });
    return { sync, visual, source };
  };

  it('a local caret move in one pane bands the counterpart block in the peer', () => {
    const { visual, source } = mount();
    try {
      const offset = DOC.indexOf('line two');
      visual.dispatch({ selection: { anchor: offset }, userEvent: 'select' });
      // The peer (source) shows the counterpart band over the block's lines.
      expect(source.dom.querySelectorAll('.cm-au-counterpart').length).toBeGreaterThan(0);
      // The origin pane does not band itself.
      expect(visual.dom.querySelectorAll('.cm-au-counterpart')).toHaveLength(0);
    } finally {
      visual.destroy();
      source.destroy();
    }
  });

  it('an externalSync (relay) selection change never echoes a band back', () => {
    const { visual, source } = mount();
    try {
      source.dispatch({
        changes: { from: 0, to: 0, insert: 'x' },
        annotations: externalSync.of(true),
      });
      expect(visual.dom.querySelectorAll('.cm-au-counterpart')).toHaveLength(0);
    } finally {
      visual.destroy();
      source.destroy();
    }
  });

  it('tracks the caret owner across panes and clears the owner band on focus', () => {
    const { sync, visual, source } = mount();
    try {
      const owners: string[] = [];
      sync.onActivePane = (pane) => owners.push(pane);
      source.dispatch({ selection: { anchor: 3 }, userEvent: 'select' });
      expect(sync.activePane).toBe('source');
      visual.dispatch({ selection: { anchor: 5 }, userEvent: 'select' });
      expect(sync.activePane).toBe('visual');
      expect(owners).toEqual(['source', 'visual']);
      // Focusing a pane clears its own band (it is now the origin).
      sync.paneFocused('source');
      expect(sync.activePane).toBe('source');
      expect(source.dom.querySelectorAll('.cm-au-counterpart')).toHaveLength(0);
    } finally {
      visual.destroy();
      source.destroy();
    }
  });

  it('the band maps through subsequent document changes', () => {
    const { visual, source } = mount();
    try {
      visual.dispatch({ selection: { anchor: DOC.indexOf('Second') }, userEvent: 'select' });
      const before = source.dom.querySelectorAll('.cm-au-counterpart').length;
      expect(before).toBeGreaterThan(0);
      // A relayed insert above the band must not throw or drop the band.
      source.dispatch({ changes: { from: 0, to: 0, insert: 'x' }, annotations: externalSync.of(true) });
      expect(source.dom.querySelectorAll('.cm-au-counterpart').length).toBe(before);
    } finally {
      visual.destroy();
      source.destroy();
    }
  });

  it('re-anchors the band after the relayed splice lands (the docs converge)', async () => {
    const { visual, source } = mount();
    try {
      // Simulate a keystroke in the visual pane: doc + selection change in ONE
      // local transaction (an insert at the head of the Title block).
      const at = DOC.indexOf('Title');
      visual.dispatch({
        changes: { from: at, to: at, insert: 'XX' },
        selection: { anchor: at + 2 },
        userEvent: 'input.type',
      });
      // The immediate band was computed against source's PRE-relay doc; now
      // the host relays the splice (externalSync) and the band re-anchors.
      source.dispatch({ changes: { from: at, to: at, insert: 'XX' }, annotations: externalSync.of(true) });
      await Promise.resolve();
      await Promise.resolve();
      const banded = source.dom.querySelector('.cm-au-counterpart');
      expect(banded?.textContent ?? '').toContain('XXTitle');
    } finally {
      visual.destroy();
      source.destroy();
    }
  });

  it('suppresses scroll echo inside the re-entrancy window', () => {
    const { sync, visual, source } = mount();
    try {
      // A caret move arms the suppression window; an immediate scroll event
      // must not re-dispatch into the origin (no throw, no loop).
      const dispatchSpy = vi.spyOn(visual, 'dispatch');
      source.dispatch({ selection: { anchor: 3 }, userEvent: 'select' });
      const callsAfterCaret = dispatchSpy.mock.calls.length;
      sync.paneScrolled('source'); // inside the window — ignored
      expect(dispatchSpy.mock.calls.length).toBe(callsAfterCaret);
    } finally {
      visual.destroy();
      source.destroy();
    }
  });
});

describe('attachSplitSync / SplitSyncGroup', () => {
  it('attaches one controller per group and mirrors the caret owner onto it', async () => {
    const { attachSplitSync } = await import('./split-sync');
    const { createSplitSyncGroup } = await import('./split-sync-group');
    const group = createSplitSyncGroup();
    const controller = attachSplitSync(group);
    expect(attachSplitSync(group)).toBe(controller); // idempotent
    const seen: string[] = [];
    group.onActivePane = (pane) => seen.push(pane);
    controller.paneFocused('source');
    expect(group.activePane).toBe('source');
    expect(seen).toEqual(['source']);
  });
});

describe('SplitPaneSync — scroll alignment', () => {
  const mountPair = (): { sync: SplitPaneSync; visual: EditorView; source: EditorView } => {
    const sync = new SplitPaneSync();
    const visual = new EditorView({
      state: EditorState.create({ doc: DOC, extensions: [sync.extension('visual')] }),
      parent: document.body,
    });
    const source = new EditorView({
      state: EditorState.create({ doc: DOC, extensions: [sync.extension('source')] }),
      parent: document.body,
    });
    return { sync, visual, source };
  };

  it('aligns the peer to the top-most shared block on a manual scroll', () => {
    const { sync, visual, source } = mountPair();
    try {
      // jsdom has no layout: stub the geometry read to a known position.
      const at = DOC.indexOf('Second block');
      vi.spyOn(visual, 'posAtCoords').mockReturnValue(at);
      const dispatchSpy = vi.spyOn(source, 'dispatch');
      sync.paneScrolled('visual');
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      // A follow-up scroll inside the suppression window is swallowed.
      sync.paneScrolled('visual');
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
    } finally {
      visual.destroy();
      source.destroy();
    }
  });

  it('is a no-op without a geometry hit or without a peer', () => {
    const { sync, visual, source } = mountPair();
    try {
      const dispatchSpy = vi.spyOn(source, 'dispatch');
      vi.spyOn(visual, 'posAtCoords').mockReturnValue(null);
      sync.paneScrolled('visual'); // no resolvable top position → quiet
      expect(dispatchSpy).not.toHaveBeenCalled();
      // A lone pane (peer unregistered) never dispatches either.
      sync.unregister('source');
      vi.spyOn(visual, 'posAtCoords').mockReturnValue(0);
      expect(() => sync.paneScrolled('visual')).not.toThrow();
      // Caret moves without a peer are quiet too.
      expect(() => sync.caretMoved('visual', 0)).not.toThrow();
      expect(dispatchSpy).not.toHaveBeenCalled();
    } finally {
      visual.destroy();
      source.destroy();
    }
  });

  it('the scroll DOM listener routes into paneScrolled (and detaches on destroy)', () => {
    const { sync, visual, source } = mountPair();
    const spy = vi.spyOn(sync, 'paneScrolled');
    try {
      visual.scrollDOM.dispatchEvent(new Event('scroll'));
      expect(spy).toHaveBeenCalledWith('visual');
    } finally {
      visual.destroy();
      source.destroy();
    }
    spy.mockClear();
    visual.scrollDOM.dispatchEvent(new Event('scroll'));
    expect(spy).not.toHaveBeenCalled();
  });
});
