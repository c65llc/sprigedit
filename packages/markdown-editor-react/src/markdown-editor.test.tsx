import { describe, it, expect, vi } from 'vitest';
import { createRef, useLayoutEffect, useRef, useState } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
// Import the implementation DIRECTLY (not the `React.lazy` wrapper in
// `./markdown-editor`, #740): these assert the editor's synchronous CM6
// behavior, which `render()` can observe immediately only when the component is
// not behind a Suspense boundary. The lazy boundary itself is covered by
// `markdown-editor-lazy.test.tsx`.
import { MarkdownEditor, type MarkdownEditorHandle, type EditorSigil } from './markdown-editor-impl';
import type { InsertTemplate } from '@sprigedit/markdown-editor';

const hashtag: EditorSigil = { sigil: '#', pattern: /(?:^|[^\w`])#([a-z0-9][a-z0-9_-]*)/gi };

// Reach the live EditorView for a mounted editor to simulate user edits
// deterministically (CM6's contenteditable typing is unreliable in jsdom).
const viewOf = (container: HTMLElement): EditorView => {
  const view = EditorView.findFromDOM(container.querySelector('.cm-editor')!);
  if (view === null) throw new Error('no EditorView mounted');
  return view;
};

const IDLE_CTX = {
  bold: false,
  italic: false,
  strike: false,
  highlight: false,
  inlineCode: false,
  inLink: false,
  headingLevel: 0,
  inBlockQuote: false,
  inCodeFence: false,
  listKind: 'none' as const,
};

// A toolbar fake whose only meaningful hook is `insertTemplate` (table) — table
// insertion is a core template now (#1018), so it rides the injected hook.
const tableToolbar = () => ({
  selectionContext: () => IDLE_CTX,
  toggleInline: (source: string, range: { start: number; end: number }) => ({ newSource: source, selection: range }),
  toggleBlock: (source: string, range: { start: number; end: number }) => ({ newSource: source, selection: range }),
  insertTemplate: (source: string, range: { start: number; end: number }, _template: InsertTemplate) => {
    const before = source.slice(0, range.start);
    const after = source.slice(range.end);
    const lead =
      before === '' ? '' : /\n[^\S\n]*\n[^\S\n]*$/.test(before) ? '' : /\n[^\S\n]*$/.test(before) ? '\n' : '\n\n';
    const trail = after === '' ? '\n' : after.startsWith('\n') ? '\n' : '\n\n';
    const skeleton = '| Column | Column |\n| --- | --- |\n| Cell | Cell |';
    const insert = `${lead}${skeleton}${trail}`;
    const labelStart = range.start + lead.length + skeleton.indexOf('Column');
    return {
      newSource: source.slice(0, range.start) + insert + after,
      selection: { start: labelStart, end: labelStart + 6 },
    };
  },
});

describe('MarkdownEditor', () => {
  it('does not roll back a newer input while acknowledging an older controlled value', () => {
    function ControlledEditor() {
      const [value, setValue] = useState('');
      const host = useRef<HTMLDivElement>(null);
      // Deliver a second input after the first host commit, before passive
      // effects. This is the Firefox rapid-input ordering observed in #2940.
      useLayoutEffect(() => {
        if (value !== 'a' || host.current === null) return;
        viewOf(host.current).dispatch({
          changes: { from: 1, insert: 'b' },
          selection: { anchor: 2 },
          userEvent: 'input.type',
        });
      }, [value]);
      return (
        <div ref={host}>
          <MarkdownEditor value={value} onChange={setValue} />
        </div>
      );
    }
    const { container } = render(<ControlledEditor />);
    const view = viewOf(container);
    act(() => view.dispatch({ changes: { from: 0, insert: 'a' }, selection: { anchor: 1 }, userEvent: 'input.type' }));
    expect(view.state.doc.toString()).toBe('ab');
    expect(view.state.selection.main.head).toBe(2);
  });

  it('renders the initial value into the editor', () => {
    const { container } = render(<MarkdownEditor value="hello #world" onChange={() => {}} sigils={[hashtag]} />);
    expect(container.querySelector('.cm-content')!.textContent).toContain('hello #world');
  });

  it('decorates inline mentions with a per-sigil marked span', () => {
    const { container } = render(<MarkdownEditor value="hello #world" onChange={() => {}} sigils={[hashtag]} />);
    const mark = container.querySelector('.cm-au-mention[data-sigil="#"]');
    expect(mark).not.toBeNull();
    expect(mark!.textContent).toBe('#world');
  });

  it('forwards aria-label to the editable region', () => {
    render(<MarkdownEditor value="" onChange={() => {}} aria-label="New entry body" />);
    expect(screen.getByLabelText('New entry body')).toBeInTheDocument();
  });

  it('updates the editable region aria-label when the prop changes (new ↔ edit mode)', () => {
    const { rerender } = render(<MarkdownEditor value="" onChange={() => {}} aria-label="New entry body" />);
    expect(screen.getByLabelText('New entry body')).toBeInTheDocument();
    rerender(<MarkdownEditor value="" onChange={() => {}} aria-label="Edit entry body" />);
    expect(screen.getByLabelText('Edit entry body')).toBeInTheDocument();
    expect(screen.queryByLabelText('New entry body')).toBeNull();
  });

  it('shows a placeholder when empty', () => {
    const { container } = render(<MarkdownEditor value="" onChange={() => {}} placeholder="Write something…" />);
    expect(container.querySelector('.cm-placeholder')?.textContent).toBe('Write something…');
  });

  it('applies the au-md-editor class plus any caller className', () => {
    const { container } = render(<MarkdownEditor value="" onChange={() => {}} className="composer__editor" />);
    const root = container.querySelector('.au-md-editor');
    expect(root).toHaveClass('composer__editor');
  });

  it('calls onChange with the new document on edit', () => {
    const onChange = vi.fn();
    const { container } = render(<MarkdownEditor value="a" onChange={onChange} />);
    const view = viewOf(container);
    view.dispatch({ changes: { from: 1, insert: 'b' } });
    expect(onChange).toHaveBeenLastCalledWith('ab');
  });

  it('reconciles an external value change without remounting', () => {
    const { container, rerender } = render(<MarkdownEditor value="first" onChange={() => {}} />);
    const view = viewOf(container);
    rerender(<MarkdownEditor value="second" onChange={() => {}} />);
    // Same view instance, new content.
    expect(viewOf(container)).toBe(view);
    expect(container.querySelector('.cm-content')!.textContent).toContain('second');
  });

  it('does not call onChange when the parent reseeds the value prop (no echo)', () => {
    // A parent-driven value change is tagged externalSync, so the update
    // listener must not report it back as a user edit.
    const onChange = vi.fn();
    const { rerender } = render(<MarkdownEditor value="first" onChange={onChange} />);
    rerender(<MarkdownEditor value="second" onChange={onChange} />);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not redispatch when the value prop matches the current doc', () => {
    const onChange = vi.fn();
    const { rerender } = render(<MarkdownEditor value="x" onChange={onChange} />);
    rerender(<MarkdownEditor value="x" onChange={onChange} aria-label="noop change" />);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('fires onSubmit on Ctrl+Enter', () => {
    const onSubmit = vi.fn();
    const { container } = render(<MarkdownEditor value="note" onChange={() => {}} onSubmit={onSubmit} />);
    fireEvent.keyDown(container.querySelector('.cm-content')!, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('fires onSubmit on Cmd+Enter too (both modifiers accepted on every platform)', () => {
    const onSubmit = vi.fn();
    const { container } = render(<MarkdownEditor value="note" onChange={() => {}} onSubmit={onSubmit} />);
    fireEvent.keyDown(container.querySelector('.cm-content')!, { key: 'Enter', metaKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('plain Enter inserts a newline by default (multi-line contract)', () => {
    const onSubmit = vi.fn();
    const onChange = vi.fn();
    const { container } = render(<MarkdownEditor value="note" onChange={onChange} onSubmit={onSubmit} />);
    fireEvent.keyDown(container.querySelector('.cm-content')!, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalled();
  });

  it('submitOnEnter (#643): plain Enter submits instead of inserting a newline', () => {
    const onSubmit = vi.fn();
    const onChange = vi.fn();
    const { container } = render(
      <MarkdownEditor value="water the plants" onChange={onChange} onSubmit={onSubmit} submitOnEnter />,
    );
    fireEvent.keyDown(container.querySelector('.cm-content')!, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled(); // the keystroke was consumed, not typed
    // The modifier shortcut keeps working alongside it.
    fireEvent.keyDown(container.querySelector('.cm-content')!, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('focuses via the imperative ref handle', () => {
    const ref = createRef<MarkdownEditorHandle>();
    const { container } = render(<MarkdownEditor value="" onChange={() => {}} ref={ref} />);
    ref.current!.focus();
    // CM6 doesn't toggle `cm-focused` under jsdom (no real focus events); assert
    // DOM focus landed on the editable region instead.
    expect(container.querySelector('.cm-content')).toBe(document.activeElement);
  });

  it('inserts a GFM table skeleton via the imperative ref handle', () => {
    const ref = createRef<MarkdownEditorHandle>();
    const onChange = vi.fn();
    // Table insertion is a core template now (#1018), so it rides the toolbar's
    // injected `insertTemplate` hook like every other format command.
    render(<MarkdownEditor value="" onChange={onChange} toolbar={tableToolbar()} ref={ref} />);
    ref.current!.insertTable();
    const inserted = onChange.mock.calls.at(-1)?.[0] as string;
    expect(inserted).toContain('|');
    expect(inserted).toMatch(/\| *-+ *\|/); // the header separator row
  });

  it('auto-focuses on mount when asked', () => {
    const { container } = render(<MarkdownEditor value="" onChange={() => {}} autoFocus />);
    expect(container.querySelector('.cm-content')).toBe(document.activeElement);
  });

  it('tears down the EditorView on unmount', () => {
    const { container, unmount } = render(<MarkdownEditor value="" onChange={() => {}} />);
    expect(container.querySelector('.cm-editor')).not.toBeNull();
    unmount();
    expect(document.querySelector('.cm-editor')).toBeNull();
  });
});

describe('MarkdownEditor — the ref handle', () => {
  // What each method DOES is the framework-free core's to test
  // (`@sprigedit/markdown-editor`'s mount-handle.test.ts). What this component
  // owns is the one handle it gives `ref`: every method reaches the live editor.
  it('delegates every handle method to the mounted editor', () => {
    const ref = createRef<MarkdownEditorHandle>();
    const onChange = vi.fn();
    const { container } = render(
      <MarkdownEditor
        value="alpha"
        onChange={onChange}
        toolbar={tableToolbar()}
        format={{ formatDocument: (source: string) => ({ newSource: `${source}.`, caretMap: (p: number) => p }) }}
        blockInsert={{ items: [{ id: 'check', label: 'Checklist', fallback: 'task list', template: '- [ ] ' }] }}
        imageInsert={{ getStrategy: () => 'link' as const }}
        ref={ref}
      />,
    );
    const view = viewOf(container);
    const handle = ref.current!;

    handle.spliceRange(5, 5, ' beta');
    expect(view.state.doc.toString()).toBe('alpha beta');
    handle.scrollToOffset(5);
    expect(view.state.selection.main.head).toBe(5);
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    expect(handle.selectedText()).toBe('alpha');
    handle.replaceSelection('gamma');
    expect(view.state.doc.toString()).toBe('gamma beta');
    view.dispatch({ selection: { anchor: 0, head: 6 } });
    handle.deleteSelection();
    expect(view.state.doc.toString()).toBe('beta');
    handle.undo();
    expect(view.state.doc.toString()).toBe('gamma beta');
    handle.redo();
    expect(view.state.doc.toString()).toBe('beta');
    handle.insertBlock('# Title');
    expect(view.state.doc.toString()).toBe('beta\n\n# Title');
    handle.formatDocument();
    expect(view.state.doc.toString()).toBe('beta\n\n# Title.');
    handle.format('bold'); // the table fake echoes inline toggles unchanged
    handle.settle();
    handle.find();
    expect(container.querySelector('.au-find')).not.toBeNull();
    handle.findWithReplace();
    handle.findNext();
    handle.findPrevious();
    handle.closeFind();
    expect(container.querySelector('.au-find')).toBeNull();
    const click = vi.spyOn(container.querySelector<HTMLInputElement>('input[type="file"]')!, 'click');
    handle.insertImage();
    expect(click).toHaveBeenCalledTimes(1);
    act(() => handle.insertBlockMenu());
    expect(document.querySelector('.au-blockinsert')).not.toBeNull();
  });

  // An inline callback ref is a new function every render, so React detaches
  // the old one (null) and attaches the new one on every commit. If the handle
  // were rebuilt each time, a host that keeps it in state would re-render
  // forever; one handle for the component's life lets that state settle.
  it('settles with an inline callback ref that stores the handle in state', () => {
    let renders = 0;
    const handles = new Set<MarkdownEditorHandle>();
    function Host(): React.JSX.Element {
      renders += 1;
      const [handle, setHandle] = useState<MarkdownEditorHandle | null>(null);
      if (handle !== null) handles.add(handle);
      return <MarkdownEditor value="x" onChange={() => {}} ref={(next) => setHandle(next)} />;
    }
    render(<Host />);
    expect(handles.size).toBe(1);
    expect(renders).toBeLessThan(5);
  });

  it('is inert, not broken, once the editor is gone', () => {
    const ref = createRef<MarkdownEditorHandle>();
    const { unmount } = render(<MarkdownEditor value="alpha" onChange={() => {}} ref={ref} />);
    const handle = ref.current!;
    unmount();
    expect(handle.selectedText()).toBe('');
    expect(() => {
      handle.focus();
      handle.insertTable();
      handle.settle();
      handle.insertBlock('x');
      handle.format('bold');
      handle.formatDocument();
      handle.scrollToOffset(0);
      handle.spliceRange(0, 0, 'x');
      handle.find();
      handle.findWithReplace();
      handle.findNext();
      handle.findPrevious();
      handle.undo();
      handle.redo();
      handle.replaceSelection('x');
      handle.deleteSelection();
      handle.closeFind();
      handle.insertBlockMenu();
      handle.insertImage();
    }).not.toThrow();
  });
});
