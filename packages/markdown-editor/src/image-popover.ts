// The rich-mode IMAGE popover — the editing affordance that lets Visual mode
// keep an image rendered while the caret is inside it.
//
// An image-only paragraph used to be the last block that dropped to raw source
// when entered, spilling `![alt](src)` into a mode whose contract is that
// markers never appear. Keeping the picture rendered removes the only way the
// user had to change its alt text or source, so it needs an affordance — this.
//
// It deliberately mirrors `link-popover.ts` (same open/close effects, same
// commit-on-Enter-or-blur, cancel-on-Esc, same tooltip anchoring) so the two
// read as one idiom. The differences are forced, not stylistic:
//   * TWO fields. A link's editable payload is a url; an image's is alt text AND
//     a source, and alt text is the accessible name — it earns a field.
//   * The image is resolved by PARSING the block, not by finding a run. The core
//     classifies the block `affordance: 'image'` but emits a single
//     `copied:plain` run over the whole thing — there is no `linkText`-style
//     anchor to hang off, so `findLinkAtCaret`'s approach does not transfer.
//     The affordance flag is what makes a regex safe here: the core has already
//     decided this block IS an image; we only locate the parts inside it.

import { EditorView, showTooltip, type Tooltip, type TooltipView } from '@codemirror/view';
import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import type { StateField as StateFieldType } from '@codemirror/state';
import './image-popover.css';

/**
 * An image at the caret, as absolute document ranges.
 *
 * `altStart`/`altEnd` bound exactly the alt text inside `![alt](src)`, and
 * `srcStart`/`srcEnd` exactly the source — so a commit splices only those two
 * slices and leaves the `![`, `](` and `)` framing byte-for-byte intact.
 */
export interface ImageAtCaret {
  /** Start of the alt text (the `![` is just before it). */
  readonly altStart: number;
  /** End of the alt text (the `](` follows it). */
  readonly altEnd: number;
  /** Start of the source slice (just after `](`). */
  readonly srcStart: number;
  /** End of the source slice (just before the closing `)`). */
  readonly srcEnd: number;
  readonly alt: string;
  readonly src: string;
  /**
   * The enclosing block's bounds — the tooltip's anchor.
   *
   * NOT a convenience: the image renders as a REPLACED block widget, so every
   * position strictly inside it has no visual coordinate and CodeMirror silently
   * declines to place a tooltip there. Anchoring on the block boundary is the
   * only position that resolves.
   */
  readonly blockStart: number;
  readonly blockEnd: number;
}

/**
 * Locate the image in a block the core has classified as an image.
 *
 * The source is matched rather than the run table (see the module note). The
 * regex is anchored to the whole trimmed block — an image-only paragraph by
 * definition — and the source slice is taken up to the LAST `)` so a url
 * containing parens (`![a](x(1).png)`) survives, mirroring how the link popover
 * refuses to re-guess a url's end.
 *
 * @param blockStart - The block's absolute start position in the document.
 * @param source - The block's raw source.
 */
export const findImageInBlock = (blockStart: number, source: string): ImageAtCaret | null => {
  const lead = source.length - source.trimStart().length;
  const body = source.trim();
  if (!body.startsWith('![')) return null;
  const close = body.lastIndexOf(')');
  if (close !== body.length - 1) return null;
  const split = body.indexOf('](');
  if (split < 2) return null;
  const base = blockStart + lead;
  return {
    altStart: base + 2,
    altEnd: base + split,
    srcStart: base + split + 2,
    srcEnd: base + close,
    alt: body.slice(2, split),
    src: body.slice(split + 2, close),
    blockStart,
    blockEnd: blockStart + source.length,
  };
};

/** Internal: open the popover for an already-resolved image. */
const openImagePopover = StateEffect.define<ImageAtCaret>();

/** Internal: close the popover (Esc, commit, or the caret leaving the image). */
const closeImagePopover = StateEffect.define<void>();

/** The popover field's value: the open image (or null when hidden). */
export interface ImagePopoverState {
  readonly tooltip: Tooltip | null;
  readonly image: ImageAtCaret | null;
}

/** How the host resolves the image under a position (from its block table). */
export interface ImagePopoverOptions {
  /** The image block containing `pos`, or null. Pure over `state`. */
  readonly imageAt: (state: EditorState, pos: number) => ImageAtCaret | null;
}

/**
 * Commit alt + src back into their source ranges.
 *
 * Both slices go in ONE dispatch, source-first: CodeMirror requires changes in
 * ascending position order, and rewriting alt first would invalidate the src
 * offsets captured when the popover opened. Unchanged fields are omitted
 * entirely, so a no-op commit leaves the buffer byte-for-byte (ADR 0014
 * exact-preservation) rather than dispatching an empty edit.
 */
const commitImage = (view: EditorView, image: ImageAtCaret, nextAlt: string, nextSrc: string): void => {
  const changes = [];
  if (nextSrc !== image.src) changes.push({ from: image.srcStart, to: image.srcEnd, insert: nextSrc });
  if (nextAlt !== image.alt) changes.push({ from: image.altStart, to: image.altEnd, insert: nextAlt });
  if (changes.length > 0) {
    view.dispatch({
      // Ascending order for CodeMirror; alt precedes src in the document.
      changes: changes.reverse(),
      userEvent: 'input.image',
    });
  }
  view.focus();
};

/** One labelled text field in the popover. */
const buildField = (labelText: string, value: string): { row: HTMLElement; input: HTMLInputElement } => {
  const row = document.createElement('div');
  row.className = 'au-md-imgpop__row';

  const label = document.createElement('label');
  label.className = 'au-md-imgpop__label';
  label.textContent = labelText;
  const inputId = `au-md-imgpop-${labelText.toLowerCase().replace(/\s+/g, '-')}-${Math.random().toString(36).slice(2)}`;
  label.htmlFor = inputId;

  const input = document.createElement('input');
  input.type = 'text';
  input.id = inputId;
  input.className = 'au-md-imgpop__input';
  input.value = value;
  input.setAttribute('aria-label', labelText);
  input.spellcheck = false;
  input.autocomplete = 'off';

  row.appendChild(label);
  row.appendChild(input);
  return { row, input };
};

/**
 * Build the popover DOM: alt text and source fields. Enter commits from either;
 * Esc cancels; blur commits — but only once focus has left the popover
 * ENTIRELY, so tabbing from alt to source doesn't commit and tear down the
 * surface mid-edit (the single-field link popover never had this problem).
 */
const buildPopover = (view: EditorView, image: ImageAtCaret): TooltipView => {
  const dom = document.createElement('div');
  dom.className = 'au-md-imgpop';

  const alt = buildField('Alt text', image.alt);
  const src = buildField('Source', image.src);

  // A mousedown on the popover CHROME (not a field or its label) must not
  // blur-hide the popover before the field reacts.
  dom.addEventListener('mousedown', (event) => {
    const target = event.target;
    if (target instanceof Node && (alt.row.contains(target) || src.row.contains(target))) return;
    event.preventDefault();
  });

  let committed = false;
  // Tearing the editor down blurs whatever field had focus, and a blur commits.
  // Dispatching into a destroyed view throws, so an unmount with the popover
  // open would surface as an unhandled error rather than a quiet close.
  const alive = (): boolean => view.dom.isConnected;
  const cancel = (): void => {
    committed = true; // suppress the trailing blur-commit
    if (!alive()) return;
    view.dispatch({ effects: closeImagePopover.of() });
    view.focus();
  };
  const commit = (): void => {
    if (committed) return;
    committed = true;
    if (!alive()) return;
    view.dispatch({ effects: closeImagePopover.of() });
    commitImage(view, image, alt.input.value, src.input.value);
  };

  for (const input of [alt.input, src.input]) {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
      }
      // Other keys stay in the field — don't let editor keymaps see them.
      event.stopPropagation();
    });
    // Commit only when focus has left the whole popover: `relatedTarget` is the
    // element gaining focus, so a hop between the two fields is not an exit.
    input.addEventListener('blur', (event) => {
      const next = event.relatedTarget;
      if (next instanceof Node && dom.contains(next)) return;
      commit();
    });
  }

  dom.appendChild(alt.row);
  dom.appendChild(src.row);

  return {
    dom,
    mount: () => {
      alt.input.focus();
      alt.input.select();
    },
  };
};

/**
 * Anchored just BELOW the image, like the link popover's edit affordance — but
 * on the BLOCK bounds, not the alt/src slices. See `ImageAtCaret.blockStart`:
 * the image is a replaced block widget, so an anchor inside it has no
 * coordinate and the tooltip never renders.
 */
const openFor = (image: ImageAtCaret): ImagePopoverState => ({
  image,
  tooltip: {
    // Anchor OUTSIDE the widget. Every position from `blockStart` to `blockEnd`
    // sits inside a replaced block decoration and has no coordinates, so
    // CodeMirror silently declines to place the tooltip there — it never even
    // creates the element. The position just before the block is on the
    // preceding line, which is real, drawn text.
    // Anchor OUTSIDE the widget: every position from `blockStart` to `blockEnd`
    // sits inside a replaced block decoration, and the position just before the
    // block is on the preceding line, which is real drawn text.
    pos: Math.max(0, image.blockStart - 1),
    above: false,
    strictSide: true,
    create: (view) => buildPopover(view, image),
  },
});

const CLOSED: ImagePopoverState = { tooltip: null, image: null };

/**
 * The rich-mode image popover. Returns a CodeMirror extension that opens on the
 * {@link openImagePopoverEffect} (rich-mode's caret-in-image auto-open), closes
 * on Esc / commit, and auto-closes when an edit or selection move leaves the
 * image — at which point the captured ranges are stale.
 */
export const imagePopover = (
  opts: ImagePopoverOptions,
): { extension: Extension; field: StateFieldType<ImagePopoverState> } => {
  const field = StateField.define<ImagePopoverState>({
    create: () => CLOSED,
    update(value, tr) {
      let next = value;
      for (const effect of tr.effects) {
        if (effect.is(closeImagePopover)) next = CLOSED;
        else if (effect.is(openImagePopover)) next = openFor(effect.value);
      }
      // Closed by an EDIT only — deliberately NOT by a selection move, which is
      // where the link popover's equivalent guard also looks.
      //
      // The image is a replaced block widget, so the caret cannot rest inside
      // it: CodeMirror normalises any selection landing in the range straight
      // back out. Tying this popover's lifetime to "the caret is still in the
      // image" therefore closed it on the very next transaction, every time. A
      // click opens it; Esc, a commit, or an edit closes it.
      if (next === value && next.image !== null && tr.docChanged) {
        const stillThere = opts.imageAt(tr.state, next.image.blockStart);
        if (stillThere === null || stillThere.altStart !== next.image.altStart) next = CLOSED;
      }
      return next;
    },
    provide: (f) => showTooltip.from(f, (v) => v.tooltip),
  });

  return { extension: field, field };
};

/** Re-export the open effect so rich-mode's selection watcher can drive auto-open. */
export const openImagePopoverEffect = openImagePopover;
/** Re-export the close effect (rich-mode closes on mode teardown if needed). */
export const closeImagePopoverEffect = closeImagePopover;
