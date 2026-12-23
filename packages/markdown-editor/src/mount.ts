// The framework-free Markdown editor.
//
// `mountMarkdownEditor(host, options)` builds the CodeMirror 6 editor inside a
// host element the caller owns and returns a controller: the imperative handle
// plus `update(options)` and `destroy()`. Everything the React component used to
// do in hooks lives here, so React, Preact and Vue are thin wrappers that call
// `mount` once, `update` with the full current options on every render, and
// `destroy` on unmount.
//
// This module imports NOTHING from React, not even types: it is the core the
// framework components stand on.
import { EditorView } from '@codemirror/view';
import { Transaction } from '@codemirror/state';
import { openSearchPanel, closeSearchPanel, searchPanelOpen, findNext, findPrevious } from '@codemirror/search';
import { undo, redo } from '@codemirror/commands';

import {
  markdownEditorExtensions,
  externalSync,
  reconfigureAriaLabel,
  reconfigurePlaceholder,
  reconfigureFirstLineTitle,
  reconfigureEditorMode,
  type EditorMode,
  type EditorSigil,
  type MentionSource,
} from './editor-extensions';
import type { SourceHighlighting } from './source-ink';
import { minimalSplice } from './text-splice';
import type { PaneSyncOptions } from './split-sync';
import type { LinkFollow } from './link-click';
import { insertImageFiles, type ImageInsertOptions } from './image-insert';
import { openBlockInsertMenu, type BlockInsertOptions } from './block-insert';
import { settleVisualMode } from './visual-shared';
import type { VisualModeOptions } from './visual-mode';
import type { RichModeOptions } from './rich-mode';
import {
  formatCommands,
  applyFormatDocument,
  type FloatingToolbarOptions,
  type FormatDocumentOptions,
  type InlineMark,
  type BlockToggle,
} from './floating-toolbar';
import './gutter-band.css';
import './markdown-editor.css';

export type { EditorMode, EditorSigil, MentionSource, MentionOption } from './editor-extensions';
export type { VisualModeOptions, VisualBlock } from './visual-mode';
export type {
  RichModeOptions,
  RichRun,
  RichRunKind,
  RichRunClass,
  RichAffordance,
  RichBlockProjection,
} from './rich-mode';
export type { FloatingToolbarOptions, FormatDocumentOptions, FormatDocumentResult } from './floating-toolbar';
export type { ImageInsertOptions, AssetPutFn, ImageEmbedStrategy } from './image-insert';
export type { BlockInsertOptions, BlockInsertItem, BlockInsertIcon } from './block-insert';
export type { PaneSyncOptions, SplitPane } from './split-sync';

/**
 * Open the Find band and put the caret in its query field, optionally with the
 * Replace row already down (⌥⌘F / Edit ▸ Find and Replace…).
 *
 * `openSearchPanel` is a no-op when the panel is already open (it does NOT
 * toggle), so the guard only exists to re-focus/select the existing field —
 * otherwise a second menu click would leave focus stranded in the document.
 * The field lookup covers BOTH panels: `.au-find` is the suite's own band
 * (013 · 4), `.cm-search` CodeMirror's stock one, which a host that does not
 * pass `createPanel` still gets.
 */
const openFindField = (view: EditorView | null, withReplace: boolean): void => {
  if (view === null) return;
  if (!searchPanelOpen(view.state)) openSearchPanel(view);
  const panel = view.dom.querySelector<HTMLElement>('.au-find, .cm-search');
  if (withReplace) {
    const toggle = panel?.querySelector<HTMLButtonElement>('.au-find__replace-toggle');
    if (toggle?.getAttribute('aria-expanded') !== 'true') toggle?.click();
  }
  const field = panel?.querySelector<HTMLInputElement>('input[name="search"]');
  field?.focus();
  field?.select();
};

/**
 * A formatting command the host can dispatch programmatically (the Insert
 * menu, #628). Inline/block/link/image route through the same core commands as
 * the floating toolbar; `table` and `horizontalRule` are template insertions.
 */
export type FormatCommandId = InlineMark | BlockToggle | 'link' | 'image' | 'horizontalRule' | 'table' | 'footnote';

/** The insertion templates, as a runtime set — `format()` routes on membership
 *  rather than a chain of `===`, so a new core template needs one entry here. */
const TEMPLATE_COMMANDS = new Set<string>(['table', 'horizontalRule', 'link', 'image', 'footnote']);

/** The inline marks, likewise: everything not a template and not a mark is a block toggle. */
const INLINE_COMMANDS = new Set<string>([
  'bold',
  'italic',
  'strike',
  'code',
  'highlight',
  'superscript',
  'subscript',
  'inlineMath',
]);

/** Imperative handle exposed via `ref` — lets a parent focus the editor. */
export interface MarkdownEditorHandle {
  focus: () => void;
  /**
   * Inserts a GFM table skeleton at the cursor (on its own block), selects the
   * first header label, and focuses the editor. Drives an app's "insert table"
   * toolbar affordance. A no-op if the editor is not yet mounted.
   */
  insertTable: () => void;
  /**
   * Re-segment the document for Visual mode (ADR 0014's "settle"). Drive this
   * from the host's autosave/idle debounce; a no-op in source mode or before
   * mount. Plain typing maps decorations locally and does NOT re-segment.
   */
  settle: () => void;
  /**
   * Insert a block-source snippet (a `pp-block` fence, B3 #1627) at the
   * cursor on its own block — the menu-bar Insert ▸ mirror of the slash
   * menu. Pure text splice; no core toggle involved. No-op before mount.
   */
  insertBlock: (source: string) => void;
  /**
   * Dispatch a formatting command (the Insert-menu path, #628) through the
   * same core calls as the floating toolbar. Inline/block/link/image commands
   * need the `toolbar` prop (no-ops without it); `table`/`horizontalRule`
   * are pure template insertions and always work. No-op before mount.
   */
  format: (command: FormatCommandId) => void;
  /**
   * Format the whole document into the canonical markdown style (#629):
   * dispatches the minimal change, remaps the caret through the formatter's
   * offset map (no visible jump), and settles. Needs the `format` prop
   * (no-op without it, and before mount); an already canonical document
   * dispatches nothing at all (ADR 0014 exact-preservation).
   */
  formatDocument: () => void;
  /**
   * Move the caret to a UTF-16 document offset and scroll it into view — the
   * outline rail's jump (#2088). Clamped to the document; no-op before mount.
   */
  scrollToOffset: (offset: number) => void;
  /**
   * Replace `[start, end)` with `text` as ONE dispatched change — the write the
   * Document inspector makes (design 014 · 1). One transaction so ⌘Z takes the
   * whole edit back: removing frontmatter is one undo, not eleven.
   *
   * Deliberately does NOT move the caret or focus: the reader is in the rail,
   * and yanking focus into the document on every keystroke in a metadata field
   * would make the tool unusable. Clamped to the document; no-op before mount.
   */
  spliceRange: (start: number, end: number, text: string) => void;
  /**
   * Open the find-in-document panel and focus its query field — the menu-bar
   * mirror of ⌘F. Idempotent: re-invoking while the panel is open re-focuses
   * the field (and selects it) rather than toggling the panel shut, so a user
   * who hits the menu item twice never ends up with it closed. No-op before
   * mount.
   */
  find: () => void;
  /** ⌥⌘F / Edit ▸ Find and Replace…: opens the band with the Replace row down. */
  findWithReplace: () => void;
  /** ⌘G / ⇧⌘G: step matches without needing focus in the field. */
  findNext: () => void;
  findPrevious: () => void;
  /** Edit ▸ Undo / Redo — the same history the ⌘Z keymap drives. */
  undo: () => void;
  redo: () => void;
  /**
   * The selected text, or `''` when the selection is collapsed. Lets a host
   * decide what "Copy" means (the selection, or the whole document when there
   * is none) without reaching into CodeMirror itself.
   */
  selectedText: () => string;
  /** Replace the selection with `text` and focus the editor — Edit ▸ Paste. */
  replaceSelection: (text: string) => void;
  /** Delete the selection — the second half of Cut, after the host has put the
   *  text on the clipboard in whatever dialect it chose. */
  deleteSelection: () => void;
  /** Close the find panel if open; no-op otherwise. Returns focus to the editor. */
  closeFind: () => void;
  /**
   * Open the slash insert menu WITHOUT a typed `/` (design 027 · slice 4 · 4,
   * inventory row 10). The typed `/` is a keyboard habit and a phone has no
   * keyboard to have it with, so the menu needs a pointer/touch entry in the
   * same component — this is it. Dispatches `openBlockInsertMenu`, which writes
   * the anchoring `/` and opens the panel in one undo-grouped transaction.
   *
   * Inert unless the host wired the `blockInsert` prop (the catalog is the
   * host's — Edit deliberately wires none, #1629). No-op before mount.
   */
  insertBlockMenu: () => void;
  /**
   * Pick image files and insert them at the caret (inventory row 11). Opens the
   * platform file picker off the editor's own hidden `<input type="file">` and
   * dispatches `insertImageFiles`, so the chosen files ride the SAME asset
   * pipeline — strategy, consequence chip, alt text — as a drop or a paste.
   *
   * This is the touch path (a phone cannot drag a file onto a document) AND the
   * honest pointer path: `format('image')` splices a markdown skeleton and
   * never touches an asset, which is a different command wearing the same word.
   *
   * Inert unless the host wired the `imageInsert` prop — no picker is opened,
   * because a picker whose result goes nowhere is worse than no picker. No-op
   * before mount.
   */
  insertImage: (source?: 'library' | 'camera' | 'crop') => void;
}

/**
 * Everything the editor is configured with. The framework components take these
 * as props (plus their own `ref` and `className`); `mountMarkdownEditor` takes
 * them at mount and again, in full, on every `update`.
 */
export interface MarkdownEditorOptions {
  /** Controlled markdown source. */
  readonly value: string;
  /** Called with the new source on every edit. */
  readonly onChange: (value: string) => void;
  /**
   * Mention sigils to decorate inline (`#tag`, `@person`, …). The app's
   * `SigilSpec[]` is assignable. Treated as create-time config — pass a stable
   * value (module-scope), as runtime changes are not reconfigured.
   */
  readonly sigils?: readonly EditorSigil[];
  /** Autocomplete vocabularies per sigil. Stable reference expected (see above). */
  readonly mentionSources?: readonly MentionSource[];
  /** Called on ⌘/Ctrl+Enter (the save shortcut). */
  readonly onSubmit?: () => void;
  /**
   * Called when the Find band's query changes (013 · 4e) — the host uses it to
   * grey out "Find Next"/"Find Previous" while there is nothing to step
   * through. Ref-backed like `onChange`, so the identity may change freely.
   */
  readonly onFindQuery?: (query: string) => void;
  /**
   * Called when the selected text changes (Edit ▸ Cut / Copy grey out with an
   * empty selection). Ref-backed like `onChange`.
   */
  readonly onSelectionChange?: (selected: string) => void;
  /**
   * Where the reader is, 0…1 down the scroll extent (#2393) — the outline's
   * "you are N% through" and the row it marks as current. Ref-backed like
   * `onChange`; fires only when the whole percent changes.
   */
  readonly onReadingPosition?: (fraction: number) => void;
  /**
   * Single-line entry contract (#643, the tasks CaptureBar): plain Enter also
   * fires `onSubmit` instead of inserting a newline. Create-time config.
   */
  readonly submitOnEnter?: boolean;
  readonly placeholder?: string;
  readonly 'aria-label'?: string;
  /** Focus the editor on mount. */
  readonly autoFocus?: boolean;
  /**
   * Editing mode. `'source'` (default) is plain markdown; `'visual'` is the
   * block-hybrid (ADR 0014) — inactive blocks render, the cursor's block stays
   * source; `'rich'` is live-preview WYSIWYG (#626) — every block renders, with
   * syntax concealed and revealed on caret. `visual` deps are required for
   * `'visual'`, `rich` deps for `'rich'`. Toggles at runtime.
   */
  readonly mode?: EditorMode;
  /**
   * How much colour Source carries (design 036 · R18): `'full'` tints every
   * role off the `--label-*` family, `'quiet'` keeps markers receding while
   * prose stays plain. Default full; toggles at runtime. Source mode only.
   */
  readonly sourceHighlighting?: SourceHighlighting;
  /**
   * Show line numbers in Source (ledger `Line-number gutter`, #2929). Default
   * ON; toggles at runtime. Off removes the band and lowers the reading
   * column's inset floor in every mode, so ⌘E still does not move the text.
   */
  readonly lineNumbers?: boolean;
  /**
   * "Title new documents" (spec 2026-09-11-first-line-title-and-scratch-naming):
   * the first character typed into a BLANK document opens a `# ` heading.
   * Changes apply to the open editor without remounting or losing undo history.
   * Absent means off.
   */
  readonly firstLineTitle?: boolean;
  /**
   * Visual-mode dependencies: a block `segment` (from `@sprigedit/editor-wasm`, in
   * CM positions) and a sanitized `renderBlock`. Pass a **stable** reference —
   * a new object re-segments the document. Ignored in source mode.
   */
  readonly visual?: VisualModeOptions;
  /**
   * Rich-mode dependencies (#626): Visual mode's plus the core span classifier
   * (`@sprigedit/editor`'s `createRichMode()`). Pass a **stable** reference.
   * Ignored outside `'rich'` mode.
   */
  readonly rich?: RichModeOptions;
  /**
   * Contextual floating-toolbar core hooks (#468): pass `@sprigedit/editor`'s
   * `createToolbarCore()` to enable the selection toolbar + its keyboard
   * shortcuts in both modes. Treated as create-time config — pass a stable
   * value (module-scope). Omit to disable.
   */
  readonly toolbar?: FloatingToolbarOptions;
  /**
   * Whole-document formatter core hook (#629): pass `@sprigedit/editor`'s
   * `formatDocument` to enable the handle's `formatDocument()` (the Format
   * menu / ⇧⌥⌘F path). Injected as its own create-time option — the same
   * decoupling as `visual`/`rich`/`toolbar`, kept separate from the toolbar
   * hooks because formatting is document-wide, not selection-anchored. Pass a
   * stable value (module-scope). Omit to disable.
   */
  readonly format?: FormatDocumentOptions;
  /**
   * Image paste/drop insertion (B1, #1620/#1622). Pass a **stable** reference
   * (module-scope object whose `getStrategy` reads live state) — create-time
   * config like `toolbar`. Omit to keep image paste/drop a no-op.
   */
  readonly imageInsert?: ImageInsertOptions;
  /**
   * The slash insert menu (B3 #1627): the host's insertable-block catalog
   * (the wiki's pp-block set). Create-time config, stable reference; omit
   * (Edit does, #1629) for no slash behavior.
   */
  readonly blockInsert?: BlockInsertOptions;
  /**
   * Follow-link navigation (#1982): Cmd/Ctrl+click inside a `[[wikilink]]`
   * fires this with the inner payload (e.g. `id|Title`, brackets stripped) so
   * the host can route in-app; a modified click on a markdown link or a
   * rendered http(s) anchor opens the url in a new tab
   * (`noopener,noreferrer`). Presence
   * is create-time config (like `toolbar`), but the latest callback is always
   * the one invoked. `follow.newTab` marks a ⇧⌘-click. Omit for no click
   * navigation.
   */
  readonly onFollowLink?: (target: string, follow?: LinkFollow) => void;
  /**
   * The frontmatter label was activated (design 027 · slice 4, inventory row 4:
   * "a label that names hidden content is a control"). Rich mode draws
   * `Metadata · N keys` in the reading column and fires an `au-open-frontmatter`
   * DOM event on click/Enter (`rich-mode.ts`); until a host listened, the event
   * bubbled out of `view.dom` into nothing and the label was a door with no
   * handle. Wire this to open the Metadata pane — rail tab, sheet, whatever the
   * host's viewport can carry. Ref-backed like `onChange`, so the identity may
   * change freely; presence is NOT create-time config.
   */
  readonly onOpenFrontmatter?: () => void;
  /**
   * Split-view pane sync (#2178): pass `{ controller, pane }` (one shared
   * `SplitPaneSync` per split mount) to couple this editor to its peer pane
   * (caret-follow scroll + the counterpart band). Create-time config.
   */
  readonly sync?: PaneSyncOptions;
}

/** The handle plus the two lifecycle calls a framework wrapper drives. */
export interface MarkdownEditorController extends MarkdownEditorHandle {
  /**
   * Apply the FULL current options (not a patch). `value` is reconciled when it
   * differs from the last one passed; the live-reconfigurable options are
   * reconfigured only when they change; callbacks are swapped so the latest is
   * always the one called. Create-time options are ignored. Call it during
   * commit (a React layout effect), never later: a passive effect lets an older
   * echoed value overwrite a newer keystroke (#2940). No-op after `destroy`.
   */
  update(next: MarkdownEditorOptions): void;
  /** Tear down the editor, its hidden picker and its listeners. Idempotent. */
  destroy(): void;
}

/** The mode-compartment inputs, defaults applied — what a change is judged on. */
interface ModeConfig {
  readonly mode: EditorMode;
  readonly visual: VisualModeOptions | undefined;
  readonly rich: RichModeOptions | undefined;
  readonly sourceHighlighting: SourceHighlighting;
  readonly lineNumbers: boolean;
}

const modeConfig = (o: MarkdownEditorOptions): ModeConfig => ({
  mode: o.mode ?? 'source',
  visual: o.visual,
  rich: o.rich,
  sourceHighlighting: o.sourceHighlighting ?? 'full',
  lineNumbers: o.lineNumbers ?? true,
});

/**
 * Mount the Markdown editor inside `host`. The editor appends its own children
 * (a hidden image picker, then CodeMirror's DOM) and `destroy()` removes them;
 * the host element itself, its classes and its lifetime stay the caller's.
 * A caller that is not the React component must put the `au-md-editor` class on
 * `host` itself, because the editor's stylesheet is scoped to it.
 */
export function mountMarkdownEditor(host: HTMLElement, options: MarkdownEditorOptions): MarkdownEditorController {
  // The options last applied. Callbacks are read from here at call time, so the
  // editor (created once) never calls a stale closure; the reconfigurable
  // fields are compared against it so an unchanged one dispatches nothing.
  let current = options;
  let view: EditorView | null = null;

  // Create-time config, captured once (as the component's refs were).
  const toolbar = options.toolbar;
  const formatOpts = options.format;
  const imageInsert = options.imageInsert;
  const blockInsert = options.blockInsert;

  // The toolbar command set, memoized — every imperative format / table / HR
  // command rides the SAME injected core hooks (`insertTemplate` included,
  // #1018), so there is no second editing path. `null` without toolbar opts
  // (e.g. a read-only mount).
  let commands: ReturnType<typeof formatCommands> | null = null;
  const commandsFor = (): ReturnType<typeof formatCommands> | null => {
    commands ??= toolbar !== undefined ? formatCommands(toolbar) : null;
    return commands;
  };

  // The picker behind `insertImage()` — one hidden input per editor, mounted
  // for the life of the view so a `.click()` never races a node into the DOM.
  // `hidden` (not a class) so the UA stylesheet keeps it out of layout and out
  // of the tab order without this module owning a rule; CodeMirror appends its
  // own DOM after it, and no `.au-md-editor` rule selects a direct child.
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/*';
  fileInput.multiple = true;
  fileInput.hidden = true;
  fileInput.tabIndex = -1;
  // The picker's payload, on its way to the one image path (`insertImageFiles`
  // → strategy → consequence chip → asset put). `pos` is deliberately omitted:
  // no position was pointed at, so the insertion belongs at the caret, which is
  // what the effect does with an absent one.
  const onPickImages = (): void => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = '';
    if (view === null || files.length === 0) return;
    view.dispatch({
      effects: insertImageFiles.of({ files, cropSquare: fileInput.dataset['cropSquare'] === 'true' }),
    });
    view.focus();
  };
  fileInput.addEventListener('change', onPickImages);
  host.append(fileInput);

  const {
    sigils = [],
    mentionSources = [],
    submitOnEnter = false,
    placeholder,
    'aria-label': ariaLabel,
    autoFocus = false,
    firstLineTitle,
    visual,
    rich,
    onFollowLink,
    onFindQuery,
    onSelectionChange,
    onReadingPosition,
    sync,
  } = options;
  const initialMode = modeConfig(options);
  view = new EditorView({
    doc: options.value,
    parent: host,
    extensions: markdownEditorExtensions({
      sigils,
      mentionSources,
      mode: initialMode.mode,
      sourceHighlighting: initialMode.sourceHighlighting,
      lineNumbers: initialMode.lineNumbers,
      submitOnEnter,
      ...(firstLineTitle !== undefined ? { firstLineTitle } : {}),
      ...(visual !== undefined ? { visual } : {}),
      ...(rich !== undefined ? { rich } : {}),
      ...(toolbar !== undefined ? { toolbar } : {}),
      ...(imageInsert !== undefined ? { imageInsert } : {}),
      ...(blockInsert !== undefined ? { blockInsert } : {}),
      // Presence is create-time; reading `current` keeps the invoked callback current.
      ...(onFollowLink !== undefined
        ? { onFollowLink: (target: string, follow?: LinkFollow) => current.onFollowLink?.(target, follow) }
        : {}),
      ...(sync !== undefined ? { sync } : {}),
      ...(placeholder !== undefined ? { placeholder } : {}),
      ...(ariaLabel !== undefined ? { ariaLabel } : {}),
      onChange: (v) => current.onChange(v),
      onSubmit: () => current.onSubmit?.(),
      // Presence is create-time (it adds an update listener); reading `current`
      // keeps the invoked callback current.
      ...(onFindQuery !== undefined ? { onFindQuery: (query: string) => current.onFindQuery?.(query) } : {}),
      ...(onSelectionChange !== undefined
        ? { onSelectionChange: (selected: string) => current.onSelectionChange?.(selected) }
        : {}),
      ...(onReadingPosition !== undefined
        ? { onReadingPosition: (fraction: number) => current.onReadingPosition?.(fraction) }
        : {}),
    }),
  });
  // Row 4's door. The label lives inside the content DOM and the event bubbles,
  // so ONE listener on `view.dom` catches every frontmatter label this editor
  // will ever draw — including the ones a later re-projection creates. Reads
  // `current`, so a host may pass a fresh closure (or add one later).
  const editorDom = view.dom;
  const openFrontmatter = (): void => current.onOpenFrontmatter?.();
  editorDom.addEventListener('au-open-frontmatter', openFrontmatter);
  if (autoFocus) view.focus();

  const update = (next: MarkdownEditorOptions): void => {
    const prev = current;
    current = next;
    if (view === null) return;

    // Reconcile an external `value` change (e.g. the composer reseeding an edit
    // body, or a split-view peer pane's keystroke relayed through the host)
    // without clobbering the cursor on the common case where the doc already
    // matches what the user typed. Judged against the last value PASSED, not
    // the document: a host that has not yet caught up with a keystroke passes
    // its old value again, and that must not undo the keystroke. The dispatch
    // is the MINIMAL splice (#2178) — never a whole-document replace — so this
    // view's selection and scroll position map through CodeMirror's change
    // mapping; for a relayed keystroke it degenerates to the 1-char change.
    if (next.value !== prev.value) {
      const splice = minimalSplice(view.state.doc.toString(), next.value);
      if (splice !== null) {
        // Tagged as an external sync so the update listener doesn't echo this
        // host-driven change back through onChange (it isn't a user edit), and
        // kept OUT of this view's undo history — undoing a peer's (or the
        // host's) change here would silently diverge from the host string.
        view.dispatch({
          changes: splice,
          annotations: [externalSync.of(true), Transaction.addToHistory.of(false)],
        });
      }
    }

    if ((next.firstLineTitle === true) !== (prev.firstLineTitle === true)) {
      view.dispatch({ effects: reconfigureFirstLineTitle(next.firstLineTitle === true) });
    }

    // aria-label and placeholder are seeded at creation but can change over the
    // editor's life (e.g. the composer's new/edit label swap). Reconfigure the
    // live view in place so assistive tech and the empty-state hint stay current.
    const nextSubmitOnEnter = next.submitOnEnter ?? false;
    if (
      next['aria-label'] !== prev['aria-label'] ||
      next.placeholder !== prev.placeholder ||
      nextSubmitOnEnter !== (prev.submitOnEnter ?? false)
    ) {
      view.dispatch({
        effects: [
          reconfigureAriaLabel(next['aria-label'], nextSubmitOnEnter),
          reconfigurePlaceholder(next.placeholder),
        ],
      });
    }

    // Switch the rendering mode (and rewire its deps) on the live view without a
    // rebuild. Source mode reconfigures to no extension; passing a new `visual`/
    // `rich` object re-segments, so hosts should keep those references stable.
    // Reconfiguration never touches the document or selection, so source and
    // caret survive every mode switch byte-for-byte (#626 acceptance).
    const was = modeConfig(prev);
    const now = modeConfig(next);
    if (
      now.mode !== was.mode ||
      now.visual !== was.visual ||
      now.rich !== was.rich ||
      now.sourceHighlighting !== was.sourceHighlighting ||
      now.lineNumbers !== was.lineNumbers
    ) {
      view.dispatch({
        effects: reconfigureEditorMode(now.mode, now.visual, now.rich, now.sourceHighlighting, now.lineNumbers),
      });
    }
  };

  const destroy = (): void => {
    if (view === null) return;
    editorDom.removeEventListener('au-open-frontmatter', openFrontmatter);
    view.destroy();
    view = null;
    fileInput.removeEventListener('change', onPickImages);
    fileInput.remove();
  };

  return {
    update,
    destroy,
    focus: () => view?.focus(),
    insertTable: () => {
      const cmds = commandsFor();
      if (view !== null && cmds !== null) cmds.table(view);
    },
    settle: () => view?.dispatch({ effects: settleVisualMode.of() }),
    insertBlock: (source) => {
      if (view === null) return;
      // Insert the snippet as its own block at the caret's line: an empty
      // line is replaced in place; a non-empty one gets a blank separator.
      // The menu-bar Insert ▸ mirror of the slash menu (B3 #1627).
      const line = view.state.doc.lineAt(view.state.selection.main.head);
      const empty = line.text.trim() === '';
      const insert = empty ? source : '\n\n' + source;
      const from = empty ? line.from : line.to;
      const to = line.to;
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        scrollIntoView: true,
        userEvent: 'input.insertBlock',
      });
      view.focus();
    },
    format: (command) => {
      if (view === null) return;
      const cmds = commandsFor();
      if (cmds === null) return;
      if (TEMPLATE_COMMANDS.has(command))
        cmds[command as 'table' | 'horizontalRule' | 'link' | 'image' | 'footnote'](view);
      else if (INLINE_COMMANDS.has(command)) cmds.inline(command as InlineMark)(view);
      else cmds.block(command as BlockToggle)(view);
      view.focus();
    },
    formatDocument: () => {
      if (view === null || formatOpts === undefined) return;
      applyFormatDocument(view, formatOpts);
    },
    spliceRange: (start, end, text) => {
      if (view === null) return;
      const max = view.state.doc.length;
      const from = Math.max(0, Math.min(start, max));
      const to = Math.max(from, Math.min(end, max));
      view.dispatch({ changes: { from, to, insert: text } });
    },
    scrollToOffset: (offset) => {
      if (view === null) return;
      const anchor = Math.max(0, Math.min(offset, view.state.doc.length));
      view.dispatch({ selection: { anchor }, scrollIntoView: true });
      view.focus();
    },
    find: () => openFindField(view, false),
    findWithReplace: () => openFindField(view, true),
    findNext: () => {
      if (view !== null) findNext(view);
    },
    findPrevious: () => {
      if (view !== null) findPrevious(view);
    },
    undo: () => {
      if (view === null) return;
      undo(view);
      view.focus();
    },
    redo: () => {
      if (view === null) return;
      redo(view);
      view.focus();
    },
    selectedText: () => {
      if (view === null) return '';
      const { from, to } = view.state.selection.main;
      return view.state.sliceDoc(from, to);
    },
    replaceSelection: (text) => {
      if (view === null) return;
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        scrollIntoView: true,
      });
      view.focus();
    },
    deleteSelection: () => {
      if (view === null) return;
      const { from, to } = view.state.selection.main;
      if (from === to) return;
      view.dispatch({ changes: { from, to, insert: '' }, selection: { anchor: from } });
      view.focus();
    },
    closeFind: () => {
      if (view === null || !searchPanelOpen(view.state)) return;
      closeSearchPanel(view);
      view.focus();
    },
    insertBlockMenu: () => {
      if (view === null || blockInsert === undefined) return;
      view.dispatch({ effects: openBlockInsertMenu.of() });
      view.focus();
    },
    insertImage: (source = 'library') => {
      if (view === null || imageInsert === undefined) return;
      // Clear first: picking the SAME file twice in a row fires no `change`
      // otherwise, and "nothing happened" is indistinguishable from a broken
      // button.
      fileInput.value = '';
      fileInput.dataset['cropSquare'] = String(source === 'crop');
      if (source === 'camera') fileInput.setAttribute('capture', 'environment');
      else fileInput.removeAttribute('capture');
      fileInput.multiple = source !== 'camera';
      fileInput.click();
    },
  };
}
