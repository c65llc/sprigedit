import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, renderHook, within } from '@testing-library/react';
import { OutlineRail, useWideViewport } from './outline-rail';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

const SOURCE = '# Title\n\nbody\n\n## Section two';

describe('OutlineRail', () => {
  it('renders heading rows with level data and jumps on click', () => {
    const onSelect = vi.fn();
    render(<OutlineRail source={SOURCE} onSelect={onSelect} storageKey="t:rail" />);
    const section = screen.getByRole('button', { name: 'Section two' });
    expect(section.getAttribute('data-level')).toBe('2');
    fireEvent.click(section);
    expect(onSelect).toHaveBeenCalledWith(15);
  });

  // ── The Navigator's stated box (027 · slice 3 · 3) ────────────────────────
  // These assert the RULES, not the paint: the marks a row carries and where
  // focus is after an open. The measurements — tick widths, the pane's absent
  // border, the one rule under the section head — are asserted against a real
  // browser's computed styles in tests/chrome, because jsdom resolves neither
  // a custom property nor a ::before.

  it('marks a heading with a tick and a block with a dot', () => {
    // Blocks come from the core's segmentation, so the host hands them in —
    // `extractOutline` only ever scans headings.
    const { container } = render(
      <OutlineRail
        source={SOURCE}
        entries={[
          { level: 1, text: 'Title', offset: 0 },
          { level: 0, text: 'fence · ts', offset: 9, kind: 'fence' },
          { level: 0, text: 'table · 4 × 3', offset: 30, kind: 'table' },
        ]}
        onSelect={() => {}}
        storageKey="t:rail"
      />,
    );
    const heading = screen.getByRole('button', { name: 'Title' });
    expect(heading.querySelector('.au-outline-rail__tick')).not.toBeNull();
    expect(heading.querySelector('.au-outline-rail__dot')).toBeNull();

    // Every non-heading row dots — one mark per row, and never both.
    const blocks = container.querySelectorAll('.au-outline-rail__item:not([data-kind="heading"])');
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(block.querySelector('.au-outline-rail__dot')).not.toBeNull();
      expect(block.querySelector('.au-outline-rail__tick')).toBeNull();
    }
  });

  it('never captures focus on open', () => {
    // The load-bearing one. A Navigator is an instrument for finding your place;
    // if opening it moved the caret out of the document, using it would cost the
    // reader the place they opened it to keep. `document.body` is jsdom's
    // "nothing is focused".
    const before = document.activeElement;
    render(<OutlineRail source={SOURCE} onSelect={() => {}} storageKey="t:rail" />);
    expect(document.activeElement).toBe(before);
    expect(document.activeElement).toBe(document.body);
  });

  it('renders nothing for a heading-free document with no extra content', () => {
    const { container } = render(<OutlineRail source="just prose" onSelect={() => {}} storageKey="t:rail" />);
    expect(container.firstChild).toBeNull();
  });

  it('still renders for a heading-free document when the host adds sections', () => {
    render(
      <OutlineRail source="just prose" onSelect={() => {}} storageKey="t:rail">
        <div>Backlinks</div>
      </OutlineRail>,
    );
    expect(screen.getByText('Backlinks')).toBeInTheDocument();
  });

  it('collapses to the reopen strip and persists the choice', () => {
    render(<OutlineRail source={SOURCE} onSelect={() => {}} storageKey="t:rail" />);
    fireEvent.click(screen.getByRole('button', { name: 'Hide outline' }));
    expect(localStorage.getItem('t:rail')).toBe('1');
    const reopen = screen.getByRole('button', { name: 'Show outline' });
    fireEvent.click(reopen);
    expect(localStorage.getItem('t:rail')).toBe('0');
    expect(screen.getByRole('button', { name: 'Title' })).toBeInTheDocument();
  });

  it('starts collapsed when the persisted choice says so', () => {
    localStorage.setItem('t:rail', '1');
    render(<OutlineRail source={SOURCE} onSelect={() => {}} storageKey="t:rail" />);
    expect(screen.getByRole('button', { name: 'Show outline' })).toBeInTheDocument();
  });

  it('degrades to session-only state when storage throws (private mode)', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    render(<OutlineRail source={SOURCE} onSelect={() => {}} storageKey="t:rail" />);
    // Reads fell back to expanded; toggling still works in-session.
    fireEvent.click(screen.getByRole('button', { name: 'Hide outline' }));
    expect(screen.getByRole('button', { name: 'Show outline' })).toBeInTheDocument();
  });
});

// The three capabilities design 024 gave the phones and #2393 brings to the
// desktop rail: blocks beside the headings, a find that DIMS, and the footer.
describe('OutlineRail — the rich outline (#2393)', () => {
  const ENTRIES = [
    { kind: 'heading' as const, level: 1, text: 'Title', offset: 0 },
    { kind: 'fence' as const, level: 0, text: 'fence · rust', offset: 20 },
    { kind: 'table' as const, level: 0, text: 'table · 2 × 3', offset: 60 },
    { kind: 'heading' as const, level: 2, text: 'Section two', offset: 120 },
    { kind: 'math' as const, level: 0, text: 'display maths', offset: 200 },
  ];
  const BODY = 'one two three four five six seven eight nine ten'.padEnd(240, ' ');

  it('states the counts, and renders block rows beside the heading rows', () => {
    render(<OutlineRail source={BODY} entries={ENTRIES} onSelect={() => {}} storageKey="t:rail" />);
    expect(screen.getByText('2 headings · 3 blocks')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'fence · rust' }).getAttribute('data-kind')).toBe('fence');
    expect(screen.getByRole('button', { name: 'table · 2 × 3' }).getAttribute('data-kind')).toBe('table');
    expect(screen.getByRole('button', { name: 'display maths' }).getAttribute('data-kind')).toBe('math');
  });

  it('DIMS the rows that no longer match rather than removing them', () => {
    // The whole of the ruling: an outline is a picture of the document's shape,
    // so the rows stay and the ink changes. A filtered list would hand the
    // reader a shape that is not the document's.
    render(<OutlineRail source={BODY} entries={ENTRIES} onSelect={() => {}} storageKey="t:rail" />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a heading or block' }), {
      target: { value: 'table' },
    });
    expect(screen.getAllByRole('button').filter((b) => b.getAttribute('data-kind') !== null)).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'table · 2 × 3' }).getAttribute('data-dim')).toBeNull();
    // A dimmed row says so in its NAME as well as in its ink.
    expect(screen.getByRole('button', { name: 'Title, not matching' }).getAttribute('data-dim')).toBe('true');
  });

  it('groups a long document’s word count the way the reader’s locale does', () => {
    // The suite's one footer wording says `1,240 words`, not `1240 words` —
    // Windows formats with `N0`, Apple with `.formatted(.number)`, Android with
    // `NumberFormat`. This is the web's half of the same rule.
    render(
      <OutlineRail
        source={'word '.repeat(1240)}
        entries={ENTRIES}
        progress={0}
        onSelect={() => {}}
        storageKey="t:rail"
      />,
    );
    expect(screen.getByText(`${(1240).toLocaleString()} words · 0% through`)).toBeInTheDocument();
  });

  it('states the word count, and the percentage only when the host reports one', () => {
    const { rerender } = render(
      <OutlineRail source="one two three" entries={ENTRIES} onSelect={() => {}} storageKey="t:rail" />,
    );
    expect(screen.getByText('3 words')).toBeInTheDocument();
    rerender(
      <OutlineRail source="one two three" entries={ENTRIES} progress={0.42} onSelect={() => {}} storageKey="t:rail" />,
    );
    expect(screen.getByText('3 words · 42% through')).toBeInTheDocument();
  });

  it('marks the row the reader is currently inside', () => {
    render(<OutlineRail source={BODY} entries={ENTRIES} progress={0.3} onSelect={() => {}} storageKey="t:rail" />);
    // 0.3 of 240 characters = 72, so the table (60) is the last row at or above
    // the reader — the rail answers "where am I", not only "what is in here".
    expect(screen.getByRole('button', { name: 'table · 2 × 3' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('button', { name: 'Title' })).not.toHaveAttribute('aria-current');
  });

  it('clears the find on Escape rather than leaving the rows dimmed behind you', () => {
    render(<OutlineRail source={BODY} entries={ENTRIES} onSelect={() => {}} storageKey="t:rail" />);
    const field = screen.getByRole('searchbox', { name: 'Find a heading or block' });
    fireEvent.change(field, { target: { value: 'table' } });
    expect(screen.getByRole('button', { name: 'Title, not matching' })).toBeInTheDocument();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Title' })).toBeInTheDocument();
  });

  // ── The accordion (029 · session 7, built by 8b) ─────────────────────────
  //
  // A section has TWO controls with the same accessible name, and that is the
  // ruling rather than an oversight: the head is the control on the section,
  // the header remote is the shortcut to it, and clause 5 says one word per
  // section. They are disambiguated here by CONTAINER — the remote lives in the
  // `Document sections` group — which is also how a screen-reader user tells
  // them apart.
  const remote = (name: string): HTMLElement =>
    within(screen.getByRole('group', { name: 'Document sections' })).getByRole('button', { name });
  const head = (name: string): HTMLElement =>
    screen.getAllByRole('button', { name }).find((node) => node.classList.contains('au-outline-rail__head'))!;

  // Every `aria-controls` names an element that EXISTS.
  //
  // The 8b build shipped one that did not: each section head pointed
  // `aria-controls` at a "…-body-<tab>" id no element ever carried, so the one
  // assistive-technology reference a disclosure owes its reader pointed at
  // nothing. (The dead id is not spelled in full here on purpose — it began
  // with the `au-` prefix, and a chrome gate reads source TEXT, so
  // quoting it verbatim reintroduces the very class this fix removed. That gate
  // caught this comment before it caught anything else.) The remote's reference was correct, which is why every
  // by-role test in this file passed over it — a dangling IDREF is invisible to
  // `getByRole`, and only reachable by resolving it.
  //
  // Asserted over the whole rendered rail rather than on the two controls this
  // ruling added: an IDREF that resolves is a property of every control that
  // has one, and the next one added should not need a new test to be honest.
  it('every aria-controls resolves to an element that exists', () => {
    const { container } = render(
      <OutlineRail
        source={BODY}
        entries={ENTRIES}
        onSelect={() => {}}
        storageKey="t:rail"
        metadata={<div>Frontmatter</div>}
      />,
    );
    const refs = container.querySelectorAll('[aria-controls]');
    expect(refs.length).toBeGreaterThan(0);
    for (const node of refs) {
      const target = node.getAttribute('aria-controls')!;
      expect(
        container.querySelector(`#${CSS.escape(target)}`) ?? document.getElementById(target),
        `aria-controls="${target}" on <${node.tagName.toLowerCase()}> names no element`,
      ).not.toBeNull();
    }
  });

  // These were tab-switching tests. The rail no longer has tabs: it has two
  // disclosures in one scroller, and the header row is the remote for their
  // heads. The web gave up the only genuine tabs in the product, which was the
  // point rather than the cost — three surfaces had answered one question three
  // ways, and this one was right on its own and wrong for the suite.

  it('shows BOTH sections at once — the assertion no version of this could make before', () => {
    // The whole argument, in one expect. Under tabs, `Frontmatter` and the
    // outline's counts were mutually exclusive by construction; a reader
    // comparing a document's keys with its shape had to pick one and remember
    // the other.
    render(
      <OutlineRail
        source={BODY}
        entries={ENTRIES}
        onSelect={() => {}}
        storageKey="t:rail"
        metadata={<div>Frontmatter</div>}
      />,
    );
    expect(screen.getByText('Frontmatter')).toBeInTheDocument();
    expect(screen.getByText('2 headings · 3 blocks')).toBeInTheDocument();
  });

  it('opens and closes a section from its head, and from the header remote', () => {
    render(
      <OutlineRail
        source={BODY}
        entries={ENTRIES}
        onSelect={() => {}}
        storageKey="t:rail"
        metadata={<div>Frontmatter</div>}
      />,
    );
    // The remote closes Metadata; the outline is untouched, which is the
    // difference between a disclosure and a tab.
    fireEvent.click(remote('METADATA'));
    expect(screen.queryByText('Frontmatter')).toBeNull();
    expect(screen.getByText('2 headings · 3 blocks')).toBeInTheDocument();
    // …and the HEAD opens it again, so both controls are proved live.
    fireEvent.click(head('METADATA'));
    expect(screen.getByText('Frontmatter')).toBeInTheDocument();
  });

  it('refuses to close the last open section', () => {
    // A rail holding nothing is a rail the reader has to undo before it says
    // anything, so the last one lit REFUSES rather than leaving a blank.
    render(
      <OutlineRail
        source={BODY}
        entries={ENTRIES}
        onSelect={() => {}}
        storageKey="t:rail"
        metadata={<div>Frontmatter</div>}
      />,
    );
    fireEvent.click(remote('OUTLINE'));
    expect(screen.queryByText('2 headings · 3 blocks')).toBeNull();
    // Metadata is the last one open — clicking it must do nothing at all.
    fireEvent.click(remote('METADATA'));
    expect(screen.getByText('Frontmatter')).toBeInTheDocument();
    expect(remote('METADATA').getAttribute('aria-expanded')).toBe('true');
  });

  it('states the heads in the chrome’s register, with no count', () => {
    // One word per section, one head form, one register — clause 5. The counts
    // stay where the product already puts them, and `2 headings · 3 blocks` on
    // the outline's own first line is the proof they did not move into the head.
    render(
      <OutlineRail
        source={BODY}
        entries={ENTRIES}
        onSelect={() => {}}
        storageKey="t:rail"
        metadata={<div>Frontmatter</div>}
      />,
    );
    for (const name of ['METADATA', 'OUTLINE']) {
      const heads = screen.getAllByRole('button', { name });
      expect(heads.length).toBeGreaterThan(0);
      for (const head of heads) expect(head.textContent).not.toMatch(/\d/);
    }
    expect(screen.getByText('2 headings · 3 blocks')).toBeInTheDocument();
  });

  it('has no tablist left anywhere — these are toggles, not tabs', () => {
    render(
      <OutlineRail
        source={BODY}
        entries={ENTRIES}
        onSelect={() => {}}
        storageKey="t:rail"
        metadata={<div>Frontmatter</div>}
      />,
    );
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.queryAllByRole('tablist')).toHaveLength(0);
  });

  // ── The tab as a destination (027 · slice 4, inventory row 4) ────────────
  // `Metadata · N keys` in the reading column is a control, and a control has
  // to be able to land somewhere. A tab held in this component's own useState
  // could not be landed on from out there, so the host may now drive it.

  it('lets the host name where a reveal lands, and reports the reader’s own opens back', () => {
    const onTabChange = vi.fn();
    const { rerender } = render(
      <OutlineRail
        source={BODY}
        entries={ENTRIES}
        onSelect={() => {}}
        storageKey="t:rail"
        metadata={<div>Frontmatter</div>}
        activeTab="outline"
        onTabChange={onTabChange}
      />,
    );
    expect(screen.getByText('2 headings · 3 blocks')).toBeInTheDocument();
    // The host names where a reveal should land — this is the frontmatter
    // label's door. It no longer SWITCHES anything: both sections are open, so
    // landing on Metadata is a scroll, and the section it points at is only
    // expanded if the reader had closed it.
    rerender(
      <OutlineRail
        source={BODY}
        entries={ENTRIES}
        onSelect={() => {}}
        storageKey="t:rail"
        metadata={<div>Frontmatter</div>}
        activeTab="metadata"
        onTabChange={onTabChange}
      />,
    );
    expect(screen.getByText('Frontmatter')).toBeInTheDocument();
    expect(screen.getByText('2 headings · 3 blocks')).toBeInTheDocument();
    // A reader's own OPEN still reports up, so a controlled host stays in step.
    fireEvent.click(remote('OUTLINE'));
    fireEvent.click(remote('OUTLINE'));
    expect(onTabChange).toHaveBeenCalledWith('outline');
  });

  it('the door EXPANDS a section the reader had closed, then lands on it', () => {
    // 018 · S2 · 8's one added clause (029 · s7). Before this, a reveal aimed at
    // a collapsed section scrolled to a closed head — the door opened onto
    // nothing, which is the defect S4 · 1 was written about, one layer in.
    const props = {
      source: BODY,
      entries: ENTRIES,
      onSelect: () => {},
      storageKey: 't:rail',
      metadata: <div>Frontmatter</div>,
      activeTab: 'metadata' as const,
    };
    const { rerender } = render(<OutlineRail {...props} revealRequest={0} />);
    // The reader folds Metadata away…
    fireEvent.click(remote('METADATA'));
    expect(screen.queryByText('Frontmatter')).toBeNull();
    // …and the door opens it again, without touching the outline.
    rerender(<OutlineRail {...props} revealRequest={1} />);
    expect(screen.getByText('Frontmatter')).toBeInTheDocument();
    expect(screen.getByText('2 headings · 3 blocks')).toBeInTheDocument();
  });

  it('reopens a collapsed rail when the host asks — but not on mount', () => {
    localStorage.setItem('t:rail', '1');
    const props = {
      source: BODY,
      entries: ENTRIES,
      onSelect: () => {},
      storageKey: 't:rail',
      metadata: <div>Frontmatter</div>,
    };
    const { rerender } = render(<OutlineRail {...props} activeTab="outline" revealRequest={0} />);
    // The reader's persisted collapse survives the mount: a controlled tab is
    // not a reason to overrule a choice they made and stored.
    expect(screen.getByRole('button', { name: 'Show outline' })).toBeInTheDocument();
    rerender(<OutlineRail {...props} activeTab="metadata" revealRequest={1} />);
    // An answer behind a collapse the reader has forgotten about is no answer.
    expect(screen.getByText('Frontmatter')).toBeInTheDocument();
  });

  // ── #2600 item 3 ─────────────────────────────────────────────────────────
  it('reopens even when the tab it is asked for is the one already showing', () => {
    // The case #2453's signal could not carry, and the only one that matters:
    // the reader collapsed the rail WHILE IT WAS on Metadata, then activated
    // `Metadata · N keys`. The host sets the tab to the value it already had,
    // React sees no change, and the door opens onto nothing.
    localStorage.setItem('t:rail', '1');
    const props = {
      source: BODY,
      entries: ENTRIES,
      onSelect: () => {},
      storageKey: 't:rail',
      metadata: <div>Frontmatter</div>,
      activeTab: 'metadata' as const,
    };
    const { rerender } = render(<OutlineRail {...props} revealRequest={3} />);
    expect(screen.getByRole('button', { name: 'Show outline' })).toBeInTheDocument();
    // The tab does not move. Only the request counter does.
    rerender(<OutlineRail {...props} revealRequest={4} />);
    expect(screen.getByText('Frontmatter')).toBeInTheDocument();
  });

  it('honours the first request from a host that only supplies one when it has one', () => {
    // The latch is on the MOUNT, not on the prop becoming defined. A host that
    // omits `revealRequest` until it needs a reveal sends exactly one kind of
    // request — the first one — and swallowing it would leave that host with
    // no reveal at all.
    localStorage.setItem('t:rail', '1');
    const props = {
      source: BODY,
      entries: ENTRIES,
      onSelect: () => {},
      storageKey: 't:rail',
      metadata: <div>Frontmatter</div>,
      activeTab: 'metadata' as const,
    };
    const { rerender } = render(<OutlineRail {...props} />);
    expect(screen.getByRole('button', { name: 'Show outline' })).toBeInTheDocument();
    rerender(<OutlineRail {...props} revealRequest={1} />);
    expect(screen.getByText('Frontmatter')).toBeInTheDocument();
  });

  it('treats the reveal as a request and not as a stored preference', () => {
    // Ruled, not overlooked (#2600 item 3, the related question): the reader
    // asked to see one answer once. The stored collapse is a standing decision
    // about the rail itself, and answering a question is not consent to
    // rearrange the room — so the next mount is collapsed again, with the
    // label still there to ask with.
    localStorage.setItem('t:rail', '1');
    const props = {
      source: BODY,
      entries: ENTRIES,
      onSelect: () => {},
      storageKey: 't:rail',
      metadata: <div>Frontmatter</div>,
      activeTab: 'metadata' as const,
    };
    const { rerender, unmount } = render(<OutlineRail {...props} revealRequest={0} />);
    rerender(<OutlineRail {...props} revealRequest={1} />);
    expect(screen.getByText('Frontmatter')).toBeInTheDocument();
    expect(localStorage.getItem('t:rail')).toBe('1');
    unmount();

    render(<OutlineRail {...props} revealRequest={0} />);
    expect(screen.getByRole('button', { name: 'Show outline' })).toBeInTheDocument();
  });

  it('states one heading and one block in the singular', () => {
    render(
      <OutlineRail
        source="one"
        entries={[
          { kind: 'heading', level: 1, text: 'Only', offset: 0 },
          { kind: 'fence', level: 0, text: 'fence', offset: 1 },
        ]}
        progress={0}
        onSelect={() => {}}
        storageKey="t:rail"
      />,
    );
    expect(screen.getByText('1 heading · 1 block')).toBeInTheDocument();
    expect(screen.getByText('1 word · 0% through')).toBeInTheDocument();
  });

  it('falls back to its own heading scan when the host offers no entries', () => {
    // wiki and drafts never reach the editor core, and Sprig Edit's boot window
    // is one moment long. Neither should show an empty rail.
    render(<OutlineRail source={SOURCE} onSelect={() => {}} storageKey="t:rail" />);
    expect(screen.getByRole('button', { name: 'Title' })).toBeInTheDocument();
    expect(screen.getByText('2 headings · 0 blocks')).toBeInTheDocument();
  });
});

describe('useWideViewport', () => {
  it('is never wide where matchMedia is unavailable (jsdom, SSR)', () => {
    // Captured to RESTORE, never to call — binding it would put a wrapper back
    // on `window` in place of the original.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', { value: undefined, configurable: true });
    try {
      const { result } = renderHook(() => useWideViewport());
      expect(result.current).toBe(false);
    } finally {
      Object.defineProperty(window, 'matchMedia', { value: original, configurable: true });
    }
  });

  it('tracks the media query where supported', () => {
    const listeners: Array<() => void> = [];
    let matches = true;
    const mocked = vi.fn().mockImplementation((query: string) => ({
      get matches() {
        return matches;
      },
      media: query,
      addEventListener: (_: string, cb: () => void) => listeners.push(cb),
      removeEventListener: () => {},
    }));
    Object.defineProperty(window, 'matchMedia', { value: mocked, configurable: true });
    const { result, rerender } = renderHook(() => useWideViewport(1440));
    expect(result.current).toBe(true);
    matches = false;
    listeners.forEach((cb) => cb());
    rerender();
    expect(result.current).toBe(false);
  });
});
