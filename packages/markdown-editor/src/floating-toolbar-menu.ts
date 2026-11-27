// The toolbar's menu cell (design 016 · 3) — heading, and nothing else so far.
//
// Heading is the only command on the bar with more than two states. `H1 H2 H3`
// spent three cells answering a six-valued question, got it wrong for half the
// values, and still had to light one of them up to say where you were. One cell
// that reads its level and opens onto all six is smaller, more honest, and puts
// 4–6 somewhere a reader can find them.
//
// The menu is the FENCE PICKER'S OWN GRAMMAR, deliberately: fixed to the body
// rather than beside the button, positioned from the button's rect, --surface-raised
// on an 8px radius, the accent checkmark in a 1.35rem gutter. One menu pattern
// in this app, not two. Fixed-to-the-body is not a style choice — a menu parented
// inside the tooltip would be clipped by it, the same trap the fence picker
// documents.
import type { EditorView } from '@codemirror/view';
import type { EditorState } from '@codemirror/state';
import { formatKeyHint } from './floating-toolbar-positioning';
import type { MenuItemSpec, MenuSpec, SelectionContext } from './floating-toolbar-types';

/** The live menu, so opening one closes the other. */
let closeOpenMenu: (() => void) | null = null;

/** One toolbar menu cell: the button, its popup, and the state it re-derives. */
export interface MenuControl {
  readonly el: HTMLButtonElement;
  readonly spec: MenuSpec;
  /** Re-derive the label + pressed/disabled state from the selection. */
  readonly refresh: (ctx: SelectionContext) => void;
}

const buildRow = (doc: Document, item: MenuItemSpec, checked: boolean, choose: () => void): HTMLElement => {
  const row = doc.createElement('button');
  row.type = 'button';
  row.className = 'au-md-toolbar__menu-item';
  row.dataset.level = String(item.level);
  row.setAttribute('role', 'menuitemradio');
  row.setAttribute('aria-checked', checked ? 'true' : 'false');

  // Each row is set in the face and size that level actually renders at —
  // Crimson Pro from --fs-title down three points a level, floored at body. You
  // are picking a look, not a number, which is what a writer is doing when they
  // reach for this at all.
  const label = doc.createElement('span');
  label.className = 'au-md-toolbar__menu-label';
  label.textContent = item.label;
  row.appendChild(label);

  // The shortcut rides the row it belongs to, so the menu teaches its own way
  // out of existing: the bar is where you go when you don't know the shortcut.
  const hint = doc.createElement('span');
  hint.className = 'au-md-toolbar__menu-key';
  hint.textContent = formatKeyHint(item.key);
  row.appendChild(hint);

  row.addEventListener('click', choose);
  return row;
};

/**
 * Build a menu cell for `spec`, dispatching into `view`. The returned control's
 * `refresh` is called by the toolbar on every selection change.
 */
export const buildMenuControl = (
  view: EditorView,
  spec: MenuSpec,
  contextAt: (state: EditorState) => SelectionContext,
): MenuControl => {
  const doc = view.dom.ownerDocument;
  const el = doc.createElement('button');
  el.type = 'button';
  el.className = 'au-md-toolbar__btn';
  el.dataset.cmd = spec.id;
  el.setAttribute('aria-haspopup', 'menu');
  el.setAttribute('aria-expanded', 'false');
  el.setAttribute('aria-label', spec.label);
  el.title = spec.label;

  const glyph = doc.createElement('span');
  glyph.className = 'au-md-toolbar__glyph';
  glyph.setAttribute('aria-hidden', 'true');
  el.appendChild(glyph);

  let menu: HTMLElement | null = null;
  let teardown: (() => void) | null = null;

  const close = (): void => {
    teardown?.();
    teardown = null;
    menu?.remove();
    menu = null;
    el.setAttribute('aria-expanded', 'false');
    if (closeOpenMenu === close) closeOpenMenu = null;
  };

  const open = (): void => {
    closeOpenMenu?.();
    const ctx = contextAt(view.state);
    menu = doc.createElement('div');
    menu.className = 'au-md-toolbar__menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', spec.label);

    let previousLevel: number | null = null;
    for (const item of spec.items) {
      // The one rule in the sheet: body text is a different KIND of answer from
      // a heading level, so it sits above the specimens rather than among them.
      if (previousLevel === 0 && item.level > 0) {
        const rule = doc.createElement('span');
        rule.className = 'au-md-toolbar__menu-sep';
        rule.setAttribute('aria-hidden', 'true');
        menu.appendChild(rule);
      }
      previousLevel = item.level;
      menu.appendChild(
        buildRow(doc, item, item.isChecked(ctx), () => {
          close();
          item.command(view);
          view.focus();
        }),
      );
    }

    // Keep focus in the editor, exactly as the toolbar root does. The menu is
    // on the BODY — it has to be, or the bar would clip it — so a press in it
    // is a press OUTSIDE the editor, and without this it blurs the selection:
    // the bar hides, and the command fires against a selection that has just
    // collapsed. The web e2e caught this; a jsdom unit test could not, because
    // there is no focus there to lose.
    menu.addEventListener('mousedown', (event) => event.preventDefault());

    menu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
      el.focus();
    });

    // ⚠️ Fixed, and on the BODY. The toolbar is a CodeMirror tooltip with its
    // own stacking context and its own clipping; a menu parented inside it is
    // cut to the bar's own 32px. Anything that has to overflow the bar has to
    // leave it entirely — the same trap `fence-chrome` documents.
    const rect = el.getBoundingClientRect();
    menu.style.left = `${Math.round(rect.left)}px`;
    menu.style.top = `${Math.round(rect.bottom + 4)}px`;
    el.setAttribute('aria-expanded', 'true');
    doc.body.appendChild(menu);

    // Fixed positioning does not follow a scroller, and this menu is a
    // momentary choice, not a panel — close rather than chase.
    const onScroll = (): void => close();
    doc.addEventListener('scroll', onScroll, true);

    // A press inside the menu is a choice, and a press on the CELL is the
    // toggle — neither is a dismissal. Leaving the cell out of this was the
    // hazard the old `setTimeout` was hiding: with the handler registered, a
    // second press closed the menu here and the cell's own handler immediately
    // reopened it, so the menu could never be shut by pressing the thing that
    // opened it.
    const dismiss = (event: Event): void => {
      if (!(event.target instanceof Node)) {
        close();
        return;
      }
      if (menu?.contains(event.target) === true || el.contains(event.target)) return;
      close();
    };

    teardown = (): void => {
      doc.removeEventListener('scroll', onScroll, true);
      doc.removeEventListener('mousedown', dismiss, true);
    };
    closeOpenMenu = close;
    // Registered NOW, not on a timeout. A deferred registration can land after
    // `close()` has already run — `refresh()` closes this menu synchronously
    // the moment the cell goes inert inside a fence — and then `teardown` has
    // been and gone, leaving a document-level handler alive forever.
    //
    // The press that opened the menu cannot be the press that closes it anyway:
    // this listener captures, `document` is the first node in the capture path,
    // and that phase completed before the cell's own handler ran.
    doc.addEventListener('mousedown', dismiss, true);
  };

  // Act on mousedown and swallow it: the bar sits over a live selection, and
  // letting the press through would collapse it out from under the command.
  el.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (menu === null) open();
    else close();
  });
  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    if (menu === null) open();
    else close();
  });

  const refresh = (ctx: SelectionContext): void => {
    // The label doubles as the state readout — `H` on the muted ramp in body
    // text, the level itself on the solid accent fill every other pressed
    // button on this bar wears. Three buttons could never say H5.
    glyph.textContent = spec.glyph(ctx);
    el.setAttribute('aria-pressed', spec.isActive(ctx) ? 'true' : 'false');
    const disabled = spec.isDisabled?.(ctx) ?? false;
    el.disabled = disabled;
    // A cell that goes inert with its menu open would strand the popup.
    if (disabled && menu !== null) close();
  };

  return { el, spec, refresh };
};
