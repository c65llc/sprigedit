// StrictMode double-mounts every effect: mount, destroy, mount again on the SAME
// host div. The editor's children belong to `mountMarkdownEditor`, so the first
// controller's `destroy` must leave nothing behind for the second to sit beside,
// and the `ref` handle must reach the controller that survived.
import { describe, it, expect } from 'vitest';
import { StrictMode, createRef } from 'react';
import { render, act } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { MarkdownEditor, type MarkdownEditorHandle } from './markdown-editor-impl';

describe('MarkdownEditor under StrictMode', () => {
  it('ends with exactly one picker and one editor, a live handle and a reconciled value', () => {
    const ref = createRef<MarkdownEditorHandle>();
    const changes: string[] = [];
    const ui = (value: string) => (
      <StrictMode>
        <MarkdownEditor value={value} onChange={(v) => changes.push(v)} ref={ref} />
      </StrictMode>
    );
    const { container, rerender } = render(ui('one'));
    const host = container.querySelector('.au-md-editor')!;
    expect(host.querySelectorAll('input[type="file"]')).toHaveLength(1);
    expect(host.querySelectorAll('.cm-editor')).toHaveLength(1);
    expect(host.childElementCount).toBe(2);

    rerender(ui('one two'));
    const view = EditorView.findFromDOM(host.querySelector('.cm-editor')!)!;
    expect(view.state.doc.toString()).toBe('one two');
    expect(changes).toEqual([]);

    act(() => ref.current!.spliceRange(0, 3, 'ONE'));
    expect(view.state.doc.toString()).toBe('ONE two');
    expect(changes).toEqual(['ONE two']);
  });
});
