// The Preact component for the Markdown editor: a thin wrapper over the
// framework-free `mountMarkdownEditor`. It renders the host `div`, mounts the
// editor into it once, hands it the full current props on every commit, and
// destroys it on unmount — the same contract as the React component in
// `@sprigedit/markdown-editor-react`.
//
// It imports nothing from `preact/compat`: compat installs global `options`
// hooks on import (`onChange` → `onInput` on text inputs, `className` mapping)
// that would change the behaviour of the whole host app.
import { h, type ComponentChild, type Ref } from 'preact';
import { useImperativeHandle, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  mountMarkdownEditor,
  type MarkdownEditorController,
  type MarkdownEditorHandle,
  type MarkdownEditorOptions,
} from '@sprigedit/markdown-editor/mount';

export type { MarkdownEditorHandle, MarkdownEditorOptions } from '@sprigedit/markdown-editor/mount';

export interface MarkdownEditorProps extends MarkdownEditorOptions {
  readonly className?: string;
  /** Receives the editor's `MarkdownEditorHandle`: a ref object or a callback. */
  readonly handleRef?: Ref<MarkdownEditorHandle>;
}

/**
 * The Markdown editor as a Preact component. `value`/`onChange` keep the
 * document a plain string; every other prop is a `MarkdownEditorOptions` field.
 * `handleRef` (not `ref`, which plain Preact keeps for the component instance)
 * receives a `MarkdownEditorHandle` that stays the same object for the
 * component's life and forwards to the live editor: its methods are no-ops
 * before mount and after unmount. When `handleRef` changes identity, the old
 * ref receives `null` and the new one that same handle.
 */
export function MarkdownEditor({ className, handleRef, ...options }: MarkdownEditorProps): ComponentChild {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<MarkdownEditorController | null>(null);
  // The props of the latest render. Mount reads its create-time options once,
  // so it must read these rather than whatever render first scheduled it.
  const optionsRef = useRef<MarkdownEditorOptions>(options);
  optionsRef.current = options;

  // The handle, never the controller: a host must not reach update/destroy.
  // Built once (lazy state), so it is the same object for the component's
  // life. Preact's `useImperativeHandle` re-runs whenever `handleRef` changes
  // identity — an inline callback does, every render — handing the old ref
  // `null` and the new one the handle; returning the same object each time
  // lets a host that stores it in state settle instead of re-rendering forever.
  const [handle] = useState((): MarkdownEditorHandle => ({
    focus: () => editorRef.current?.focus(),
    insertTable: () => editorRef.current?.insertTable(),
    settle: () => editorRef.current?.settle(),
    insertBlock: (source) => editorRef.current?.insertBlock(source),
    format: (command) => editorRef.current?.format(command),
    formatDocument: () => editorRef.current?.formatDocument(),
    scrollToOffset: (offset) => editorRef.current?.scrollToOffset(offset),
    spliceRange: (start, end, text) => editorRef.current?.spliceRange(start, end, text),
    find: () => editorRef.current?.find(),
    findWithReplace: () => editorRef.current?.findWithReplace(),
    findNext: () => editorRef.current?.findNext(),
    findPrevious: () => editorRef.current?.findPrevious(),
    undo: () => editorRef.current?.undo(),
    redo: () => editorRef.current?.redo(),
    selectedText: () => editorRef.current?.selectedText() ?? '',
    replaceSelection: (text) => editorRef.current?.replaceSelection(text),
    deleteSelection: () => editorRef.current?.deleteSelection(),
    closeFind: () => editorRef.current?.closeFind(),
    insertBlockMenu: () => editorRef.current?.insertBlockMenu(),
    insertImage: (source) => editorRef.current?.insertImage(source),
  }));
  useImperativeHandle(handleRef ?? null, () => handle, [handle]);

  // Mount during the first commit, so the editor exists as soon as the
  // component is in the DOM (Preact defers passive effects to after paint).
  // The host `div` is rendered by the time a layout effect runs.
  useLayoutEffect(() => {
    const editor = mountMarkdownEditor(hostRef.current!, optionsRef.current);
    editorRef.current = editor;
    return () => {
      editor.destroy();
      editorRef.current = null;
    };
  }, []);

  // Hand the editor the full current props during commit, before the browser
  // can deliver another input. A passive effect can lag behind CodeMirror: an
  // older echoed value then removes and reinserts a newer keystroke and maps its
  // caret backwards (#2940). `update` itself dispatches only what changed.
  useLayoutEffect(() => {
    editorRef.current?.update(options);
  });

  return h('div', { ref: hostRef, class: ['au-md-editor', className].filter(Boolean).join(' ') });
}
