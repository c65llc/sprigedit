// The heavy implementation of <MarkdownEditor>: the React wrapper over
// `./mount` (the framework-free editor), and through it the full CodeMirror 6
// extension stack (`editor-extensions` → @codemirror/view, /state,
// /commands, /lang-markdown, /language, /autocomplete, visual/rich mode, the
// floating toolbar, code highlighting). Code-split OUT of the package barrel's
// initial chunk (#740): consumers import the thin `React.lazy` wrapper from
// `./markdown-editor`, which dynamically `import()`s THIS module, so the CM6
// graph lands in its own async chunk instead of every app's first load.
import { useEffect, useLayoutEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import {
  mountMarkdownEditor,
  type MarkdownEditorController,
  type MarkdownEditorHandle,
  type MarkdownEditorOptions,
} from '@sprigedit/markdown-editor/mount';

// The handle, the options and every type they name now live in the
// framework-free `@sprigedit/markdown-editor/mount`; they are re-exported
// here so every existing import path keeps working.
export type {
  MarkdownEditorHandle,
  MarkdownEditorOptions,
  MarkdownEditorController,
  FormatCommandId,
  EditorMode,
  EditorSigil,
  MentionSource,
  MentionOption,
  VisualModeOptions,
  VisualBlock,
  RichModeOptions,
  RichRun,
  RichRunKind,
  RichRunClass,
  RichAffordance,
  RichBlockProjection,
  FloatingToolbarOptions,
  FormatDocumentOptions,
  FormatDocumentResult,
  ImageInsertOptions,
  AssetPutFn,
  ImageEmbedStrategy,
  BlockInsertOptions,
  BlockInsertItem,
  BlockInsertIcon,
  PaneSyncOptions,
  SplitPane,
} from '@sprigedit/markdown-editor/mount';

export interface MarkdownEditorProps extends MarkdownEditorOptions {
  readonly className?: string;
  readonly ref?: Ref<MarkdownEditorHandle>;
}

/**
 * Shared markdown **editor** surface (CodeMirror 6). Edits raw markdown with
 * live mention decorations, `#`/`@` autocomplete, markdown shortcuts, and list
 * auto-continue, while keeping `value`/`onChange` a plain string so an app's
 * draft store + derivation pipeline are unchanged. ⌘↵ fires `onSubmit`.
 *
 * A thin React wrapper over `mountMarkdownEditor`: it renders the host `div`,
 * mounts the editor into it once, hands it the full current props on every
 * commit, and destroys it on unmount.
 */
export const MarkdownEditor = ({ className, ref, ...options }: MarkdownEditorProps): React.JSX.Element => {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<MarkdownEditorController | null>(null);

  // One handle for the component's life, delegating to whichever controller is
  // live. Set during commit (before the mount effect, as it always was), so a
  // parent may hold it early: every method is a no-op until the editor mounts,
  // and it survives a StrictMode remount that swaps the controller under it.
  //
  // Built once (lazy state), not in `useImperativeHandle`'s factory: React
  // re-runs that whenever `ref` changes identity, which an inline callback
  // does on every render. Handing back the SAME object each time lets a host
  // that stores the handle in state settle instead of re-rendering forever.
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
  useImperativeHandle(ref, () => handle, [handle]);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const editor = mountMarkdownEditor(host, options);
    editorRef.current = editor;
    return () => {
      editor.destroy();
      editorRef.current = null;
    };
    // Mounted once. Later props reach the editor through `update` below; the
    // create-time ones are documented as such on `MarkdownEditorOptions`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Hand the editor the full current props during commit, before the browser
  // can deliver another input. A passive effect can lag behind CodeMirror: an
  // older echoed value then removes/reinserts a newer keystroke and maps its
  // caret backwards (#2940). `update` itself dispatches only what changed.
  useLayoutEffect(() => {
    editorRef.current?.update(options);
  });

  return <div ref={hostRef} className={['au-md-editor', className].filter(Boolean).join(' ')} />;
};

// Default export so the `React.lazy(() => import('./markdown-editor-impl'))`
// wrapper in `./markdown-editor` can consume it directly (#740).
export default MarkdownEditor;
