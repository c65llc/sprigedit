// Follow links from INSIDE the editor (#1982).
//
// The read surface (<Markdown>) already routes `[[wikilink]]` mention-anchor
// clicks to the app, but wiki pages open default-editable (#632), so that path
// never fires in practice — the CM6 editor had no way to follow a link at all.
// This extension adds Cmd/Ctrl+click navigation over the SOURCE buffer:
//
//   - A modified click whose position sits inside a `[[...]]` wikilink fires
//     `onFollowLink(target)` with the inner payload (brackets stripped) — the
//     host resolves it (the wiki's `parseLink` → `select(id)`).
//   - A modified click inside a markdown link `[text](url)` (or on a rendered
//     http(s) anchor inside a Visual/Rich block widget) opens the url —
//     `onOpenUrl` when provided, else `window.open(..., 'noopener,noreferrer')`,
//     matching the read view where external links keep default anchor behavior.
//
// Plain clicks are untouched (they keep placing the caret — this is an editor),
// so navigation is Cmd/Ctrl+click only, the familiar editor idiom. The clicked
// position resolves via `posAtCoords`, with a `posAtDOM` fallback for layouts
// that can't measure (headless test DOMs). Rendered block widgets (Visual/Rich
// inactive blocks) are covered by the anchor path: the shared renderer stamps
// mention anchors with `data-mention`/`data-sigil`, which we read directly.

import { EditorView } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import type { Extension } from '@codemirror/state';

/** How a followed wikilink was asked for. */
export interface LinkFollow {
  /** ⇧⌘/⇧Ctrl-click — the host may open the target in a new tab. */
  readonly newTab: boolean;
}

/** Host hooks for {@link linkClickHandler}. */
export interface LinkClickOptions {
  /**
   * A Cmd/Ctrl+click landed inside a `[[wikilink]]`. `target` is the raw inner
   * payload (no brackets) — e.g. `id|Title` for the wiki's hybrid links. The
   * host owns resolution; an unresolvable target should fail quietly.
   * `follow.newTab` is true when Shift joined the modifier (⇧⌘-click): in an
   * editing surface ⌘-click is already the follow gesture, so Shift is the
   * one left to say "in a new tab" (Wiki 048 · part 3).
   */
  readonly onFollowLink: (target: string, follow?: LinkFollow) => void;
  /**
   * A Cmd/Ctrl+click landed on an http(s) url (a markdown link's target or a
   * rendered external anchor). Default: `window.open(url, '_blank',
   * 'noopener,noreferrer')`.
   */
  readonly onOpenUrl?: (url: string) => void;
}

// A single-line `[[...]]` token: no brackets/newlines inside, so the scan is
// linear (the same inner class the wiki's PAGE_LINK_RE uses). Group 1 is the
// payload without the brackets.
const WIKILINK_RE = /\[\[([^[\]\n]+)\]\]/g;

// An inline markdown link `[text](url)` on one line. `[text]` forbids brackets
// (so the second `[` of a wikilink can't seed a match) and `(url)` stops at the
// first `)` — good enough for click targeting; the parser-grade splice path
// (link-popover) owns exact url boundaries.
const MD_LINK_RE = /\[([^[\]\n]*)\]\(([^)\n]*)\)/g;

/** Only ever auto-open real web urls — never fragments, relatives, or schemes. */
const HTTP_RE = /^https?:\/\//i;

/**
 * The `[[wikilink]]` payload whose token span contains `offset` in `text`
 * (inclusive of both edges), or null. Pure; exported for unit tests.
 */
export const wikilinkAt = (text: string, offset: number): string | null => {
  WIKILINK_RE.lastIndex = 0;
  for (const m of text.matchAll(WIKILINK_RE)) {
    if (m.index > offset) break;
    if (offset <= m.index + m[0].length) return m[1] ?? null;
  }
  return null;
};

/**
 * The markdown-link url whose `[text](url)` span contains `offset` in `text`,
 * or null. Pure; exported for unit tests.
 */
export const markdownLinkUrlAt = (text: string, offset: number): string | null => {
  MD_LINK_RE.lastIndex = 0;
  for (const m of text.matchAll(MD_LINK_RE)) {
    if (m.index > offset) break;
    if (offset <= m.index + m[0].length) return m[2] ?? null;
  }
  return null;
};

const defaultOpenUrl = (url: string): void => {
  window.open(url, '_blank', 'noopener,noreferrer');
};

/** The wiki renderer's group-1 payload keeps the trailing `]]`; normalize it off. */
const stripTrailingBrackets = (payload: string): string => (payload.endsWith(']]') ? payload.slice(0, -2) : payload);

/** `posAtDOM` that answers null instead of throwing on an unmapped node. */
const safePosAtDOM = (view: EditorView, node: Node): number | null => {
  try {
    return view.posAtDOM(node, 0);
    /* v8 ignore next 3 -- defensive: the caller only passes nodes inside view.dom */
  } catch {
    return null;
  }
};

/**
 * The clicked document position. A click on a mention-decorated span
 * (`.cm-au-mention`, the editor's inline sigil mark) resolves from the SPAN —
 * its start is inside the token by construction, which is both exact for
 * "clicked the link" purposes and layout-independent (headless DOMs measure
 * every rect as zero, so coordinate resolution degenerates there). Everything
 * else resolves by measured coordinates.
 */
const posForEvent = (view: EditorView, target: Element | null, event: MouseEvent): number | null => {
  const mentionSpan = target?.closest('.cm-au-mention') ?? null;
  if (mentionSpan !== null && view.dom.contains(mentionSpan)) return safePosAtDOM(view, mentionSpan);
  /* v8 ignore next 5 -- layout-dependent measurement; jsdom's zero rects degenerate here */
  try {
    return view.posAtCoords({ x: event.clientX, y: event.clientY });
  } catch {
    return null;
  }
};

/**
 * Cmd/Ctrl+click link following for the markdown editor (#1982). See the module
 * doc for behavior. `Prec.high` so it sees the mousedown before same-event
 * handlers registered by the mode extensions (e.g. Rich mode's click-to-reveal).
 */
export const linkClickHandler = (opts: LinkClickOptions): Extension =>
  Prec.high(
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || !(event.metaKey || event.ctrlKey)) return false;
        const openUrl = opts.onOpenUrl ?? defaultOpenUrl;
        /* v8 ignore next 2 -- events target elements, never bare text nodes; the guard is for TS */
        const target = event.target instanceof Element ? event.target : null;

        // Rendered anchors first (Visual/Rich inactive-block widgets): the
        // shared renderer's mention anchors carry the payload directly.
        const anchor = target?.closest('a') ?? null;
        if (anchor !== null && view.dom.contains(anchor)) {
          const mention = anchor.dataset.mention;
          if (mention !== undefined && mention !== '' && anchor.dataset.sigil === '[[') {
            event.preventDefault();
            opts.onFollowLink(stripTrailingBrackets(mention), { newTab: event.shiftKey });
            return true;
          }
          const href = anchor.getAttribute('href');
          if (href !== null && HTTP_RE.test(href)) {
            event.preventDefault();
            openUrl(href);
            return true;
          }
        }

        // Source scan: find the enclosing token on the clicked line. Wikilinks
        // and markdown links are single-line by grammar, so one line suffices.
        const pos = posForEvent(view, target, event);
        if (pos === null) return false;
        const line = view.state.doc.lineAt(pos);
        const offset = pos - line.from;
        const wikilink = wikilinkAt(line.text, offset);
        if (wikilink !== null) {
          event.preventDefault();
          opts.onFollowLink(wikilink, { newTab: event.shiftKey });
          return true;
        }
        const url = markdownLinkUrlAt(line.text, offset);
        if (url !== null && HTTP_RE.test(url.trim())) {
          event.preventDefault();
          openUrl(url.trim());
          return true;
        }
        return false;
      },
    }),
  );
