// A code block's own chrome (design 015 · 2): the language picker and the
// delete control, built once and mounted on both fence surfaces.
//
// The two surfaces are genuinely different shapes, which is why the controls
// live here rather than in either one:
//
//   - the INACTIVE fence is a rendered block widget, so its chrome hangs off
//     the `.au-md-fence__head` that `code-highlight.ts` already builds;
//   - the ACTIVE fence (Visual mode, caret inside) is live source with its
//     delimiter lines concealed, so its chrome is a widget substituted for the
//     opening delimiter — `FenceHeadWidget` in rich-mode.
//
// Both hand the same `FenceChromeHost` in, and the host is what makes the read
// view safe: `<Markdown>` renders code blocks too, and passes no host at all, so
// a page that is not an editor cannot grow an editing control. Absence of a
// capability, not a boolean asking a component to behave.

import { FENCE_LANGUAGE_CHOICES, isOfferedLanguage } from './fence-source';

/** What the chrome needs from whichever surface mounted it. */
export interface FenceChromeHost {
  /** Rewrite this block's info string. `''` clears it (plain text). */
  readonly setLanguage: (dom: HTMLElement, info: string) => void;
  /** Remove this whole block from the document, delimiters included. */
  readonly deleteBlock: (dom: HTMLElement) => void;
}

/** A downward caret, marking the language label as a control rather than a tag. */
const CARET_SVG =
  '<svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">' +
  '<path d="M1.5 3 4 5.5 6.5 3" fill="none" stroke="currentColor" stroke-width="1.4" ' +
  'stroke-linecap="round" stroke-linejoin="round" /></svg>';

/** A trash glyph in the shared 16-unit stroke family. */
const TRASH_SVG =
  '<svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">' +
  '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M2.5 4.5h11" /><path d="M6.5 4.5V3a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 .5.5v1.5" />' +
  '<path d="M4 4.5 4.6 13a.5.5 0 0 0 .5.5h5.8a.5.5 0 0 0 .5-.5L12 4.5" />' +
  '<path d="M6.6 7v4" /><path d="M9.4 7v4" />' +
  '</g></svg>';

/** The word shown for an info string — the author's own when we don't offer it. */
export const languageLabel = (info: string): string => {
  const value = info.trim();
  if (value === '') return 'Plain text';
  const offered = FENCE_LANGUAGE_CHOICES.find((c) => c.value === value.toLowerCase());
  return offered?.label ?? value;
};

/** Close the open picker, if any. One at a time, document-wide. */
let closeOpenMenu: (() => void) | null = null;

/**
 * Build the language picker button. The menu is a `role="menu"` of the offered
 * choices plus a free-text field, because an info string IS free text — the
 * picker must not be able to say less than the document can.
 */
const buildLanguageControl = (root: HTMLElement, info: string, host: FenceChromeHost): HTMLElement => {
  const doc = root.ownerDocument;
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'au-md-fence__pick';
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-label', `Language: ${languageLabel(info)}`);

  const word = doc.createElement('span');
  word.className = 'au-md-fence__pick-word';
  word.textContent = languageLabel(info);
  button.appendChild(word);
  const caret = doc.createElement('span');
  caret.className = 'au-md-fence__pick-caret';
  // audited-sink: a trusted constant SVG literal, no user input (#763).
  caret.innerHTML = CARET_SVG;
  button.appendChild(caret);

  let menu: HTMLElement | null = null;
  let teardown: (() => void) | null = null;

  const close = (): void => {
    teardown?.();
    teardown = null;
    menu?.remove();
    menu = null;
    button.setAttribute('aria-expanded', 'false');
    if (closeOpenMenu === close) closeOpenMenu = null;
  };

  const choose = (value: string): void => {
    close();
    host.setLanguage(root, value);
  };

  const open = (): void => {
    closeOpenMenu?.();
    menu = doc.createElement('div');
    menu.className = 'au-md-fence__menu';
    menu.setAttribute('role', 'menu');

    const current = info.trim().toLowerCase();
    for (const choice of FENCE_LANGUAGE_CHOICES) {
      const item = doc.createElement('button');
      item.type = 'button';
      item.className = 'au-md-fence__menu-item';
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', choice.value === current ? 'true' : 'false');
      item.textContent = choice.label;
      item.addEventListener('click', () => choose(choice.value));
      menu.appendChild(item);
    }

    // The escape hatch, and the reason the picker can't be a plain list: a fence
    // may say `diff`, `nginx`, `objective-c++`. When it does, the field arrives
    // carrying that word rather than empty — the author's language is the
    // starting point for editing it, not something to retype from memory.
    const other = doc.createElement('div');
    other.className = 'au-md-fence__menu-other';
    const field = doc.createElement('input');
    field.type = 'text';
    field.className = 'au-md-fence__menu-field';
    field.placeholder = 'Other…';
    field.setAttribute('aria-label', 'Language');
    field.value = isOfferedLanguage(info) ? '' : info.trim();
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        choose(field.value);
      }
    });
    other.appendChild(field);
    menu.appendChild(other);

    menu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
      button.focus();
    });

    // ⚠️ The menu is `position: fixed` and lives on the BODY, not beside the
    // button. `.au-md-fence` sets `overflow: hidden` — it has to, to clip the
    // Scrollblock fades to its rounded corners — so a menu positioned inside
    // the head is clipped to the head's own 28px. Anything that must overflow a
    // fence has to leave the fence's stacking context entirely.
    const rect = button.getBoundingClientRect();
    menu.style.left = `${Math.round(rect.left)}px`;
    menu.style.top = `${Math.round(rect.bottom + 2)}px`;
    button.setAttribute('aria-expanded', 'true');
    doc.body.appendChild(menu);

    // Fixed positioning does not follow a scroller, so a menu left open while
    // the page moves would sit over unrelated content. Close instead of
    // chasing: the picker is a momentary choice, not a panel.
    const onScroll = (): void => close();
    doc.addEventListener('scroll', onScroll, true);

    // A press inside the menu is a choice, and a press on the BUTTON is the
    // toggle — neither is a dismissal. Leaving the button out of this was the
    // hazard the old `setTimeout` was hiding: with the handler registered, a
    // second press closed the menu here and the button's own handler
    // immediately reopened it.
    const dismiss = (event: Event): void => {
      if (!(event.target instanceof Node)) {
        close();
        return;
      }
      if (menu?.contains(event.target) === true || button.contains(event.target)) return;
      close();
    };

    teardown = (): void => {
      doc.removeEventListener('scroll', onScroll, true);
      doc.removeEventListener('mousedown', dismiss, true);
    };
    closeOpenMenu = close;
    // Registered NOW, not on a timeout: a deferred registration can land after
    // `close()` has already run, and then `teardown` has been and gone, leaving
    // a document-level handler alive forever. The press that opened the menu
    // cannot close it anyway — this listener captures, `document` is the first
    // node in the capture path, and that phase completed before the button's
    // own handler ran.
    doc.addEventListener('mousedown', dismiss, true);
  };

  // Act on mousedown and swallow it: on the ACTIVE fence this chrome sits over
  // live source, and letting the press through would move the caret — which
  // re-projects the block and tears the menu down in the same frame. (The same
  // failure the task-list checkbox documents.)
  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (menu === null) open();
    else close();
  });
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    if (menu === null) open();
    else close();
  });

  return button;
};

/** Build the delete control — the whole block, delimiters included. */
const buildDeleteControl = (root: HTMLElement, host: FenceChromeHost): HTMLElement => {
  const doc = root.ownerDocument;
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'au-md-fence__delete';
  button.setAttribute('aria-label', 'Delete code block');
  button.title = 'Delete code block';
  // audited-sink: a trusted constant SVG literal, no user input (#763).
  button.innerHTML = TRASH_SVG;
  const run = (): void => {
    closeOpenMenu?.();
    host.deleteBlock(root);
  };
  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    run();
  });
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    run();
  });
  return button;
};

/**
 * Mount the editing controls into a fence head.
 *
 * `root` is the element the host resolves back to a document range — the
 * `<figure>` for a rendered block, the head widget itself for an active fence.
 * No host, no controls: that is how the read-only `<Markdown>` view stays a
 * read-only view.
 */
export const mountFenceControls = (head: HTMLElement, root: HTMLElement, info: string, host: FenceChromeHost): void => {
  head.classList.add('au-md-fence__head--editable');
  head.prepend(buildLanguageControl(root, info, host));
  head.appendChild(buildDeleteControl(root, host));
};
