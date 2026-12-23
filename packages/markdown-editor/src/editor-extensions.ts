// CodeMirror 6 building blocks for <MarkdownEditor>, factored out of the React
// wrapper so the mention scanning + autocomplete logic is unit-testable without
// a live editor. The editor keeps the markdown body a literal string (no
// document model), matching the platform's "body is source of truth" model.

import { EditorView, Decoration, ViewPlugin, placeholder as cmPlaceholder } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder, Prec, Annotation, Compartment } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { search, searchKeymap } from '@codemirror/search';
import { createFindPanel, findQueryReporter } from './find-bar';
import { markdown } from '@codemirror/lang-markdown';
import { insertNewlineContinueMarkupCommand, deleteMarkupBackward } from '@codemirror/lang-markdown';
import { syntaxHighlighting, HighlightStyle, ensureSyntaxTree } from '@codemirror/language';
import { fenceInfoDecorations } from './fence-info';
import { autocompletion } from '@codemirror/autocomplete';
import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { tags as t } from '@lezer/highlight';
import { visualMode, type VisualModeOptions } from './visual-mode';
import { BLOCK_MODE_AVAILABLE } from './block-mode';
import { attachSplitSync, type PaneSyncOptions } from './split-sync';
import { richMode, type RichModeOptions } from './rich-mode';
import { floatingToolbar, type FloatingToolbarOptions } from './floating-toolbar';
import { imageInsert, type ImageInsertOptions } from './image-insert';
import { blockInsert, type BlockInsertOptions } from './block-insert';
import { linkClickHandler, type LinkFollow } from './link-click';
import { codeHighlighter, fenceLanguages } from './code-highlight';
import { gutterBand, gutterBandEnabled } from './gutter-band';
import { sourceInkClasses, sourceInkTags, sourceInkTheme, type SourceHighlighting } from './source-ink';
import { firstLineTitle, taskMarkerSpace, toCharRange, toCmRange } from '@sprigedit/editor';

/**
 * The minimal mention sigil the editor needs to decorate inline mentions. The
 * renderer's sigil spec is structurally
 * assignable to this, so an app passes the same sigils it feeds the renderer.
 */
export interface EditorSigil {
  /** Trigger character, e.g. `'#'` or `'@'`. */
  readonly sigil: string;
  /**
   * Global, case-insensitive regex whose capture group 1 is the mention text
   * (without the sigil), using a boundary prefix like `(?:^|[^\w\`])` — the
   * same regex the renderer + `extractMentions` use, so decoration agrees.
   */
  readonly pattern: RegExp;
}

/**
 * One autocomplete candidate. A plain `string` both shows and inserts that text
 * (simple sigils like `#tag`). The object form separates the two for *hybrid*
 * sigils — e.g. a wiki `[[ ]]` link shows the page `label` (the Title) but
 * inserts `apply` (the `id|Title]]` payload). `apply` replaces the text after
 * the sigil; `label` is what the popup displays.
 */
export type MentionOption = string | { readonly label: string; readonly apply: string };

/** An autocomplete vocabulary for one sigil. `options` is queried as the user types. */
export interface MentionSource {
  readonly sigil: string;
  /** Candidate completions for the current query (a prefix, lowercased). */
  readonly options: (query: string) => readonly MentionOption[];
  /**
   * What a name may hold besides letters, digits, `_` and `-`: `.#/~` for a
   * vocabulary such as `@trip.timeline#days`. `options` is asked again after
   * each of them, with the whole name so far, and a choice replaces all of it.
   */
  readonly nameCharacters?: string;
}

interface MentionRange {
  readonly start: number;
  readonly end: number;
  readonly sigil: string;
}

/**
 * Finds every sigil mention in `text`, returned sorted by start with overlaps
 * removed — the token span only (`#tag`), not any boundary char the pattern
 * consumed. Pure; the decoration plugin maps these onto absolute doc offsets.
 */
export const mentionRanges = (text: string, sigils: readonly EditorSigil[]): MentionRange[] => {
  const hits: MentionRange[] = [];
  for (const { sigil, pattern } of sigils) {
    pattern.lastIndex = 0;
    for (const m of text.matchAll(pattern)) {
      const name = m[1];
      if (name === undefined) continue;
      const token = sigil + name;
      const start = text.indexOf(token, m.index);
      if (start === -1) continue;
      hits.push({ start, end: start + token.length, sigil });
    }
  }
  hits.sort((a, b) => a.start - b.start);
  const out: MentionRange[] = [];
  let cursor = 0;
  for (const hit of hits) {
    if (hit.start < cursor) continue;
    out.push(hit);
    cursor = hit.end;
  }
  return out;
};

const mentionMark = (sigil: string): Decoration =>
  // A single `cm-au-mention` class + `data-sigil` attribute drives the
  // per-sigil colour from CSS, so the bracketed read-view `au-tag` look
  // (chip.css ::before/::after) doesn't leak into the source editor.
  Decoration.mark({ class: 'cm-au-mention', attributes: { 'data-sigil': sigil } });

const buildDecorations = (view: EditorView, sigils: readonly EditorSigil[]): DecorationSet => {
  const builder = new RangeSetBuilder<Decoration>();
  const { doc } = view.state;
  // Scan only the visible viewport (#734) instead of the whole document on
  // every keystroke — long wiki/edit bodies no longer pay an O(doc × sigils)
  // regex sweep per edit. Each visible range is widened to whole lines so a
  // mention split across a viewport boundary still matches against full line
  // context (the pattern's `(?:^|[^\w`])` boundary needs the line start).
  // `mentionRanges` returns offsets relative to the scanned slice, so they are
  // rebased onto the absolute doc position of the slice start.
  //
  // `view.visibleRanges` is sorted and non-overlapping, but widening each entry
  // to whole lines can make two entries share a line when an intra-line gap
  // (a fold / atomic decoration that splits a viewport line) sits between them
  // (#802). Overlapping widened slices would emit out-of-order / overlapping
  // adds and break RangeSetBuilder's sorted-add contract. Track the last fed
  // end across the loop: clamp each widened slice to start at `last`, skip a
  // slice the previous one already covered, and skip any individual mention add
  // that begins before `last`.
  let last = -1;
  for (const { from, to } of view.visibleRanges) {
    const sliceFrom = Math.max(doc.lineAt(from).from, last);
    const sliceTo = doc.lineAt(to).to;
    if (sliceTo <= sliceFrom) continue; // wholly covered by a prior widened slice
    // Scan from the true line start so the boundary regex still sees line
    // context, but only emit adds at or past `last` (and rebase off `scanFrom`).
    const scanFrom = doc.lineAt(from).from;
    const text = doc.sliceString(scanFrom, sliceTo);
    for (const r of mentionRanges(text, sigils)) {
      const start = scanFrom + r.start;
      const end = scanFrom + r.end;
      if (start < last) continue; // overlaps a mention already emitted
      builder.add(start, end, mentionMark(r.sigil));
      last = end;
    }
    if (sliceTo > last) last = sliceTo;
  }
  return builder.finish();
};

/**
 * ViewPlugin that decorates inline mentions in the visible viewport (#734).
 * A rebuild scans only the on-screen lines and runs only when the document
 * changed or the viewport moved (scroll / reflow) — not the whole document on
 * every keystroke as before.
 */
export const mentionDecorations = (sigils: readonly EditorSigil[]): Extension =>
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, sigils);
      }
      update(u: ViewUpdate): void {
        // Re-derive only the visible viewport on an edit, or when scrolling/
        // reflow brings new lines into view. A single keystroke scans the
        // on-screen lines, not the whole document. CM maps the prior set
        // through the change for the brief window before this rebuild runs, so
        // no positions are stale. NOTE: this is viewport-derived, so an edit to
        // an OFF-screen range (a programmatic doc reseed, a paste that grows the
        // doc above the viewport, etc.) is decorated only once that range enters
        // the viewport — the ensuing `viewportChanged` rebuilds it then.
        if (u.docChanged || u.viewportChanged) this.decorations = buildDecorations(u.view, sigils);
      }
    },
    { decorations: (v) => v.decorations },
  );

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The GFM table skeleton, its block padding, and the "select the first header
// label" rule used to live here (`buildTableInsertion` / `insertTableSkeleton`).
// They moved into the shared Rust core's `insert_template` (#1018) — the single
// source of truth shared with the native shell — and the editor's `table`
// command (`FormatCommandSet.table`, dispatched via `formatCommands`) now calls
// it. The same settle-in-the-insert-transaction discipline (#689 item 14) lives
// in the dispatch's `applyEdit`, so the freshly spliced table renders as the
// interactive widget immediately, with no flash of literal pipes.

/**
 * A CodeMirror completion source backed by the app's mention vocabularies.
 * Triggers when the cursor sits right after `<sigil><word>` at a word boundary
 * (mirroring the renderer), offering names from the matching source. Exported
 * for unit testing against a fabricated `CompletionContext`.
 */
export const mentionCompletionSource =
  (sources: readonly MentionSource[]) =>
  (context: CompletionContext): CompletionResult | null => {
    for (const src of sources) {
      // `escapeRegExp` leaves a hyphen, which between two others would mean a range.
      const joins = escapeRegExp(src.nameCharacters ?? '').replaceAll('-', '\\-');
      const name = `[\\w${joins}-]*`;
      const before = context.matchBefore(new RegExp(escapeRegExp(src.sigil) + name));
      if (before === null) continue;
      // Require a boundary before the sigil (not mid-word like `a#b`), matching
      // the renderer's `(?:^|[^\w\`])` rule.
      if (before.from > 0) {
        const prev = context.state.sliceDoc(before.from - 1, before.from);
        if (/[\w`]/.test(prev)) continue;
      }
      const typed = before.text.slice(src.sigil.length);
      const query = typed.toLowerCase();
      // Typing on within one part of a name filters the list; the next part
      // (the `days` of `@trip.timeline#days`) asks the source again.
      const part = /[\w-]*$/.exec(typed)?.index ?? 0;
      const validFor = new RegExp(`^${escapeRegExp(typed.slice(0, part))}[\\w-]*$`);
      if (query === '' && !context.explicit) {
        // Don't pop the full list the instant the sigil is typed unless asked.
        return { from: before.from + src.sigil.length, options: [], validFor };
      }
      const options = src
        .options(query)
        .map((opt) =>
          typeof opt === 'string' ? { label: opt, type: 'text' } : { label: opt.label, apply: opt.apply, type: 'text' },
        );
      return { from: before.from + src.sigil.length, options, validFor };
    }
    return null;
  };

// Muted markdown syntax tints — enough structure cueing without a loud theme.
// Colours come from Daylight tokens so light/dark + accents track the app.
// Since 036 · R18 this is Visual's and Block's tint only: Source takes its ink
// from `source-ink.ts` at the reader's intensity, and the two never stack — a
// second highlighter on the same span would leave the cascade to decide.
const markdownHighlight = HighlightStyle.define([
  { tag: t.heading, fontWeight: '700' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: [t.link, t.url], color: 'var(--link)' },
  { tag: [t.monospace], fontFamily: 'var(--font-mono)', color: 'var(--ink-muted)' },
  { tag: [t.processingInstruction, t.meta], color: 'var(--ink-faint)' },
]);

const editorTheme = EditorView.theme({
  '&': { backgroundColor: 'transparent', color: 'var(--ink)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-content': {
    fontFamily: 'var(--font-sans)',
    // Text zoom (#2143): the reading surfaces stamp --au-zoom on the page;
    // body type rides it 1:1 (default 1 = no change anywhere else). The
    // unitless --lh-body line-height scales along for free.
    fontSize: 'calc(var(--fs-body) * var(--au-zoom, 1))',
    lineHeight: 'var(--lh-body)',
    padding: '0',
    caretColor: 'var(--accent)',
  },
  '.cm-line': { padding: '0' },
  '&.cm-editor .cm-scroller': { fontFamily: 'var(--font-sans)' },
});

/**
 * Marks a transaction as a programmatic, parent-driven document replacement
 * (the React wrapper reseeding `value`) rather than a user edit. The update
 * listener checks for it so `onChange` fires only for genuine user input — a
 * parent pushing a new `value` must not echo back through `onChange`.
 */
export const externalSync = Annotation.define<boolean>();

// `aria-label` and `placeholder` are create-time props that can still change
// over an editor's life (sosta's composer swaps the label between new/edit
// mode). Hosting them in compartments lets the wrapper reconfigure them in
// place instead of leaving the first-rendered values stuck on the live view.
// A Compartment is only an identity key, so module-level singletons are safe:
// each EditorState keeps its own contents for them.
const ariaLabelCompartment = new Compartment();
const placeholderCompartment = new Compartment();

// When the field submits on plain Enter (#643, the single-line CaptureBar) the
// editor is effectively single-line, so it must NOT advertise itself as
// multiline to assistive tech, and should hint the mobile soft keyboard's Enter
// key as a "send" affordance rather than a newline. Multi-line editors keep
// `aria-multiline="true"` and no enterkeyhint (Enter inserts a newline).
const ariaLabelExtension = (label: string | undefined, submitOnEnter = false): Extension =>
  label !== undefined
    ? EditorView.contentAttributes.of({
        'aria-label': label,
        role: 'textbox',
        'aria-multiline': submitOnEnter ? 'false' : 'true',
        ...(submitOnEnter ? { enterkeyhint: 'send' } : {}),
      })
    : [];

const placeholderExtension = (text: string | undefined): Extension => (text !== undefined ? cmPlaceholder(text) : []);

/** A reconfigure effect that updates the live editor's `aria-label`. */
export const reconfigureAriaLabel = (label: string | undefined, submitOnEnter = false) =>
  ariaLabelCompartment.reconfigure(ariaLabelExtension(label, submitOnEnter));

/** A reconfigure effect that updates the live editor's placeholder. */
export const reconfigurePlaceholder = (text: string | undefined) =>
  placeholderCompartment.reconfigure(placeholderExtension(text));

/** The three editor modes (ADR 0014 + #626): plain source, the block-hybrid
 * Visual mode, and the live-preview Rich mode. */
export type EditorMode = 'source' | 'visual' | 'rich';

// The rendering mode is opt-in and toggles at runtime (source ⇄ visual ⇄
// rich), so — like aria-label/placeholder — it lives in a compartment the
// wrapper reconfigures in place. Source mode holds only the mono face.
const editorModeCompartment = new Compartment();

// Source mode is the raw file, rendered in uniform mono suite-wide (#2082,
// decision #2037 P-6) — column alignment of tables, indents, and fences
// survives. The native shells already render Source this way; this theme is
// the web half. Visual/Rich replace it wholesale on mode switch, so prose
// surfaces never see it.
// The `&.cm-editor` prefixes bump specificity over `editorTheme`'s sans rules:
// CM theme rules share the generated-class specificity, so without the bump
// the cascade ties and stylesheet order (base theme last) wins.
const sourceModeTheme = EditorView.theme({
  '&.cm-editor .cm-content': { fontFamily: 'var(--font-mono)' },
  '&.cm-editor.cm-editor .cm-scroller': { fontFamily: 'var(--font-mono)' },
});

/**
 * The source-mode line-number gutter — the web's home of the pattern macOS
 * shipped as #816, Android as #2009 and iOS in design pass 033.
 *
 * **On by default, and the reader can switch it off** (ledger `Line-number
 * gutter`, #2929): the band is what Source mode looks like until the reader's
 * "Show line numbers in Source" says otherwise, on every home. The switch
 * arrives as `lineNumbers` on {@link editorModeExtension}; hosts with no
 * setting (Drafts, Wiki) never pass it and keep the band.
 *
 * **Source mode only, and that is structural rather than a check.** This is
 * returned from the source branch of {@link editorModeExtension}, so Visual and
 * Rich never install it: a projection's storage lines do not map to source
 * lines, and a number beside one would name a line that is not there.
 *
 * CodeMirror numbers DOCUMENT lines, not visual rows, which is the same rule
 * the other three implementations state as "one number per logical line — a
 * wrapped paragraph keeps one number, on its first visual row". That agreement
 * is why this is `lineNumbers()` and not a hand-rolled gutter; the styling in
 * `markdown-editor.css` is the whole of the web's share of the work.
 */
const sourceLineNumbers: Extension = lineNumbers();

/** The prose-mode rendering, or `null` when the mode (or its deps) resolves to Source. */
const proseModeExtension = (
  mode: EditorMode,
  visual: VisualModeOptions | undefined,
  rich: RichModeOptions | undefined,
): Extension | null => {
  // `BLOCK_MODE_AVAILABLE` first, and first on purpose (#2435): it inlines to a
  // literal `false` in a production build, so this whole branch — and with it
  // the only reference anything live holds to `visualMode` — is deleted before
  // the bundle is written. Block does not ship disabled; it does not ship.
  // A mode of `'visual'` cannot reach here in a release build anyway (the mode
  // contract coerces it away on load), so falling through to `sourceModeTheme`
  // is unreachable defence rather than a behaviour.
  if (BLOCK_MODE_AVAILABLE && mode === 'visual' && visual !== undefined) return visualMode(visual);
  if (mode === 'rich' && rich !== undefined) return richMode(rich);
  return null;
};

const editorModeExtension = (
  mode: EditorMode,
  visual: VisualModeOptions | undefined,
  rich: RichModeOptions | undefined,
  sourceHighlighting: SourceHighlighting,
  showLineNumbers: boolean,
): Extension => {
  const prose = proseModeExtension(mode, visual, rich);
  // The switch is stated in EVERY mode, not only Source: the band's width is
  // the reading column's inset floor in both (`gutter-band.ts`), so Visual has
  // to know the band is off or ⌘E would move the text.
  const band = gutterBandEnabled.of(showLineNumbers);
  // The muted tint belongs to the prose modes; Source takes its ink from the
  // role table (036 · R18) — the roles named on their spans, painted by the
  // theme for the reader's intensity — and never both on one span.
  if (prose !== null) return [band, prose, keepTaskMarker, syntaxHighlighting(markdownHighlight)];
  return [
    band,
    showLineNumbers ? sourceLineNumbers : [],
    sourceModeTheme,
    syntaxHighlighting(sourceInkClasses),
    sourceInkTheme(sourceHighlighting),
  ];
};

/** A reconfigure effect that switches the live editor's rendering mode. */
export const reconfigureEditorMode = (
  mode: EditorMode,
  visual: VisualModeOptions | undefined,
  rich: RichModeOptions | undefined,
  sourceHighlighting: SourceHighlighting = 'full',
  lineNumbers = true,
) => editorModeCompartment.reconfigure(editorModeExtension(mode, visual, rich, sourceHighlighting, lineNumbers));

/** Options for {@link markdownEditorExtensions}. */
export interface EditorExtensionOptions {
  readonly sigils: readonly EditorSigil[];
  readonly mentionSources: readonly MentionSource[];
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  /**
   * The app's "Title new documents" setting (spec "first-line title and
   * scratch naming"): the
   * first character typed into a BLANK document opens a `# ` heading. On by
   * default in Sprig Edit and Pigeonpile Wiki, off in Sosta Log and Dopo
   * Tasks; absent means off.
   */
  readonly firstLineTitle?: boolean;
  /** Called with the new doc string on every user edit. */
  readonly onChange: (value: string) => void;
  /** Called on ⌘/Ctrl+Enter (the save shortcut). Return value ignored. */
  readonly onSubmit?: () => void;
  /**
   * Single-line entry contract (#643, the tasks CaptureBar): plain Enter also
   * fires `onSubmit` instead of inserting a newline, matching the `<input>`
   * the editor replaces. ⌘/Ctrl+Enter keep working. Default false.
   */
  readonly submitOnEnter?: boolean;
  /** Start in `'visual'` (block-hybrid) or `'rich'` (live-preview) mode. Default source. */
  readonly mode?: EditorMode;
  /**
   * How much colour Source carries (design 036 · R18): `'full'` tints every
   * role off the `--label-*` family, `'quiet'` keeps markers receding while
   * prose stays plain. Default full. Source mode only; reconfigurable through
   * {@link reconfigureEditorMode}.
   */
  readonly sourceHighlighting?: SourceHighlighting;
  /**
   * Show line numbers in Source (ledger `Line-number gutter`, #2929). Default
   * ON — absent means the band is drawn. Off removes the band AND drops the
   * reading column's inset floor in every mode, so the first line's x still
   * holds across ⌘E. Reconfigurable through {@link reconfigureEditorMode}.
   */
  readonly lineNumbers?: boolean;
  /** Visual-mode dependencies (block segmenter + sanitized renderer). Required for visual mode. */
  readonly visual?: VisualModeOptions;
  /** Rich-mode dependencies (Visual's plus the span classifier). Required for rich mode. */
  readonly rich?: RichModeOptions;
  /**
   * Contextual floating-toolbar core hooks (#468): `selection_context` +
   * `toggle_inline`/`toggle_block` in CM offsets (`@sprigedit/editor`'s
   * `createToolbarCore()`). Omit to disable the toolbar + its shortcuts. The
   * toolbar rides the selection, so it works in BOTH source and visual modes.
   */
  readonly toolbar?: FloatingToolbarOptions;
  /**
   * Image paste/drop insertion (B1, #1620/#1622): strategy-aware handling of
   * image files on the clipboard or a drag — the accent insertion line, the
   * consequence chip, and the strategy popover. Omit to keep paste/drop of
   * images a no-op (the pre-B1 behavior).
   */
  readonly imageInsert?: ImageInsertOptions;
  /**
   * The slash insert menu (B3 #1627): "/" on an empty paragraph opens the
   * host's insertable-block catalog (the wiki's pp-block set). Create-time
   * config; omit (Edit does, #1629) for no slash behavior at all.
   */
  readonly blockInsert?: BlockInsertOptions;
  /**
   * Follow-link navigation (#1982): Cmd/Ctrl+click inside a `[[wikilink]]`
   * fires this with the inner payload (brackets stripped); a modified click on
   * a markdown link / rendered http(s) anchor opens the url in a new tab.
   * Omit for no click navigation (the pre-#1982 behavior). `follow.newTab`
   * marks a ⇧⌘-click.
   */
  readonly onFollowLink?: (target: string, follow?: LinkFollow) => void;
  /**
   * Called whenever the Find band's query changes (013 · 4e). The host needs
   * it to grey out Edit ▸ Find Next / Find Previous while there is nothing to
   * step through — the query lives in CodeMirror's search state, so it has to
   * be reported out rather than mirrored.
   */
  readonly onFindQuery?: (query: string) => void;
  /**
   * Called when the SELECTED text changes — the host uses it to grey out
   * Cut / Copy while there is nothing to cut or copy. Reports the text rather
   * than a boolean so a host can also show a count without a second listener.
   */
  readonly onSelectionChange?: (selected: string) => void;
  /**
   * **Where the reader is** (#2393), as a 0…1 fraction of the scroll extent —
   * what the outline's footer states as "you are N% through" and what tells it
   * which row you are currently inside.
   *
   * Reported off the SCROLL position, not the caret: a reader consulting an
   * outline is reading, and the caret may be parked three screens above where
   * they are looking. Fires only when the whole percent changes, so a smooth
   * scroll costs one host render per percent rather than one per frame.
   */
  readonly onReadingPosition?: (fraction: number) => void;
  /**
   * Split-view pane sync (#2178): registers this editor as one side of a
   * two-pane split (caret-follow scroll coupling + the counterpart band).
   * Create-time config; omit for a standalone editor.
   */
  readonly sync?: PaneSyncOptions;
}

/** A line that is nothing but blockquote markers (`>`, nested `> >`, trailing spaces). */
const QUOTE_MARKERS_ONLY = /^\s*(?:>\s*)+$/;

/**
 * List/quote continuation on Enter — the library command, with the ONE branch
 * that made it inconsistent turned off.
 *
 * By default `insertNewlineContinueMarkup` exits a list on an empty item, but
 * only from the first item and from the third onward. On the SECOND item of a
 * tight list it takes its "move second item down, making tight two-item list
 * non-tight" branch instead: it inserts a blank line and KEEPS the bullet, so
 * escaping a two-item list costs two presses where every other position costs
 * one, and nested it emits a separator line containing a single space.
 * `nonTightLists: false` forces the exit branch everywhere.
 *
 * This is also what makes the core's `list_continuation` — the rule the four
 * native shells call, `crates/amicus-editor/src/list_continuation.rs` — agree
 * with this surface exactly: a differential run over the golden corpus in
 * `crates/amicus-editor/tests/vectors.json` matches 50/50 with the flag off and
 * 46/50 with it on. Turning it back on re-forks the web from the shells.
 *
 * Only the empty-item branch reads the flag; loose lists still keep their blank
 * line when continued, because that path consults the document, not the config.
 */
const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false });

/**
 * Enter on a marker-only blockquote line ends the quote: the markers are
 * deleted, leaving an empty paragraph for what comes next — the same exit
 * gesture `insertNewlineContinueMarkup` gives lists on an empty item but never
 * gives quotes (#1975). Runs ahead of the library command; returns false (falls
 * through) for anything that isn't a caret on a marker-only quote line.
 */
export const exitQuoteOnEmptyLine = (view: EditorView): boolean => {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty) return false;
  const line = state.doc.lineAt(range.head);
  if (!QUOTE_MARKERS_ONLY.test(line.text)) return false;
  // A ">"-only line inside a fenced/indented code block is content, not a
  // quote marker — require an actual Blockquote ancestor in the syntax tree.
  // `ensureSyntaxTree` because the incremental parse may not have reached the
  // caret line yet on a fresh view (the audit repro types straight into it).
  const tree = ensureSyntaxTree(state, line.to, 100);
  if (tree === null) return false;
  const node = tree.resolveInner(Math.min(line.from + 1, line.to), -1);
  let inQuote = false;
  for (let n: typeof node | null = node; n !== null; n = n.parent) {
    if (n.name === 'Blockquote') inQuote = true;
    if (n.name === 'FencedCode' || n.name === 'CodeBlock') return false;
  }
  if (!inQuote) return false;
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: '' },
    selection: { anchor: line.from },
    userEvent: 'delete.markup',
  });
  return true;
};

/**
 * A thematic-break shape written with dashes: ≤3 indent, at least three `-`,
 * nothing else but spaces and tabs. The `=` form is deliberately absent — see
 * {@link openThematicBreak}.
 */
const DASH_RULE = /^ {0,3}(?:-[ \t]*){3,}$/;

/**
 * Enter on a `---` line that markdown has absorbed as a **setext underline**
 * opens it out into the horizontal rule the author was drawing.
 *
 * The trap (spec "typing markdown in Visual mode"):
 * CommonMark reads
 *
 * ```text
 * Some text
 * ---
 * ```
 *
 * as a level-2 heading. So typing the near-universal rule gesture directly under
 * prose silently produces a heading instead, and nothing draws. It was ruled
 * (2026-09-01, R5) that Visual matches Bear and Notion, neither of which has a
 * setext heading at all: `---` means a rule. This inserts the blank line that
 * makes it one, then takes the newline the reader actually pressed.
 *
 * ```text
 * Some text          Some text
 * ---            →
 *                    ---
 * ```
 *
 * It fires on ⏎ rather than on the third dash, which is where Notion fires,
 * because `***` at the start of a line is also how you begin `***bold italic***`
 * and until the line is committed there is no telling which is being typed.
 * Nothing is lost by waiting: markers stay in the source and the projection
 * already DRAWS the rule the whole time (R1), so ⏎ only fixes up the bytes.
 *
 * Two things it deliberately leaves alone, both matching the core's
 * `crates/amicus-editor/src/input_rule.rs`:
 *
 * - **`===`, and a single `-`.** A setext H1 underline is not a rule shape and
 *   nobody performs it as a gesture; `para` + `-` is a one-dash underline, which
 *   is not a thematic break either (three is the floor). R5 says Visual never
 *   *authors* setext, not that it rewrites what an author asked for.
 * - **A break that is already its own block.** `para\n\n---`, `# H\n---` and
 *   `- i\n---` all parse as `HorizontalRule` already, so there is nothing to
 *   repair. The question is asked of the SYNTAX TREE rather than re-derived,
 *   exactly as `exitQuoteOnEmptyLine` asks it, so this can never disagree with
 *   what the editor is actually rendering.
 *
 * One divergence from the core is known and deliberate: lezer-markdown reads
 * `para\n***` as a rule already (correctly — only `-` and `=` underline), while
 * the Rust `segment` absorbs it into the paragraph and so repairs it there. Both
 * surfaces DRAW a rule; only the native one rewrites the bytes to get there.
 */
export const openThematicBreak = (view: EditorView): boolean => {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty) return false;
  const line = state.doc.lineAt(range.head);
  // ⏎ mid-line splits it; only a finished break is a break.
  if (range.head !== line.to) return false;
  if (!DASH_RULE.test(line.text)) return false;
  const tree = ensureSyntaxTree(state, line.to, 100);
  if (tree === null) return false;
  const node = tree.resolveInner(line.from, 1);
  let absorbed = false;
  for (let n: typeof node | null = node; n !== null; n = n.parent) {
    if (n.name === 'SetextHeading2') absorbed = true;
    if (n.name === 'FencedCode' || n.name === 'CodeBlock') return false;
  }
  if (!absorbed) return false;
  view.dispatch({
    changes: [
      { from: line.from, insert: '\n' },
      { from: line.to, insert: '\n' },
    ],
    selection: { anchor: line.to + 2 },
    userEvent: 'input.type',
  });
  return true;
};

/**
 * The first keystroke into a BLANK document opens its title (spec "first-line
 * title and scratch naming"): `x` becomes
 * `# x` with the caret after the `x`. The core decides WHAT counts — a marker
 * character, a digit, whitespace, a selection and a non-blank document all
 * decline — and this handler decides WHEN to ask: only for typed text (an
 * `inputHandler` never sees a paste or a drop), only with a collapsed caret,
 * only while the document is blank. One transaction, so undo removes the `# `
 * and the typed character together — the same shape as Rich mode's ghost-item
 * `manifestGhost`. Installed in Source and Rich alike: the marker is in the
 * bytes, and the projection merely reads it.
 */
const firstLineTitleCompartment = new Compartment();

/** Update title behavior without replacing the document, selection or undo history. */
export const reconfigureFirstLineTitle = (enabled: boolean) =>
  firstLineTitleCompartment.reconfigure(enabled ? [openFirstLineTitle] : []);

const openFirstLineTitle = EditorView.inputHandler.of((view, from, to, text) => {
  if (from !== to || text === '' || text.includes('\n')) return false;
  const source = view.state.doc.toString();
  if (source.trim() !== '') return false;
  const at = toCharRange({ start: from, end: from }, source).start;
  const result = firstLineTitle(source, { start: at, end: at }, text);
  if (result === null) return false;
  const caret = toCmRange(result.selection, result.newSource).start;
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: result.newSource },
    selection: { anchor: caret },
    userEvent: 'input.type',
  });
  return true;
});

/** Typed text after a bare checkbox keeps its separating space (#2953). */
const keepTaskMarker = EditorView.inputHandler.of((view, from, to, text) => {
  // Cheap rejection before asking the core to classify the whole document.
  if (
    view.state.selection.ranges.length !== 1 ||
    from !== to ||
    from === 0 ||
    text === '' ||
    view.state.doc.sliceString(from - 1, from) !== ']'
  )
    return false;
  const source = view.state.doc.toString();
  const range = toCharRange({ start: from, end: to }, source);
  const result = taskMarkerSpace(source, range, text);
  if (result === null) return false;
  view.dispatch({
    // Preserve untouched ranges and decorations. The core's
    // returned source differs only by this insertion at the collapsed caret.
    changes: { from, insert: ' ' + text },
    selection: { anchor: toCmRange(result.selection, result.newSource).start },
    userEvent: 'input.type',
  });
  return true;
});

/**
 * Assembles the full extension set for the editor: mention decorations +
 * autocomplete, markdown syntax + list continuation, the submit shortcut,
 * history, and the Daylight-bound theme.
 */
export const markdownEditorExtensions = (opts: EditorExtensionOptions): Extension[] => {
  const runSubmit = (): boolean => {
    opts.onSubmit?.();
    return true;
  };
  // Accept BOTH Cmd+Enter and Ctrl+Enter on every platform, rather than the
  // platform-resolved `Mod-Enter` alone. This matches the prior textarea
  // contract (`metaKey || ctrlKey`) so muscle memory works cross-platform, and
  // keeps the shortcut reachable for a Meta/Ctrl combo regardless of the OS the
  // browser reports.
  const submitKeymap = Prec.highest(
    keymap.of([
      { key: 'Cmd-Enter', run: runSubmit },
      { key: 'Ctrl-Enter', run: runSubmit },
      // Single-line fields (#643): plain Enter submits — always consumed, so
      // it never falls through to newline insertion even on an empty doc.
      ...(opts.submitOnEnter === true ? [{ key: 'Enter', run: runSubmit }] : []),
    ]),
  );
  // List auto-continue / outdent, ahead of the default Enter/Backspace. The
  // quote-exit command runs first: `insertNewlineContinueMarkup` exits lists on
  // an empty item but never exits blockquotes, so without it Enter chains "> "
  // lines forever and the quote swallows whatever is written next (#1975).
  const markdownKeymap = Prec.high(
    keymap.of([
      // Most specific first. The three are disjoint — a thematic-break line
      // opens no markup, so neither of the others claims it.
      { key: 'Enter', run: openThematicBreak },
      { key: 'Enter', run: exitQuoteOnEmptyLine },
      { key: 'Enter', run: continueMarkup },
      { key: 'Backspace', run: deleteMarkupBackward },
    ]),
  );
  return [
    history(),
    // The line-number band's width, published to the cascade so the reading
    // column's padding floor can rise to meet it (#2760). NOT in the Source
    // branch below: ⌘E is a reveal, so the rendered modes take the same inset
    // as the mode that draws the band.
    gutterBand,
    // The first keystroke into a blank document opens its title — only where
    // the app's setting says so (on in Edit and Wiki, off in Sosta and Tasks).
    firstLineTitleCompartment.of(opts.firstLineTitle === true ? [openFirstLineTitle] : []),
    // Fence info strings resolve against the shared language registry (#572),
    // so fenced code parses with the real grammar — in source mode AND the
    // active Visual-mode block — with each grammar behind a dynamic import.
    // `addKeymap: false`: the language support would otherwise install its own
    // Prec.high Enter/Backspace bindings AHEAD of `markdownKeymap` below (it
    // appears earlier in this extension list), which made the quote-exit
    // command unreachable — the library binding consumed Enter first (#1975).
    // The two library commands are re-bound in `markdownKeymap`, after the
    // quote-exit, so list continuation/outdent behaviour is unchanged.
    // `extensions`: the Source-ink subtags (036 · R18), so a quote mark and an
    // emphasis mark are different tags to the highlighter rather than one.
    markdown({ codeLanguages: fenceLanguages, addKeymap: false, extensions: [{ props: [sourceInkTags] }] }),
    // The markdown tint itself is per MODE (`editorModeExtension`): the muted
    // theme for Visual and Block, the Source ink at the reader's intensity for
    // Source — never both on one span.
    // The same token→class mapping the rendered-HTML path uses, so fence
    // content is coloured identically while raw and while rendered.
    syntaxHighlighting(codeHighlighter),
    // …and then takes the fence's own label back off it (design 016 · 5 · 4):
    // `CodeInfo` shares the `labelName` tag with `LinkLabel`, so the
    // highlighter above paints the info string `au-hl-func` blue — the ink for
    // things INSIDE the code. The info string is the fence's label, not code.
    fenceInfoDecorations(),
    mentionDecorations(opts.sigils),
    autocompletion({ override: [mentionCompletionSource(opts.mentionSources)] }),
    submitKeymap,
    markdownKeymap,
    // Before the default keymap so the toolbar's shortcuts win on shared keys.
    ...(opts.toolbar !== undefined ? [floatingToolbar(opts.toolbar)] : []),
    ...(opts.imageInsert !== undefined ? [imageInsert(opts.imageInsert)] : []),
    // Ahead of the default keymap (and the markdown Enter handler) so ⏎/Esc/
    // arrows reach the open slash menu first.
    ...(opts.blockInsert !== undefined ? [blockInsert(opts.blockInsert)] : []),
    // Cmd/Ctrl+click follows [[wikilinks]] / opens markdown-link urls (#1982).
    ...(opts.onFollowLink !== undefined ? [linkClickHandler({ onFollowLink: opts.onFollowLink })] : []),
    // Split-view pane sync (#2178): one side of the two-pane coupling.
    ...(opts.sync !== undefined ? [attachSplitSync(opts.sync.group).extension(opts.sync.pane)] : []),
    // Find-in-document (⌘F). The panel docks at the TOP of the editor: the
    // bottom edge is where the mobile keyboard and the block toolbar live, and a
    // find bar that fights the keyboard for the same strip is unusable on a
    // phone. `searchKeymap` is placed BEFORE the default keymap (like the other
    // feature keymaps above) so its bindings win on shared keys; its `Escape`
    // handler returns false when no panel is open, so Esc still falls through to
    // focus-mode exit.
    search({ top: true, createPanel: createFindPanel }),
    ...(opts.onFindQuery !== undefined ? [findQueryReporter(opts.onFindQuery)] : []),
    ...(opts.onSelectionChange !== undefined
      ? [
          (() => {
            let last: string | null = null;
            return EditorView.updateListener.of((u) => {
              const { from, to } = u.state.selection.main;
              const selected = u.state.sliceDoc(from, to);
              if (selected === last) return;
              last = selected;
              opts.onSelectionChange?.(selected);
            });
          })(),
        ]
      : []),
    // Where the reader is (#2393). Two triggers, because neither alone is the
    // answer: scrolling moves the reader without touching the state, and an
    // edit changes the extent without touching the scroll.
    ...(opts.onReadingPosition !== undefined
      ? (() => {
          let lastPercent = -1;
          const report = (view: EditorView): void => {
            const el = view.scrollDOM;
            const extent = el.scrollHeight - el.clientHeight;
            const fraction = extent <= 0 ? 0 : Math.min(1, Math.max(0, el.scrollTop / extent));
            const percent = Math.round(fraction * 100);
            if (percent === lastPercent) return;
            lastPercent = percent;
            opts.onReadingPosition?.(fraction);
          };
          return [
            EditorView.domEventHandlers({
              scroll: (_event, view) => {
                report(view);
              },
            }),
            EditorView.updateListener.of((u) => {
              if (u.docChanged || u.geometryChanged) report(u.view);
            }),
          ];
        })()
      : []),
    keymap.of([...searchKeymap, ...defaultKeymap, ...historyKeymap]),
    EditorView.lineWrapping,
    editorTheme,
    ariaLabelCompartment.of(ariaLabelExtension(opts.ariaLabel, opts.submitOnEnter === true)),
    placeholderCompartment.of(placeholderExtension(opts.placeholder)),
    editorModeCompartment.of(
      editorModeExtension(
        opts.mode ?? 'source',
        opts.visual,
        opts.rich,
        opts.sourceHighlighting ?? 'full',
        opts.lineNumbers ?? true,
      ),
    ),
    EditorView.updateListener.of((u) => {
      if (!u.docChanged) return;
      // Skip parent-driven `value` reseeds (tagged with `externalSync`) so
      // onChange reflects user edits only, per the prop contract.
      if (u.transactions.some((tr) => tr.annotation(externalSync))) return;
      opts.onChange(u.state.doc.toString());
    }),
  ];
};
