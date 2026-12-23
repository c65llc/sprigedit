import { describe, it, expect } from 'vitest';
import { render, act } from '@testing-library/react';
import { useState } from 'react';
import { EditorView } from '@codemirror/view';
import { undo } from '@codemirror/commands';
import MarkdownEditor from './markdown-editor-impl';
import { createSplitSyncGroup } from '@sprigedit/markdown-editor';

/**
 * The split-view relay (#2178): two `<MarkdownEditor>` panes bound to ONE host
 * string. A keystroke in one pane must reach the other as an INCREMENTAL
 * splice (never the old whole-document replace), so the passive pane's caret
 * maps through instead of resetting.
 */

const paneViews = (container: HTMLElement): EditorView[] =>
  [...container.querySelectorAll<HTMLElement>('.cm-editor')].map((dom) => EditorView.findFromDOM(dom) as EditorView);

const Harness = ({ initial }: { readonly initial: string }): React.JSX.Element => {
  const [body, setBody] = useState(initial);
  const [group] = useState(createSplitSyncGroup);
  return (
    <div>
      <MarkdownEditor value={body} onChange={setBody} sync={{ group, pane: 'visual' }} aria-label="Visual pane" />
      <MarkdownEditor
        value={body}
        onChange={setBody}
        mode="source"
        sync={{ group, pane: 'source' }}
        aria-label="Source pane"
      />
    </div>
  );
};

describe('split-view incremental relay (#2178)', () => {
  it('relays an edit pane→pane and PRESERVES the passive pane caret across it', () => {
    const { container } = render(<Harness initial="# Title\n\nHello world." />);
    const [visual, source] = paneViews(container);
    expect(visual).toBeDefined();
    expect(source).toBeDefined();
    // Park the source pane's caret at the very end.
    const endPos = source!.state.doc.length;
    act(() => source!.dispatch({ selection: { anchor: endPos } }));
    // Type at the START of the visual pane (a genuine user edit).
    act(() => {
      visual!.dispatch({ changes: { from: 0, to: 0, insert: 'X' }, userEvent: 'input.type' });
    });
    // Both panes converge on the one host string…
    expect(source!.state.doc.toString()).toBe(visual!.state.doc.toString());
    expect(visual!.state.doc.toString().startsWith('X#')).toBe(true);
    // …and the passive pane's caret MAPPED through the splice (end shifted by
    // one) instead of resetting to 0 as the old full-document replace did.
    expect(source!.state.selection.main.head).toBe(endPos + 1);
  });

  it('a relayed change stays out of the passive pane history (undo never diverges)', () => {
    const { container } = render(<Harness initial="abc" />);
    const [visual, source] = paneViews(container);
    act(() => {
      visual!.dispatch({ changes: { from: 3, to: 3, insert: 'd' }, userEvent: 'input.type' });
    });
    expect(source!.state.doc.toString()).toBe('abcd');
    // Undo in the passive pane: nothing local to undo — the doc must not
    // roll back the peer's keystroke out from under the host string.
    act(() => {
      undo(source!);
    });
    expect(source!.state.doc.toString()).toBe('abcd');
  });
});
