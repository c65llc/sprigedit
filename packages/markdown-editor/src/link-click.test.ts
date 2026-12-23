import { describe, it, expect, vi, afterEach } from 'vitest';
import { EditorView } from '@codemirror/view';
import { installRangeRectStubs } from '@sprigedit/editor/test-preset';
import { linkClickHandler, wikilinkAt, markdownLinkUrlAt, type LinkClickOptions } from './link-click';
import { mentionDecorations, type EditorSigil } from './editor-extensions';

// A real mousedown that this extension does NOT consume falls through to CM's
// own mouse-selection handler, whose measure pass reads text-node rects —
// unimplemented in jsdom and otherwise an unhandled error. File-local stubs
// (vitest isolates per file); real caret behavior is covered by Playwright.
installRangeRectStubs();

describe('wikilinkAt', () => {
  const line = 'see [[abc|Title]] and [[plain]] end';

  it('returns the inner payload when the offset sits inside the token', () => {
    expect(wikilinkAt(line, 4)).toBe('abc|Title'); // on the opening [[
    expect(wikilinkAt(line, 10)).toBe('abc|Title'); // mid-payload
    expect(wikilinkAt(line, 17)).toBe('abc|Title'); // trailing ]] edge (inclusive)
    expect(wikilinkAt(line, 25)).toBe('plain');
  });

  it('returns null outside any token', () => {
    expect(wikilinkAt(line, 0)).toBeNull();
    expect(wikilinkAt(line, 20)).toBeNull(); // the " and " gap
    expect(wikilinkAt(line, line.length)).toBeNull();
    expect(wikilinkAt('no links here', 5)).toBeNull();
  });

  it('ignores unterminated or multi-line-ish brackets', () => {
    expect(wikilinkAt('open [[dangling', 8)).toBeNull();
  });
});

describe('markdownLinkUrlAt', () => {
  const line = 'go [read this](https://example.com/a) now';

  it('returns the url when the offset sits inside the [text](url) span', () => {
    expect(markdownLinkUrlAt(line, 3)).toBe('https://example.com/a'); // on the [
    expect(markdownLinkUrlAt(line, 8)).toBe('https://example.com/a'); // in the text
    expect(markdownLinkUrlAt(line, 20)).toBe('https://example.com/a'); // in the url
  });

  it('returns null outside the span and for plain text', () => {
    expect(markdownLinkUrlAt(line, 0)).toBeNull();
    expect(markdownLinkUrlAt(line, line.length)).toBeNull();
    expect(markdownLinkUrlAt('nothing [bracketed] alone', 10)).toBeNull();
  });

  it('does not treat a wikilink as a markdown link', () => {
    expect(markdownLinkUrlAt('a [[id|Title]] b', 5)).toBeNull();
  });
});

// The wiki-shape sigil (group 1 keeps the trailing `]]`, like PAGE_LINK_RE) so
// the mention decoration exists for the DOM-fallback click path to land on.
const pageLink: EditorSigil = { sigil: '[[', pattern: /\[\[([^[\]\n]+\]\])/g };

const views: EditorView[] = [];

const build = (doc: string, opts: LinkClickOptions): { view: EditorView } => {
  const view = new EditorView({
    doc,
    parent: document.body,
    extensions: [mentionDecorations([pageLink]), linkClickHandler(opts)],
  });
  views.push(view);
  return { view };
};

const mousedown = (target: Element, init: MouseEventInit = {}): boolean =>
  target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...init }));

afterEach(() => {
  // Destroy before clearing the DOM so CM's pending measure cycle (scheduled
  // via rAF) never runs against jsdom's rect-less Ranges.
  for (const view of views.splice(0)) view.destroy();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('linkClickHandler (#1982)', () => {
  it('Cmd+click inside a [[wikilink]] fires onFollowLink with the inner payload', () => {
    const onFollowLink = vi.fn();
    const { view } = build('see [[abc|Title]] end', { onFollowLink });
    const token = view.dom.querySelector('.cm-au-mention[data-sigil="[["]');
    expect(token).not.toBeNull();
    const notCancelled = mousedown(token as Element, { metaKey: true });
    expect(onFollowLink).toHaveBeenCalledWith('abc|Title', { newTab: false });
    expect(notCancelled).toBe(false); // preventDefault — the caret must not move
  });

  it('Ctrl+click works too (Windows/Linux modifier)', () => {
    const onFollowLink = vi.fn();
    const { view } = build('see [[abc|Title]] end', { onFollowLink });
    const token = view.dom.querySelector('.cm-au-mention[data-sigil="[["]');
    mousedown(token as Element, { ctrlKey: true });
    expect(onFollowLink).toHaveBeenCalledWith('abc|Title', { newTab: false });
  });

  it('Shift joining the modifier marks the follow as a new tab (Wiki 048 · part 3)', () => {
    const onFollowLink = vi.fn();
    const { view } = build('see [[abc|Title]] end', { onFollowLink });
    const token = view.dom.querySelector('.cm-au-mention[data-sigil="[["]');
    mousedown(token as Element, { metaKey: true, shiftKey: true });
    expect(onFollowLink).toHaveBeenCalledWith('abc|Title', { newTab: true });
  });

  it('a PLAIN click inside a wikilink does not fire (clicks place the caret)', () => {
    const onFollowLink = vi.fn();
    const { view } = build('see [[abc|Title]] end', { onFollowLink });
    const token = view.dom.querySelector('.cm-au-mention[data-sigil="[["]');
    mousedown(token as Element);
    expect(onFollowLink).not.toHaveBeenCalled();
  });

  it('Cmd+click in plain text does not fire', () => {
    const onFollowLink = vi.fn();
    const { view } = build('just words, no links', { onFollowLink });
    const line = view.dom.querySelector('.cm-line');
    mousedown(line as Element, { metaKey: true });
    expect(onFollowLink).not.toHaveBeenCalled();
  });

  it('Cmd+click on a markdown link opens its http(s) url via onOpenUrl', () => {
    const onFollowLink = vi.fn();
    const onOpenUrl = vi.fn();
    // The link opens the line, so the DOM-fallback position (line start) sits
    // inside the [text](url) span.
    const { view } = build('[read this](https://example.com/a) after', { onFollowLink, onOpenUrl });
    const line = view.dom.querySelector('.cm-line');
    mousedown(line as Element, { metaKey: true });
    expect(onOpenUrl).toHaveBeenCalledWith('https://example.com/a');
    expect(onFollowLink).not.toHaveBeenCalled();
  });

  it('defaults to window.open with noopener for urls', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { view } = build('[read this](https://example.com/a) after', { onFollowLink: vi.fn() });
    const line = view.dom.querySelector('.cm-line');
    mousedown(line as Element, { metaKey: true });
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer');
  });

  it('never opens a non-http(s) markdown link target', () => {
    const onOpenUrl = vi.fn();
    const { view } = build('[in-app](#page/abc) after', { onFollowLink: vi.fn(), onOpenUrl });
    const line = view.dom.querySelector('.cm-line');
    mousedown(line as Element, { metaKey: true });
    expect(onOpenUrl).not.toHaveBeenCalled();
  });

  it('follows a rendered mention anchor (the Visual/Rich block-widget path)', () => {
    const onFollowLink = vi.fn();
    const { view } = build('body', { onFollowLink });
    // Simulate a rendered inactive-block widget: the shared renderer stamps
    // mention anchors with data-mention (group-1 payload, trailing ]] kept).
    const anchor = document.createElement('a');
    anchor.setAttribute('href', '#page/abc');
    anchor.dataset.mention = 'abc|Title]]';
    anchor.dataset.sigil = '[[';
    anchor.textContent = 'Title';
    view.contentDOM.appendChild(anchor);
    mousedown(anchor, { metaKey: true });
    expect(onFollowLink).toHaveBeenCalledWith('abc|Title', { newTab: false }); // normalized: no ]]
  });

  it('ignores non-primary buttons (right/middle click)', () => {
    const onFollowLink = vi.fn();
    const { view } = build('see [[abc|Title]] end', { onFollowLink });
    const token = view.dom.querySelector('.cm-au-mention[data-sigil="[["]');
    mousedown(token as Element, { metaKey: true, button: 2 });
    expect(onFollowLink).not.toHaveBeenCalled();
  });

  it('does not follow a rendered HASHTAG mention anchor (wrong sigil)', () => {
    const onFollowLink = vi.fn();
    const onOpenUrl = vi.fn();
    const { view } = build('body', { onFollowLink, onOpenUrl });
    const anchor = document.createElement('a');
    anchor.setAttribute('href', '#tag/home');
    anchor.dataset.mention = 'home';
    anchor.dataset.sigil = '#';
    anchor.textContent = '#home';
    view.contentDOM.appendChild(anchor);
    mousedown(anchor, { metaKey: true });
    expect(onFollowLink).not.toHaveBeenCalled();
    expect(onOpenUrl).not.toHaveBeenCalled(); // fragment href is never auto-opened
  });

  it('ignores a rendered anchor with no href and no mention payload', () => {
    const onFollowLink = vi.fn();
    const onOpenUrl = vi.fn();
    const { view } = build('body', { onFollowLink, onOpenUrl });
    const anchor = document.createElement('a');
    anchor.dataset.mention = '';
    anchor.textContent = 'inert';
    view.contentDOM.appendChild(anchor);
    mousedown(anchor, { metaKey: true });
    expect(onFollowLink).not.toHaveBeenCalled();
    expect(onOpenUrl).not.toHaveBeenCalled();
  });

  it('passes a mention payload without trailing brackets through unchanged', () => {
    const onFollowLink = vi.fn();
    const { view } = build('body', { onFollowLink });
    const anchor = document.createElement('a');
    anchor.setAttribute('href', '#page/abc');
    anchor.dataset.mention = 'abc|Title'; // already bracket-free
    anchor.dataset.sigil = '[[';
    anchor.textContent = 'Title';
    view.contentDOM.appendChild(anchor);
    mousedown(anchor, { metaKey: true });
    expect(onFollowLink).toHaveBeenCalledWith('abc|Title', { newTab: false });
  });

  it('opens a rendered external anchor with the url handler', () => {
    const onOpenUrl = vi.fn();
    const { view } = build('body', { onFollowLink: vi.fn(), onOpenUrl });
    const anchor = document.createElement('a');
    anchor.setAttribute('href', 'https://example.com/x');
    anchor.textContent = 'ext';
    view.contentDOM.appendChild(anchor);
    mousedown(anchor, { metaKey: true });
    expect(onOpenUrl).toHaveBeenCalledWith('https://example.com/x');
  });
});
