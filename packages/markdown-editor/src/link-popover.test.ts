import { describe, it, expect, vi, afterEach } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { richMode } from './rich-mode';
import { formatCommands } from './floating-toolbar-dispatch';
import { findLinkAtCaret } from './link-popover';
import type { RichRun, RichRunClass, RichBlockProjection } from './rich-mode';
import type { VisualBlock } from './visual-mode';
import type { SelectionContext } from './floating-toolbar-types';

// Deterministic blank-line segmenter (the same one the rich-mode suite injects).
const blockSegment = (source: string): VisualBlock[] => {
  const blocks: VisualBlock[] = [];
  let offset = 0;
  for (const chunk of source.split('\n\n')) {
    if (chunk.trim().length > 0) blocks.push({ start: offset, end: offset + chunk.length });
    offset += chunk.length + 2;
  }
  return blocks;
};

const run = (start: number, end: number, kind: RichRun['kind'], cls: RichRunClass): RichRun => ({
  start,
  end,
  kind,
  class: cls,
});

// A hand-authored projection for `see [GH](http://x) now` mirroring the core's
// rich_projection: `[` concealed / `GH` linkText / `](` concealed / url
// concealed / `)` concealed (the url collapses to class `plain` in the
// projection, exactly as the core reports it).
//   0         1         2
//   0123456789012345678901
//   see [GH](http://x) now
const LINK_BLOCK = 'see [GH](http://x) now';
const LINK_PROJECTION: RichBlockProjection = {
  text: 'see GH now',
  affordance: 'none',
  runs: [
    run(0, 4, 'copied', 'plain'), // "see "
    run(4, 5, 'concealed', 'plain'), // "["
    run(5, 7, 'copied', 'linkText'), // "GH"
    run(7, 9, 'concealed', 'plain'), // "]("
    run(9, 17, 'concealed', 'plain'), // "http://x"
    run(17, 18, 'concealed', 'plain'), // ")"
    run(18, 22, 'copied', 'plain'), // " now"
  ],
};

const fakeProjection = (source: string): RichBlockProjection =>
  source === LINK_BLOCK
    ? LINK_PROJECTION
    : { text: source, affordance: 'none', runs: [run(0, source.length, 'copied', 'plain')] };

describe('findLinkAtCaret — locate the link + url source range from the projection', () => {
  it('finds the link when the caret is inside the visible link text', () => {
    // Caret at 6 = between "G" and "H".
    const link = findLinkAtCaret(LINK_PROJECTION, 0, LINK_BLOCK, 6);
    expect(link).not.toBeNull();
    expect(link?.textStart).toBe(4 + 1); // after "["
    expect(link?.textEnd).toBe(7); // before "]("
    expect(link?.url).toBe('http://x');
    // The url source range slices exactly the url, no brackets.
    expect(LINK_BLOCK.slice(link!.urlStart, link!.urlEnd)).toBe('http://x');
  });

  it('treats the link-text edges as inside (boundary caret still resolves the link)', () => {
    expect(findLinkAtCaret(LINK_PROJECTION, 0, LINK_BLOCK, 5)?.url).toBe('http://x'); // textStart
    expect(findLinkAtCaret(LINK_PROJECTION, 0, LINK_BLOCK, 7)?.url).toBe('http://x'); // textEnd
  });

  it('returns null when the caret is in surrounding prose, not the link text', () => {
    expect(findLinkAtCaret(LINK_PROJECTION, 0, LINK_BLOCK, 1)).toBeNull(); // in "see "
    expect(findLinkAtCaret(LINK_PROJECTION, 0, LINK_BLOCK, 20)).toBeNull(); // in " now"
  });

  it('rebases the url range by the block start offset', () => {
    const link = findLinkAtCaret(LINK_PROJECTION, 100, LINK_BLOCK, 106);
    expect(link?.urlStart).toBe(100 + 9);
    expect(link?.urlEnd).toBe(100 + 17);
  });

  it('returns null when no `](` follows the link text (a malformed/non-inline link)', () => {
    const bad: RichBlockProjection = { text: 'x', affordance: 'none', runs: [run(0, 1, 'copied', 'linkText')] };
    expect(findLinkAtCaret(bad, 0, 'x', 0)).toBeNull();
  });

  it('returns null when the closing paren is missing', () => {
    const src = '[t](unclosed';
    const proj: RichBlockProjection = {
      text: 't',
      affordance: 'none',
      runs: [
        run(0, 1, 'concealed', 'plain'),
        run(1, 2, 'copied', 'linkText'),
        run(2, 4, 'concealed', 'plain'),
        run(4, 12, 'concealed', 'plain'),
      ],
    };
    expect(findLinkAtCaret(proj, 0, src, 1)).toBeNull();
  });

  it('handles an empty url `[t]()` (range collapses, url is the empty string)', () => {
    const src = '[t]()';
    const proj: RichBlockProjection = {
      text: 't',
      affordance: 'none',
      runs: [
        run(0, 1, 'concealed', 'plain'),
        run(1, 2, 'copied', 'linkText'),
        run(2, 4, 'concealed', 'plain'),
        run(4, 5, 'concealed', 'plain'),
      ],
    };
    const link = findLinkAtCaret(proj, 0, src, 1);
    expect(link?.url).toBe('');
    expect(link?.urlStart).toBe(4);
    expect(link?.urlEnd).toBe(4);
  });

  it('keeps a url that legitimately contains `)` — derives the end from the run boundary, not the first paren', () => {
    // `[t](http://x(y)z)` — the url is `http://x(y)z`; a naive `indexOf(')')`
    // would truncate at the inner paren and corrupt the splice. The parser
    // emits one `LinkUrl` run [4,16) for the whole url, which we honour.
    //   0         1
    //   0123456789012345 6
    //   [t](http://x(y)z)
    const src = '[t](http://x(y)z)';
    const proj: RichBlockProjection = {
      text: 't',
      affordance: 'none',
      runs: [
        run(0, 1, 'concealed', 'plain'),
        run(1, 2, 'copied', 'linkText'),
        run(2, 4, 'concealed', 'plain'), // "]("
        run(4, 16, 'concealed', 'plain'), // "http://x(y)z"
        run(16, 17, 'concealed', 'plain'), // ")"
      ],
    };
    const link = findLinkAtCaret(proj, 0, src, 1);
    expect(link?.url).toBe('http://x(y)z');
    expect(src.slice(link!.urlStart, link!.urlEnd)).toBe('http://x(y)z');
  });
});

// --- Live editor: the popover open / commit / cancel flow in rich mode ---

const mount = (doc: string, selection?: number) => {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      ...(selection !== undefined ? { selection: { anchor: selection } } : {}),
      extensions: [
        richMode({
          segment: vi.fn(blockSegment),
          renderBlock: (s) => `<p>${s}</p>`,
          richProjection: vi.fn(fakeProjection),
        }),
      ],
    }),
    parent: document.body,
  });
  return view;
};

const popoverInput = (): HTMLInputElement | null =>
  document.body.querySelector<HTMLInputElement>('.au-md-linkpop__input');

afterEach(() => {
  document.body.innerHTML = '';
});

describe('linkPopover — auto-open on caret-in-link', () => {
  it('opens the popover, prefilled with the url, when the caret enters the link text', () => {
    const view = mount(LINK_BLOCK);
    // Move the caret into "GH".
    view.dispatch({ selection: { anchor: 6 } });
    const input = popoverInput();
    expect(input).not.toBeNull();
    expect(input?.value).toBe('http://x');
    view.destroy();
  });

  it('does not open when the caret is outside any link', () => {
    const view = mount(LINK_BLOCK);
    view.dispatch({ selection: { anchor: 1 } }); // in "see "
    expect(popoverInput()).toBeNull();
    view.destroy();
  });

  it('does not open for a non-empty selection (the user is selecting, not editing)', () => {
    const view = mount(LINK_BLOCK);
    view.dispatch({ selection: { anchor: 5, head: 7 } }); // selecting "GH"
    expect(popoverInput()).toBeNull();
    view.destroy();
  });

  it('does not open inside a code fence (not a seamless inline-link block)', () => {
    // A fenced block whose body happens to contain link-like syntax.
    const view = mount('```\n[GH](http://x)\n```');
    view.dispatch({ selection: { anchor: 6 } }); // inside the fence body
    expect(popoverInput()).toBeNull();
    view.destroy();
  });

  it('does not open in an image-only block', () => {
    const view = mount('![alt](http://img)');
    view.dispatch({ selection: { anchor: 3 } });
    expect(popoverInput()).toBeNull();
    view.destroy();
  });

  it('does not open when the caret is in no block (e.g. a trailing blank line)', () => {
    const view = mount('para\n\n');
    view.dispatch({ selection: { anchor: 6 } }); // past the only block
    expect(popoverInput()).toBeNull();
    view.destroy();
  });

  it('auto-closes when the caret moves out of the open link', () => {
    const view = mount(LINK_BLOCK);
    view.dispatch({ selection: { anchor: 6 } }); // open
    expect(popoverInput()).not.toBeNull();
    view.dispatch({ selection: { anchor: 1 } }); // move into "see " → close
    expect(popoverInput()).toBeNull();
    view.destroy();
  });

  it('stays open while the caret moves within the same link text', () => {
    const view = mount(LINK_BLOCK);
    view.dispatch({ selection: { anchor: 5 } }); // open at link start
    expect(popoverInput()).not.toBeNull();
    view.dispatch({ selection: { anchor: 7 } }); // still in "GH" extent
    expect(popoverInput()).not.toBeNull();
    view.destroy();
  });
});

describe('linkPopover — commit splices only the url (byte-exact)', () => {
  it('Enter commits the new url over the url range, leaving text + brackets intact', () => {
    const view = mount(LINK_BLOCK);
    view.dispatch({ selection: { anchor: 6 } });
    const input = popoverInput()!;
    input.value = 'https://new.example';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(view.state.doc.toString()).toBe('see [GH](https://new.example) now');
    view.destroy();
  });

  it('an empty url commit leaves `()` (a valid empty-target link), text untouched', () => {
    const view = mount(LINK_BLOCK);
    view.dispatch({ selection: { anchor: 6 } });
    const input = popoverInput()!;
    input.value = '';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(view.state.doc.toString()).toBe('see [GH]() now');
    view.destroy();
  });

  it('committing the SAME url dispatches no document change (exact-preservation)', () => {
    const view = mount(LINK_BLOCK);
    view.dispatch({ selection: { anchor: 6 } });
    const before = view.state.doc.toString();
    const input = popoverInput()!;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(view.state.doc.toString()).toBe(before);
    view.destroy();
  });

  it('blur commits the edited url too', () => {
    const view = mount(LINK_BLOCK);
    view.dispatch({ selection: { anchor: 6 } });
    const input = popoverInput()!;
    input.value = 'https://blur.example';
    input.dispatchEvent(new Event('blur'));
    expect(view.state.doc.toString()).toBe('see [GH](https://blur.example) now');
    view.destroy();
  });
});

describe('linkPopover — focus model', () => {
  it('a mousedown on the popover chrome (not the input) is prevented (keeps the editor selection)', () => {
    const view = mount(LINK_BLOCK);
    view.dispatch({ selection: { anchor: 6 } });
    const root = document.body.querySelector<HTMLElement>('.au-md-linkpop')!;
    const onChrome = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    root.dispatchEvent(onChrome);
    expect(onChrome.defaultPrevented).toBe(true);
    view.destroy();
  });

  it('a mousedown on the input itself is NOT prevented (so the field can take focus/caret)', () => {
    const view = mount(LINK_BLOCK);
    view.dispatch({ selection: { anchor: 6 } });
    const input = popoverInput()!;
    const onInput = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    input.dispatchEvent(onInput);
    expect(onInput.defaultPrevented).toBe(false);
    view.destroy();
  });

  it('a mousedown on the label is NOT prevented (so the label→input focus behavior works)', () => {
    const view = mount(LINK_BLOCK);
    view.dispatch({ selection: { anchor: 6 } });
    const label = document.body.querySelector<HTMLLabelElement>('.au-md-linkpop__label')!;
    const onLabel = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    label.dispatchEvent(onLabel);
    expect(onLabel.defaultPrevented).toBe(false);
    view.destroy();
  });
});

describe('linkPopover — Esc cancels', () => {
  it('Esc closes the popover and leaves the source unchanged', () => {
    const view = mount(LINK_BLOCK);
    view.dispatch({ selection: { anchor: 6 } });
    const input = popoverInput()!;
    input.value = 'https://discarded.example';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(popoverInput()).toBeNull(); // closed
    expect(view.state.doc.toString()).toBe(LINK_BLOCK); // unchanged
    view.destroy();
  });
});

describe('linkPopover — ⌘K inside a link opens it (the toolbar request path)', () => {
  // A fake toolbar core reporting `inLink: true` so the link command takes the
  // popover branch; the rest of the context is inert.
  const inLinkContext = (): SelectionContext => ({
    bold: false,
    italic: false,
    strike: false,
    highlight: false,
    inlineCode: false,
    inLink: true,
    headingLevel: 0,
    inBlockQuote: false,
    inCodeFence: false,
    listKind: 'none',
  });

  const linkCommand = formatCommands({
    selectionContext: inLinkContext,
    toggleInline: () => ({ newSource: '', selection: { start: 0, end: 0 } }),
    toggleBlock: () => ({ newSource: '', selection: { start: 0, end: 0 } }),
    // Never reached here: this suite only exercises the in-link → popover route,
    // which short-circuits before any template splice (#1018).
    insertTemplate: (source, range, _template) => ({ newSource: source, selection: range }),
  }).link;

  it('the Link command (⌘K), inside a link, dispatches a request that opens the popover prefilled', () => {
    const view = mount(LINK_BLOCK, 6); // caret in "GH"
    // Initial selection doesn't fire the auto-open listener (no selectionSet
    // transaction), so the popover starts closed — the command opens it.
    expect(popoverInput()).toBeNull();
    const consumed = linkCommand(view);
    expect(consumed).toBe(true);
    const input = popoverInput();
    expect(input).not.toBeNull();
    expect(input?.value).toBe('http://x');
    view.destroy();
  });

  it('the Link command requests-but-finds-nothing closes cleanly when the caret is not in a link', () => {
    // `inLink` is forced true here even though the caret sits in prose — the
    // resolver finds no link and the popover stays closed (no crash).
    const view = mount(LINK_BLOCK, 1); // caret in "see "
    expect(linkCommand(view)).toBe(true);
    expect(popoverInput()).toBeNull();
    view.destroy();
  });
});
