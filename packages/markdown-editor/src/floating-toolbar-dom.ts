// DOM construction for the floating toolbar (#755 split): the trusted glyph
// SVGs and the `TooltipView` that builds the selection-anchored button bar and
// re-derives each button's pressed/disabled state. No command logic (the
// `ButtonSpec.command`s are dispatched here but defined in the dispatch module)
// and no tooltip geometry.

import type { EditorView, TooltipView, ViewUpdate } from '@codemirror/view';
import type { EditorState } from '@codemirror/state';
import { formatKeyHint } from './floating-toolbar-positioning';
import { buildMenuControl, type MenuControl } from './floating-toolbar-menu';
import { isMenuSpec } from './floating-toolbar-types';
import type { ButtonSpec, SelectionContext, ToolbarEntry } from './floating-toolbar-types';

/** A chain-link glyph in the shared icon set's stroke style (no text glyph reads as "link"). */
export const LINK_SVG =
  '<svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">' +
  '<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">' +
  '<path d="M6.5 9.5 9.5 6.5" />' +
  '<path d="M7.5 4.5 9 3a2.5 2.5 0 0 1 3.5 3.5L11 8" />' +
  '<path d="M8.5 11.5 7 13a2.5 2.5 0 0 1-3.5-3.5L5 8" />' +
  '</g></svg>';

/** A picture-frame glyph (sun + mountain) in the same stroke style as the link glyph. */
export const IMAGE_SVG =
  '<svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">' +
  '<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
  '<rect x="2" y="3" width="12" height="10" rx="1.5" />' +
  '<circle cx="6" cy="6.5" r="0.4" fill="currentColor" />' +
  '<path d="M3.5 11.5 7 8l2.5 2.5 1.5-1.5 1.5 1.5" />' +
  '</g></svg>';

/**
 * The list / quote / fence glyphs (design 015 · 1c). These replaced text glyphs
 * — `•`, `1.`, `✓`, `❝`, and a mono ``` ``` ``` — which failed in two ways the
 * icons don't: at 12px they read as *punctuation the button contains* rather
 * than a picture of the result, and ``` ``` ``` sat one glyph away from inline
 * code's `<>` in the same mono face, so the two code commands were the hardest
 * pair on the bar to tell apart.
 *
 * One family, one grid: 16-unit box, 1.6 stroke, round caps, and every list
 * marker in the same left column against the same three text lines — so the
 * three list buttons differ only where they actually differ, in the marker.
 */
const listSvg = (markers: string): string =>
  '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">' +
  '<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M6.75 3.5h7.25" /><path d="M6.75 8h7.25" /><path d="M6.75 12.5h7.25" />' +
  markers +
  '</g></svg>';

/** Three filled dots in the marker column. */
export const BULLET_LIST_SVG = listSvg(
  '<circle cx="3" cy="3.5" r="1.1" fill="currentColor" stroke="none" />' +
    '<circle cx="3" cy="8" r="1.1" fill="currentColor" stroke="none" />' +
    '<circle cx="3" cy="12.5" r="1.1" fill="currentColor" stroke="none" />',
);

/**
 * A `1` and a `2`; the third row's numeral is deliberately absent. Three digits
 * in a 4-unit column is illegible at this size, and two establishes "these are
 * numbered" on their own — the same call Lucide's `list-ordered` makes.
 */
export const ORDERED_LIST_SVG = listSvg(
  '<path d="M1.9 2.4 3 1.8v3.4" stroke-width="1.3" />' +
    '<path d="M1.8 7.1a1.15 1.15 0 0 1 2.2.45c0 .85-2.2 1.5-2.2 2.35h2.3" stroke-width="1.3" />',
);

/**
 * Three checks, and no boxes. A box big enough to hold a legible tick doesn't
 * fit the marker column at 13px — and a tick alone already says "checklist",
 * where a box alone would only have said "list".
 */
export const TASK_LIST_SVG = listSvg(
  '<path d="M1.4 3.5 2.5 4.6 4.6 2.3" stroke-width="1.4" />' +
    '<path d="M1.4 8 2.5 9.1 4.6 6.8" stroke-width="1.4" />' +
    '<path d="M1.4 12.5 2.5 13.6 4.6 11.3" stroke-width="1.4" />',
);

/** The block quote as Visual mode actually draws it: the `▎` bar, then text. */
export const QUOTE_SVG =
  '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">' +
  '<g fill="none" stroke="currentColor" stroke-linecap="round">' +
  '<path d="M2.6 3v10" stroke-width="2.2" />' +
  '<g stroke-width="1.6"><path d="M6.6 4.2h7.4" /><path d="M6.6 8h7.4" /><path d="M6.6 11.8h5" /></g>' +
  '</g></svg>';

/** A framed block with chevrons — the fence, not the two mono characters. */
export const CODE_BLOCK_SVG =
  '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">' +
  '<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
  '<rect x="1.4" y="2.6" width="13.2" height="10.8" rx="1.6" />' +
  '<path d="M6.2 6.4 4.4 8l1.8 1.6" /><path d="M9.8 6.4 11.6 8l-1.8 1.6" />' +
  '</g></svg>';

/**
 * Build the toolbar DOM once per tooltip mount; the returned `TooltipView`'s
 * `update` re-derives each button's pressed/disabled state from the selection
 * context. `contextAt` is the caller's state→context derivation (over the
 * injected core hooks).
 */
export const buildToolbarView = (
  view: EditorView,
  buttons: readonly ToolbarEntry[],
  contextAt: (state: EditorState) => SelectionContext,
): TooltipView => {
  const dom = document.createElement('div');
  dom.className = 'au-md-toolbar';
  dom.setAttribute('role', 'toolbar');
  dom.setAttribute('aria-label', 'Formatting');
  // Keep focus in the editor: a toolbar press must not blur the selection
  // (blur would hide the toolbar before the click lands).
  dom.addEventListener('mousedown', (event) => event.preventDefault());

  const controls: { el: HTMLButtonElement; spec: ButtonSpec }[] = [];
  const menus: MenuControl[] = [];
  for (const entry of buttons) {
    if (isMenuSpec(entry)) {
      // A cell that opens onto its own states rather than firing one of them
      // (design 016 · 3). It owns its label, so it isn't in `controls`.
      const control = buildMenuControl(view, entry, contextAt);
      dom.appendChild(control.el);
      menus.push(control);
      continue;
    }
    if (entry === 'separator' || entry === 'group') {
      const sep = document.createElement('span');
      sep.className = entry === 'group' ? 'au-md-toolbar__sep au-md-toolbar__sep--group' : 'au-md-toolbar__sep';
      sep.setAttribute('aria-hidden', 'true');
      dom.appendChild(sep);
      continue;
    }
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'au-md-toolbar__btn';
    el.dataset.cmd = entry.id;
    el.setAttribute('aria-label', entry.label);
    el.title = `${entry.label} (${formatKeyHint(entry.key)})`;
    const glyph = document.createElement('span');
    glyph.className = ['au-md-toolbar__glyph', entry.glyphClass].filter(Boolean).join(' ');
    glyph.setAttribute('aria-hidden', 'true');
    if (entry.svg !== undefined) {
      // audited-sink: entry.svg is a trusted constant SVG literal (link/image glyph), no user input (#763).
      glyph.innerHTML = entry.svg;
    } else {
      glyph.textContent = entry.glyph;
    }
    el.appendChild(glyph);
    el.addEventListener('click', () => {
      entry.command(view);
      view.focus();
    });
    dom.appendChild(el);
    controls.push({ el, spec: entry });
  }

  const refresh = (state: EditorState): void => {
    if (state.selection.main.empty) return; // mid-teardown; the tooltip is going away
    const ctx = contextAt(state);
    for (const { el, spec } of controls) {
      el.setAttribute('aria-pressed', spec.isActive(ctx) ? 'true' : 'false');
      el.disabled = spec.isDisabled?.(ctx) ?? false;
    }
    for (const menu of menus) menu.refresh(ctx);
  };
  refresh(view.state);

  return {
    dom,
    update: (update: ViewUpdate) => {
      if (update.docChanged || update.selectionSet) refresh(update.state);
    },
  };
};
