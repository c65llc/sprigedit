// The contextual floating toolbar over both editor modes (#468 / ADR 0016
// decision 2): a CodeMirror extension that surfaces the editor core's
// `selection_context` / `toggle_inline` / `toggle_block` as a selection-anchored
// button bar plus the matching keyboard shortcuts. Appears on a non-empty
// selection, anchored above the selection rect (CM's tooltip layer flips it
// below near the viewport top), and hides when the selection collapses or the
// editor blurs.
//
// The core hooks are INJECTED (the same decoupling as `visualMode`): the editor
// stays free of a wasm dependency, and the host adapter (`@sprigedit/editor`'s
// `createToolbarCore`) owns the character↔UTF-16 conversion, so every offset
// crossing THIS module's boundary is already a CodeMirror (UTF-16) position.
//
// Offset model across modes: Visual mode (approach B, ADR 0014 decision 5) keeps
// ONE CodeMirror document holding the raw markdown SOURCE — inactive blocks are
// merely replace-decorated with rendered widgets. A real selection therefore
// only ever exists over source text (clicks on a widget are translated to source
// positions by visual-mode's `clickAnchor` before any selection lands), so the
// main selection is in source coordinates in BOTH modes and feeds the core
// directly — no per-command visual→source translation is needed here.
//
// This file is the thin COMPOSITION layer (#755): the concerns live in sibling
// modules — type contracts (`floating-toolbar-types`), command dispatch
// (`floating-toolbar-dispatch`), selection-anchored geometry + key-hint
// formatting (`floating-toolbar-positioning`), and DOM construction
// (`floating-toolbar-dom`). The public export surface is unchanged: every name
// the 5 consuming apps import is re-exported below.

import { EditorView, keymap } from '@codemirror/view';
import type { Command, Tooltip, TooltipView } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import type { EditorState, Extension } from '@codemirror/state';
import { formatCommands } from './floating-toolbar-dispatch';
import { setToolbarFocus, toolbarField, tooltipFor } from './floating-toolbar-positioning';
import {
  BULLET_LIST_SVG,
  CODE_BLOCK_SVG,
  IMAGE_SVG,
  LINK_SVG,
  ORDERED_LIST_SVG,
  QUOTE_SVG,
  TASK_LIST_SVG,
  buildToolbarView,
} from './floating-toolbar-dom';
import { isMenuSpec } from './floating-toolbar-types';
import type {
  BlockToggle,
  FloatingToolbarOptions,
  MenuItemSpec,
  SelectionContext,
  ToolbarEntry,
} from './floating-toolbar-types';
import './floating-toolbar.css';

// Re-export the public surface unchanged (#755): consumers import these from
// `./floating-toolbar` (and, transitively, from the package barrel).
export type {
  ToolbarRange,
  InlineMark,
  BlockToggle,
  InsertTemplate,
  ListKind,
  SelectionContext,
  EditResult,
  FloatingToolbarOptions,
  FormatDocumentResult,
  FormatDocumentOptions,
  FormatCommandSet,
} from './floating-toolbar-types';
export { applyFormatDocument, formatCommands } from './floating-toolbar-dispatch';
export { formatKeyHint } from './floating-toolbar-positioning';

/**
 * A CodeMirror extension: the contextual floating toolbar (#468). Inject the
 * core hooks (CM-offset contract — see {@link FloatingToolbarOptions}); the
 * extension contributes the selection-anchored tooltip and the matching
 * keyboard shortcuts (Mod-b/i/…, the same core calls as the buttons).
 */
export const floatingToolbar = (opts: FloatingToolbarOptions): Extension => {
  // #733: `selectionContext` serializes the WHOLE document across the WASM
  // boundary (`state.doc.toString()` + a JS→WASM copy) every time it runs. CM
  // calls the toolbar's `refresh` on every `docChanged || selectionSet`, so a
  // burst of keystrokes inside a live selection used to pay that O(doc) cost per
  // key. Memoize the result on the only inputs that can change it — the document
  // identity (CM `Text` is immutable, so reference-equality IS a doc version)
  // plus the selection range — and skip the serialize + WASM call when none
  // changed. Correctness is unaffected: any edit produces a fresh `Text`
  // instance, so a real change always misses the cache and re-queries the core.
  let cachedDoc: EditorState['doc'] | null = null;
  let cachedFrom = -1;
  let cachedTo = -1;
  let cachedContext: SelectionContext | null = null;

  /** The toolbar state for the current main selection (memoized, see above). */
  const contextAt = (state: EditorState): SelectionContext => {
    const { from, to } = state.selection.main;
    if (cachedContext !== null && state.doc === cachedDoc && from === cachedFrom && to === cachedTo) {
      return cachedContext;
    }
    const context = opts.selectionContext(state.doc.toString(), { start: from, end: to });
    cachedDoc = state.doc;
    cachedFrom = from;
    cachedTo = to;
    cachedContext = context;
    return context;
  };

  const { inline, block, link, image } = formatCommands(opts);

  /** Structure commands are inert inside a code fence (the core returns the source unchanged). */
  const inFence = (ctx: SelectionContext): boolean => ctx.inCodeFence;

  // The bar reads in the SAME order as the menus, and breaks at the same seam
  // (design 015 · 1a). Format first — marks, then headings, then quote: every
  // one of them re-shapes characters that are already there. Then the group
  // rule, then Insert — lists, link/image, code block: characters that aren't.
  //
  // Three commands are deliberately menu-only. **Notation** (`^sup^`, `~sub~`,
  // `$math$`) is grammar-gated and the bar has no grammar to read. **Footnote**
  // writes a second block at the foot of the document, which is not a thing to
  // do to a selection you are looking at. **Horizontal rule and Table** ignore
  // the selection entirely — and this bar exists only because there is one.
  // Body text first, then the six levels — the order the menu reads in, and the
  // order `level` steps the specimen type down in.
  //
  // "Body text" has no toggle of its own: `toggleBlock` is a toggle, so asking
  // it for the level the line ALREADY is removes it. Off a body line there is
  // nothing to remove, and the row is a no-op rather than a surprise.
  const clearHeading: Command = (view) => {
    const level = contextAt(view.state).headingLevel;
    if (level < 1 || level > 6) return false;
    return block(`heading${level}` as BlockToggle)(view);
  };

  const headingMenuItems: readonly MenuItemSpec[] = [
    {
      id: 'bodyText',
      label: 'Body text',
      key: 'Mod-Alt-0',
      level: 0,
      isChecked: (c) => c.headingLevel === 0,
      command: clearHeading,
    },
    ...([1, 2, 3, 4, 5, 6] as const).map((level) => ({
      id: `heading${level}`,
      label: `Heading ${level}`,
      key: `Mod-Alt-${level}`,
      level,
      isChecked: (c: SelectionContext) => c.headingLevel === level,
      command: block(`heading${level}` as BlockToggle),
    })),
  ];

  const buttons: readonly ToolbarEntry[] = [
    {
      id: 'bold',
      label: 'Bold',
      glyph: 'B',
      glyphClass: 'au-md-toolbar__glyph--bold',
      key: 'Mod-b',
      isActive: (c) => c.bold,
      command: inline('bold'),
    },
    {
      id: 'italic',
      label: 'Italic',
      glyph: 'I',
      glyphClass: 'au-md-toolbar__glyph--italic',
      key: 'Mod-i',
      isActive: (c) => c.italic,
      command: inline('italic'),
    },
    {
      id: 'strike',
      label: 'Strikethrough',
      glyph: 'S',
      glyphClass: 'au-md-toolbar__glyph--strike',
      key: 'Mod-Shift-x',
      isActive: (c) => c.strike,
      command: inline('strike'),
    },
    {
      // The reader's pen (design 014 · 4), after strike and before the
      // separator: it is a mark on the SELECTION, like the three above it.
      // Superscript and subscript stay on the keyboard and in the Format menu —
      // a toolbar that grows a button for every enabled preference is a toolbar
      // that has stopped being about the selection.
      id: 'highlight',
      label: 'Highlight',
      glyph: 'H',
      glyphClass: 'au-md-toolbar__glyph--highlight',
      key: 'Mod-Shift-h',
      isActive: (c) => c.highlight,
      command: inline('highlight'),
    },
    {
      id: 'code',
      label: 'Inline code',
      glyph: '<>',
      glyphClass: 'au-md-toolbar__glyph--mono',
      key: 'Mod-e',
      isActive: (c) => c.inlineCode,
      command: inline('code'),
    },
    'separator',
    // ONE heading control, opening onto all six (design 016 · 3). `H1 H2 H3`
    // spent three cells on a six-valued question, got it wrong for half the
    // values, and still had to light one up to say where you were. The click a
    // writer loses on H1 they already have on the keyboard — ⌘⌥1 is bound here
    // and unchanged — and H4–H6 go from unreachable to one click.
    {
      kind: 'menu',
      id: 'heading',
      label: 'Heading level',
      // The label doubles as the state readout: the level when the start line
      // is a heading, a neutral `H` otherwise.
      glyph: (c) => (c.headingLevel > 0 ? `H${c.headingLevel}` : 'H'),
      isActive: (c) => c.headingLevel > 0,
      isDisabled: inFence,
      items: headingMenuItems,
    },
    'separator',
    {
      id: 'quote',
      label: 'Quote',
      glyph: '',
      svg: QUOTE_SVG,
      key: 'Mod-Shift-.',
      isActive: (c) => c.inBlockQuote,
      isDisabled: inFence,
      command: block('quote'),
    },

    // ── Format ‖ Insert ──────────────────────────────────────────────────
    'group',

    // Ordered before bullet, matching the Insert menu: a numbered list is the
    // one a writer reaches for deliberately, and the menu leads with it.
    {
      id: 'orderedList',
      label: 'Ordered list',
      glyph: '',
      svg: ORDERED_LIST_SVG,
      key: 'Mod-Shift-7',
      isActive: (c) => c.listKind === 'ordered',
      isDisabled: inFence,
      command: block('orderedList'),
    },
    {
      id: 'bulletList',
      label: 'Bullet list',
      glyph: '',
      svg: BULLET_LIST_SVG,
      key: 'Mod-Shift-8',
      isActive: (c) => c.listKind === 'bullet',
      isDisabled: inFence,
      command: block('bulletList'),
    },
    {
      id: 'taskList',
      label: 'Checklist',
      glyph: '',
      svg: TASK_LIST_SVG,
      key: 'Mod-Shift-9',
      isActive: (c) => c.listKind === 'task',
      isDisabled: inFence,
      command: block('taskList'),
    },
    'separator',
    {
      id: 'link',
      label: 'Link',
      glyph: '',
      svg: LINK_SVG,
      key: 'Mod-k',
      isActive: (c) => c.inLink,
      command: link,
    },
    {
      id: 'image',
      label: 'Image',
      glyph: '',
      svg: IMAGE_SVG,
      key: 'Mod-Shift-k',
      isActive: () => false, // no in-image context flag exists in the core yet
      command: image,
    },
    'separator',
    {
      id: 'codeFence',
      label: 'Code block',
      glyph: '',
      svg: CODE_BLOCK_SVG,
      key: 'Mod-Alt-c',
      isActive: (c) => c.inCodeFence,
      command: block('codeFence'),
    },
  ];

  // CM matches re-shown tooltips to live ones by `create` identity, so keep one
  // function instance: the toolbar DOM is reused (and `update`d) across
  // selection changes instead of being rebuilt per transaction.
  const create = (view: EditorView): TooltipView => buildToolbarView(view, buttons, contextAt);

  const buildTooltip = (state: EditorState): Tooltip | null => tooltipFor(state, create);

  const field = toolbarField(buildTooltip);

  const focusHiding = EditorView.focusChangeEffect.of((_state, focusing) => setToolbarFocus.of(focusing));

  // Keyboard parity: the SAME commands (and core calls) as the buttons.
  // Prec.high so they beat any later default bindings on the same keys.
  //
  // A menu cell's rows are bound too, and that is the point of the trade: the
  // bar is where you go when you don't know the shortcut, and the menu is the
  // place that teaches it — so ⌘⌥1 has to still be ⌘⌥1, and ⌘⌥4–6 now exist.
  const shortcuts = Prec.high(
    keymap.of(
      buttons.flatMap((entry) => {
        if (typeof entry === 'string') return [];
        if (isMenuSpec(entry)) return entry.items.map((item) => ({ key: item.key, run: item.command }));
        return [{ key: entry.key, run: entry.command }];
      }),
    ),
  );

  return [field, focusHiding, shortcuts];
};
