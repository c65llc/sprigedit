// Inline link-URL editing for seamless "Visual" (rich) mode (#1032 follow-up).
//
// In rich mode a markdown link `[text](url)` renders as styled link text with
// the `(url)` part CONCEALED (an atomic, zero-width run the caret skips). There
// was no way to edit a link's URL without switching to Source mode. This module
// adds a small popover, anchored just below the link, with a single-line input
// pre-filled with the link's CURRENT url:
//   - Trigger: the caret/selection head lands inside a link's visible text (the
//     `linkText` run), OR the existing Link command (⌘K) fires while the caret
//     is already inside a link (it dispatches {@link requestLinkPopover} instead
//     of being a no-op).
//   - Commit (Enter / blur): replace ONLY the `(url)` portion of `[text](url)`
//     in the source buffer over the url's source range — the link text and
//     brackets are untouched, so the splice is byte-minimal and the projection
//     re-renders the (still-concealed) new url. An empty url is tolerated: the
//     source keeps `()` (a valid, empty-target link) rather than corrupting the
//     `[text](…)` shape.
//   - Esc: cancel, no change.
//
// The link is located from the SAME per-block rich projection rich-mode already
// builds (never re-parsing markdown by hand): the `linkText` run is the unique,
// visible anchor, and the url's source range is derived from the run table +
// block source around it. The host (rich-mode) owns the projection, so it
// supplies a `linkAt(state, pos)` resolver to this extension; the toolbar's ⌘K
// path only signals intent via the shared {@link requestLinkPopover} effect.

import { EditorView, showTooltip } from '@codemirror/view';
import type { Tooltip, TooltipView } from '@codemirror/view';
import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Extension, StateField as StateFieldType } from '@codemirror/state';
import type { RichBlockProjection } from './rich-mode';
import './link-popover.css';

/**
 * A located markdown link, in absolute CodeMirror (UTF-16) document positions.
 * `urlStart`/`urlEnd` bound exactly the `url` text inside `[text](url)` — the
 * commit splices only that range, leaving the text and the `](` `)` framing
 * intact.
 */
export interface LinkAtCaret {
  /** Start of the visible link text (the `[` is just before it). */
  readonly textStart: number;
  /** End of the visible link text (the `](` follows it). */
  readonly textEnd: number;
  /** Start of the url slice (just after `](`). */
  readonly urlStart: number;
  /** End of the url slice (just before the closing `)`). */
  readonly urlEnd: number;
  /** The current url text — what the popover input is pre-filled with. */
  readonly url: string;
}

/**
 * Locate the markdown link whose visible text contains `caret`, from one block's
 * rich projection. Returns the link's text + url SOURCE ranges (absolute doc
 * positions) or null when the caret isn't inside a link's text.
 *
 * The projection classifies a link `[text](url)` as the run sequence: concealed
 * `[`, copied `linkText`, concealed `](`, concealed url, concealed `)`. We find
 * the `linkText` run covering the caret (the unique visible anchor), then take
 * the url's range straight from the run table: `](` must immediately follow the
 * text, the very next run IS the url (the core emits one `LinkUrl` span per
 * link), and the run after that is the closing `)`. Deriving the url end from
 * the projection's run boundary (not `source.indexOf(')')`) keeps URLs that
 * legitimately contain a `)` — e.g. `http://x(y)z` — intact: the parser already
 * decided where the url ends, so we don't re-guess it. Anchoring on the
 * run-classified `linkText` (not a raw `[…](…)` regex over the whole block) also
 * keeps this in step with the core's link parsing and avoids matching e.g. a
 * `[ref]` shortcut or bracketed prose that isn't an inline link.
 *
 * @param projection - The block's rich projection (block-relative run offsets).
 * @param blockStart - The block's absolute start position in the document.
 * @param source - The block's raw source (`state.doc.sliceString(block)`).
 * @param caret - The caret/selection-head position, absolute.
 */
export const findLinkAtCaret = (
  projection: RichBlockProjection,
  blockStart: number,
  source: string,
  caret: number,
): LinkAtCaret | null => {
  const { runs } = projection;
  for (let i = 0; i < runs.length; i++) {
    const linkRun = runs[i];
    if (linkRun === undefined || linkRun.class !== 'linkText' || linkRun.kind !== 'copied') continue;
    const textStart = blockStart + linkRun.start;
    const textEnd = blockStart + linkRun.end;
    // The caret counts as "inside" anywhere within the visible text, including
    // its edges — landing on either bracket boundary still means "this link".
    if (caret < textStart || caret > textEnd) continue;
    // `](` must immediately follow the link text; otherwise this `linkText`
    // run isn't part of a well-formed inline link we can splice (defensive —
    // the core only classifies `linkText` inside `[text](url)`).
    if (source.slice(linkRun.end, linkRun.end + 2) !== '](') continue;
    const urlStartRel = linkRun.end + 2;
    let urlEndRel: number;
    if (source.charAt(urlStartRel) === ')') {
      // An empty url `[t]()` — the parser emits no `LinkUrl` span, so the `)`
      // sits right after `](`. The url range collapses to a point.
      urlEndRel = urlStartRel;
    } else {
      // The run that STARTS at urlStartRel is the url; its end (the run boundary
      // the parser set) is the url's true end, even when the url contains a `)`
      // — we don't re-scan the source for the first paren.
      const urlRun = runs.find((r) => r.start === urlStartRel && r.kind === 'concealed');
      if (urlRun === undefined) continue;
      urlEndRel = urlRun.end;
      // A closing `)` must sit right after the url run (the parser's link end).
      if (source.charAt(urlEndRel) !== ')') continue;
    }
    return {
      textStart,
      textEnd,
      urlStart: blockStart + urlStartRel,
      urlEnd: blockStart + urlEndRel,
      url: source.slice(urlStartRel, urlEndRel),
    };
  }
  return null;
};

/**
 * Ask the rich-mode link popover to open for the link at the current caret (the
 * ⌘K-inside-a-link path). The popover field resolves the link itself from its
 * own projection; the effect carries no payload, so the toolbar command stays
 * free of any projection dependency.
 */
export const requestLinkPopover = StateEffect.define<void>();

/** Internal: open the popover for an already-resolved link. */
const openLinkPopover = StateEffect.define<LinkAtCaret>();

/** Internal: close the popover (Esc, commit, or the caret leaving the link). */
const closeLinkPopover = StateEffect.define<void>();

/** The popover field's value: the open link (or null when hidden). */
export interface PopoverState {
  readonly tooltip: Tooltip | null;
  readonly link: LinkAtCaret | null;
}

/** How the host resolves the link under a position (from its rich projection). */
export interface LinkPopoverOptions {
  /** The link whose visible text contains `pos`, or null. Pure over `state`. */
  readonly linkAt: (state: EditorState, pos: number) => LinkAtCaret | null;
}

/**
 * Commit a new url into the link's source range, replacing ONLY `[textEnd+2 …
 * close)` so the text and brackets are untouched. A change is dispatched only
 * when the url actually differs (ADR 0014 exact-preservation — an unchanged
 * commit leaves the buffer byte-for-byte), and the caret is placed back in the
 * visible link text so typing resumes seamlessly.
 */
const commitUrl = (view: EditorView, link: LinkAtCaret, nextUrl: string): void => {
  if (nextUrl !== link.url) {
    view.dispatch({
      changes: { from: link.urlStart, to: link.urlEnd, insert: nextUrl },
      // Land the caret back inside the (still-concealed) link text — the url is
      // atomic/zero-width, so leaving the caret there would be invisible.
      selection: { anchor: link.textEnd },
      userEvent: 'input.link',
    });
  }
  view.focus();
};

/**
 * Build the popover DOM (a labelled single-line input pre-filled with the url).
 * Enter / blur commit; Esc cancels. The input owns focus while open — a
 * `mousedown` guard keeps a click inside the popover from blurring the editor
 * and tearing the tooltip down before the input handlers run.
 */
const buildPopover = (view: EditorView, link: LinkAtCaret): TooltipView => {
  const dom = document.createElement('div');
  dom.className = 'au-md-linkpop';

  const label = document.createElement('label');
  label.className = 'au-md-linkpop__label';
  label.textContent = 'Link URL';
  const inputId = `au-md-linkpop-input-${Math.random().toString(36).slice(2)}`;
  label.htmlFor = inputId;

  const input = document.createElement('input');
  input.type = 'text';
  input.id = inputId;
  input.className = 'au-md-linkpop__input';
  input.value = link.url;
  input.setAttribute('aria-label', 'Link URL');
  input.spellcheck = false;
  input.autocomplete = 'off';

  // A mousedown on the popover CHROME (not the input or its label) must not
  // blur-hide the popover before the field reacts. The input and label keep
  // their default behavior so the field can take focus/caret and a label click
  // still focuses the input — only clicks on bare chrome are suppressed.
  dom.addEventListener('mousedown', (event) => {
    const target = event.target;
    if (target === input || (target instanceof Node && label.contains(target))) return;
    event.preventDefault();
  });

  let committed = false;
  const cancel = (): void => {
    committed = true; // suppress the trailing blur-commit
    view.dispatch({ effects: closeLinkPopover.of() });
    view.focus();
  };
  const commit = (): void => {
    if (committed) return;
    committed = true;
    view.dispatch({ effects: closeLinkPopover.of() });
    commitUrl(view, link, input.value);
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    }
    // Other keys stay in the input — don't let editor keymaps see them.
    event.stopPropagation();
  });
  input.addEventListener('blur', commit);

  dom.appendChild(label);
  dom.appendChild(input);

  return {
    dom,
    mount: () => {
      input.focus();
      input.select();
    },
  };
};

/**
 * The open-popover state for a resolved link: a tooltip anchored just BELOW the
 * link (`strictSide` keeps it below, the natural reading spot for an
 * edit-this-link affordance — unlike the toolbar, which sits above the
 * selection). `create` receives the live view at mount time.
 */
const openFor = (link: LinkAtCaret): PopoverState => ({
  link,
  tooltip: {
    pos: link.textStart,
    end: link.textEnd,
    above: false,
    strictSide: true,
    create: (view) => buildPopover(view, link),
  },
});

const CLOSED: PopoverState = { tooltip: null, link: null };

/**
 * The rich-mode link-URL popover (#1032). Returns a CodeMirror extension that:
 *   - opens on the {@link requestLinkPopover} effect (the ⌘K-inside-a-link path)
 *     by resolving the link at the current caret via `opts.linkAt`;
 *   - opens on the {@link openLinkPopover} effect carrying an already-resolved
 *     link (rich-mode's caret-in-link auto-open path);
 *   - closes on Esc / commit, and auto-closes when an edit or selection move
 *     leaves the open link.
 */
export const linkPopover = (
  opts: LinkPopoverOptions,
): { extension: Extension; field: StateFieldType<PopoverState> } => {
  const field = StateField.define<PopoverState>({
    create: () => CLOSED,
    update(value, tr) {
      let next = value;
      for (const effect of tr.effects) {
        if (effect.is(closeLinkPopover)) {
          next = CLOSED;
        } else if (effect.is(openLinkPopover)) {
          next = openFor(effect.value);
        } else if (effect.is(requestLinkPopover)) {
          const link = opts.linkAt(tr.state, tr.state.selection.main.head);
          next = link === null ? CLOSED : openFor(link);
        }
      }
      // Once open (and not just re-opened above), an edit or a selection move
      // that leaves the link closes it — the captured url range is stale and the
      // anchor no longer applies.
      if (next === value && next.link !== null && (tr.docChanged || tr.selection)) {
        const stillThere = opts.linkAt(tr.state, tr.state.selection.main.head);
        if (stillThere === null || stillThere.urlStart !== next.link.urlStart) {
          next = CLOSED;
        }
      }
      return next;
    },
    provide: (f) => showTooltip.from(f, (v) => v.tooltip),
  });

  return { extension: field, field };
};

/** Re-export the open effect so rich-mode's selection watcher can drive auto-open. */
export const openLinkPopoverEffect = openLinkPopover;
/** Re-export the close effect (rich-mode closes on mode teardown if needed). */
export const closeLinkPopoverEffect = closeLinkPopover;
