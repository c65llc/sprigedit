// The wide-viewport contextual rail (#2088, decision #1993 item 3): at
// 1440px+ a right rail may sit beside the prose measure — document outline
// for Edit/Drafts, outline + backlinks (the host's `children`) for Wiki.
// Threshold + collapse behavior live HERE, once, so no app's rail can drift.
//
// The rail never mounts below the threshold (the hook gates it), keeps a
// collapsed state per host surface in localStorage, and stays out of the
// document's tab order until expanded.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type JSX, type ReactNode } from 'react';
import { WIDE_RAIL_MIN_WIDTH } from './rail-metrics';
import { EditorIcon } from './icon';
import { extractOutline, outlineWordCount, type OutlineEntry } from '@sprigedit/markdown-editor';
import './outline-rail.css';

// The threshold lives in `./rail-metrics`; a host's chrome geometry module
// re-exports it so it stays drift-gated with the rest of its metrics (027 ·
// slice 3, #2452). Re-exported here because this module's consumers have always
// taken it from this file.
export { WIDE_RAIL_MIN_WIDTH };

/** True while the viewport is at/above the rail threshold. Environments
 * without `matchMedia` (jsdom test hosts, SSR) are never wide. */
export function useWideViewport(threshold: number = WIDE_RAIL_MIN_WIDTH): boolean {
  const query = `(min-width: ${threshold}px)`;
  const supported = typeof window !== 'undefined' && typeof window.matchMedia === 'function';
  return useSyncExternalStore(
    (onStoreChange) => {
      if (!supported) return () => {};
      const media = window.matchMedia(query);
      media.addEventListener('change', onStoreChange);
      return () => media.removeEventListener('change', onStoreChange);
    },
    () => (supported ? window.matchMedia(query).matches : false),
    () => false,
  );
}

export interface OutlineRailProps {
  /** The markdown source the outline derives from. */
  readonly source: string;
  /**
   * The outline, when the host can build a richer one than the heading scan
   * (design 024 · 1a, #2393) — Sprig Edit derives headings AND blocks from the
   * core's segmentation. Omit it and the rail scans `source` for headings, which
   * is what wiki and drafts do: neither reaches the editor core, and a heading
   * list is the honest subset rather than a second grammar.
   */
  readonly entries?: readonly OutlineEntry[];
  /** Host-provided settled word count, when it already has a core analysis. */
  readonly wordCount?: number;
  /**
   * Where the reader is, 0…1 (#2393) — the footer's "N% through" and the row the
   * rail marks as current. Omit on a surface that cannot report it; the footer
   * then states the word count alone rather than a percentage it invented.
   */
  readonly progress?: number;
  /** Jump to a heading (UTF-16 offset of its line start). */
  readonly onSelect: (offset: number) => void;
  /** localStorage key for the collapsed state (per app surface). */
  readonly storageKey: string;
  /** Extra rail sections below the outline (Wiki's backlinks). */
  readonly children?: ReactNode;
  /**
   * The Document inspector's Metadata pane (design 014 · 1) — the rail's second
   * tenant. When present the rail grows two tabs and ALWAYS renders, even for a
   * document with neither outline nor metadata: the tab is what makes the
   * frontmatter tool findable when the sheet-head label is absent, and the
   * reading column deliberately shows nothing.
   */
  readonly metadata?: ReactNode;
  /**
   * Which tenant is showing, when the HOST drives it (design 027 · slice 4,
   * inventory row 4). The rail keeps its own tab state when this is omitted —
   * every existing caller is unchanged — but the frontmatter label in the
   * reading column is a control that has to be able to land on this pane, and
   * a tab held in `useState` in here cannot be landed on from out there.
   */
  readonly activeTab?: OutlineRailTab;
  /**
   * A monotonic counter the host bumps every time it wants this rail ON SCREEN
   * showing `activeTab` — the reveal, stated rather than inferred (#2600 item 3).
   *
   * #2453 inferred it from `activeTab` changing, which is right in every case
   * but the one that matters: a reader who collapses the rail WHILE IT IS
   * ALREADY on Metadata and then activates the `Metadata · N keys` label sends
   * the host `setRailTab('metadata')` → same value → no change → no reopen, and
   * the door opens onto nothing. A door that works except when you are already
   * standing at it is the same defect S4 · 1 was written about.
   *
   * So the request is its own channel. React re-runs the effect on every new
   * number whether or not the tab moved, which is precisely the fact the old
   * signal could not carry.
   *
   * It does NOT write the collapsed state to `localStorage`, and that is ruled
   * rather than overlooked: this is a REQUEST, not a preference change. The
   * reader asked to see one answer once; the stored collapse is a standing
   * decision they made about the rail itself, and answering a question is not
   * consent to rearrange the room. A reload therefore re-collapses — and the
   * label is still there to ask again.
   */
  readonly revealRequest?: number;
  /** Fired when the reader picks a tab, so a controlled host stays in step. */
  readonly onTabChange?: (tab: OutlineRailTab) => void;
}

/** The rail's two tenants: a panel of facts, and a rail of places. */
export type OutlineRailTab = 'metadata' | 'outline';

/**
 * One section's head — the same form on both, which is the ruling's fifth
 * clause (one word per section, one head form, one register).
 *
 * Mono, uppercase, 0.85 tracking, `--ink`, and **no count**: the counts already
 * live where the product puts them (`N keys` on the metadata pane, `N headings ·
 * N blocks` on the outline's own first line), and a head that counts competes
 * with its own content. The chevron rotates 180° rather than 90° — it points
 * DOWN at a closed section, because what is below it is the thing it opens.
 */
function SectionHead({
  id,
  label,
  open,
  first,
  onToggle,
}: {
  readonly id: OutlineRailTab;
  readonly label: string;
  readonly open: boolean;
  readonly first: boolean;
  readonly onToggle: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      className="au-outline-rail__head"
      data-first={first ? 'true' : undefined}
      aria-expanded={open}
      aria-controls={`rail-section-${id}`}
      onClick={onToggle}
    >
      <span className="au-outline-rail__head-label">{label}</span>
      <span className="au-outline-rail__chev" data-open={open ? 'true' : undefined} aria-hidden="true">
        <EditorIcon name="chevDown" size={14} />
      </span>
    </button>
  );
}

/** The rail: an "Outline" section of indented heading rows, collapsible to a
 * slim reopen strip. Renders nothing at all when there is neither an outline
 * nor extra content — an empty rail is noise, not context. */
export function OutlineRail({
  source,
  entries: hostEntries,
  wordCount,
  progress,
  onSelect,
  storageKey,
  children,
  metadata,
  activeTab,
  revealRequest,
  onTabChange,
}: OutlineRailProps) {
  // localStorage can throw (private mode, blocked storage) — degrade to
  // session-only collapse state.
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === '1';
    } catch {
      return false;
    }
  });
  const scanned = useMemo(() => extractOutline(source), [source]);
  const entries = hostEntries ?? scanned;
  // **Two disclosures, not two tabs** (design 029 · session 7, built by 8b).
  //
  // The web gave up the only genuine tabs in the product, and that is the point
  // rather than the cost: three surfaces had answered one question three ways,
  // and this one was right on its own and wrong for the suite. The document tabs
  // stay — they switch DOCUMENTS, which is what a tab is for.
  //
  // Both open at rest, which is the whole argument. A reader comparing a
  // document's keys with its shape no longer has to pick one.
  const [open, setOpen] = useState<ReadonlySet<OutlineRailTab>>(() => new Set<OutlineRailTab>(['metadata', 'outline']));
  const isOpen = (id: OutlineRailTab): boolean => open.has(id);
  // Never BOTH closed: closing the last open section refuses. A rail holding
  // nothing is a rail the reader has to undo before it says anything.
  const toggleSection = (id: OutlineRailTab): void => {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        if (next.size <= 1) return current;
        next.delete(id);
      } else {
        next.add(id);
        onTabChange?.(id);
      }
      return next;
    });
  };
  // Where a reveal lands, so the effect below can expand and scroll to it.
  const sectionRefs = useRef<Partial<Record<OutlineRailTab, HTMLDivElement | null>>>({});
  // A host reveal request reopens the rail. NOT on mount — the persisted
  // collapse is the reader's own decision and it must survive a reload — so the
  // first run of this effect is skipped.
  //
  // Keyed on `revealRequest` and NOT on `activeTab` (#2600 item 3): the tab is
  // WHERE the reveal lands, the counter is THAT it was asked for, and only the
  // second survives a request for the tab that is already showing. `setCollapsed`
  // rather than `toggle` — see the prop's doc comment for why the reveal does
  // not become a stored preference.
  //
  // What is skipped is the MOUNT, not "the first time the prop is defined", and
  // the difference is a real host: one that omits `revealRequest` until it has
  // a reason to send one would have its very first request swallowed, which is
  // the only kind of request that host ever sends. So the latch is set on this
  // effect's first run whatever the prop held then — unconditionally, before
  // any guard, which is also the shape `react-hooks/set-state-in-effect`
  // accepts: it wants the ref check immediately in front of the `setState`, not
  // separated from it by another early return.
  const mounted = useRef(false);
  useEffect(() => {
    const isMount = !mounted.current;
    mounted.current = true;
    if (isMount || revealRequest === undefined) return;
    setCollapsed(false);
    // **The door's added clause** (018 · S2 · 8, amended by 029 · s7): opening
    // the rail AT a tenant EXPANDS it if it is collapsed, then scrolls it to the
    // top. On the command, never on each caller — so the reading column's
    // `Metadata · N keys` and any future opener get it by construction, and the
    // sentence stays a scroll sentence rather than a selection one.
    const target = activeTab ?? 'metadata';
    setOpen((current) => (current.has(target) ? current : new Set(current).add(target)));
    // After the expand has laid out, or the offset is the old one — the same
    // beat Windows' `Reveal` and the Mac's `onChange` both wait for.
    requestAnimationFrame(() => {
      sectionRefs.current[target]?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    // `activeTab` is read, not depended on: the REQUEST is the counter, and a
    // tab that changed without one is not a request (#2600 item 3).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealRequest]);
  // **Find, which is a THIRD verb** (#2393). Find-in-document steps matches;
  // search-across-sources ranks documents; this one DIMS. An outline is a
  // picture of a document's shape, and filtering rows out of it hands the
  // reader a shape that is not the document's — so every row stays and the ones
  // that no longer match go quiet. The pass that settles the other two verbs
  // should say the same, which is why it is written down here.
  const [find, setFind] = useState('');
  const needle = find.trim().toLowerCase();
  const words = useMemo(() => wordCount ?? outlineWordCount(source), [source, wordCount]);
  const headings = entries.filter((entry) => (entry.kind ?? 'heading') === 'heading').length;
  const blocks = entries.length - headings;
  const percent = progress === undefined ? null : Math.round(Math.min(1, Math.max(0, progress)) * 100);
  // Where the reader is: the last row at or above their position. It is what
  // lets the rail answer "where am I" and not only "what is in here".
  const length = source.length;
  const currentOffset =
    progress === undefined || length === 0
      ? null
      : (entries.filter((entry) => entry.offset / length <= progress).at(-1) ?? entries[0])?.offset;

  const toggle = (next: boolean): void => {
    setCollapsed(next);
    try {
      localStorage.setItem(storageKey, next ? '1' : '0');
    } catch {
      // Session-only when storage is unavailable.
    }
  };

  // An empty rail is noise — unless it carries the Metadata tab, which is the
  // one surface responsible for making the frontmatter tool discoverable.
  if (entries.length === 0 && children == null && metadata == null) return null;

  if (collapsed) {
    return (
      <button
        type="button"
        className="au-outline-rail__reopen"
        aria-label="Show outline"
        title="Show outline"
        onClick={() => toggle(false)}
      >
        ❯
      </button>
    );
  }

  return (
    <aside className="au-outline-rail" aria-label="Document outline">
      <div className="au-outline-rail__header">
        {metadata == null ? (
          <span className="au-outline-rail__eyebrow">Outline</span>
        ) : (
          /* **The header remote** (029 · s7). Not a tablist: these are toggles
             for the two sections below, any number may be lit, and never none.
             `aria-expanded` says so — `aria-selected` said "this is the one you
             are looking at", which stopped being true the moment both could be.

             Nothing is drawn under the names in any state. A selected ground
             would say one of them is current, which is the tab this pattern
             replaced; weight and ink carry open/closed, and a 1px underline
             carries hover and focus only. */
          <div className="au-outline-rail__remote" role="group" aria-label="Document sections">
            {(['metadata', 'outline'] as const).map((id) => (
              <button
                key={id}
                type="button"
                aria-expanded={isOpen(id)}
                aria-controls={`rail-section-${id}`}
                className="au-outline-rail__name"
                data-open={isOpen(id) ? 'true' : undefined}
                onClick={() => toggleSection(id)}
              >
                {id === 'metadata' ? 'METADATA' : 'OUTLINE'}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          className="au-outline-rail__collapse"
          aria-label="Hide outline"
          title="Hide outline"
          onClick={() => toggle(true)}
        >
          ❯
        </button>
      </div>
      {metadata != null && (
        <div
          id="rail-section-metadata"
          className="au-outline-rail__section"
          ref={(node) => {
            sectionRefs.current.metadata = node;
          }}
        >
          <SectionHead
            id="metadata"
            label="METADATA"
            open={isOpen('metadata')}
            first
            onToggle={() => toggleSection('metadata')}
          />
          {isOpen('metadata') && metadata}
        </div>
      )}
      {metadata != null && entries.length > 0 && (
        <div
          id="rail-section-outline"
          className="au-outline-rail__section"
          ref={(node) => {
            sectionRefs.current.outline = node;
          }}
        >
          <SectionHead
            id="outline"
            label="OUTLINE"
            open={isOpen('outline')}
            first={false}
            onToggle={() => toggleSection('outline')}
          />
        </div>
      )}
      {(metadata == null || isOpen('outline')) && entries.length > 0 && (
        <>
          {/* What is in here, before you read a row of it — the same counts the
              phones' sheet states in its header (024 · 1a). The COUNT lives
              here and not in the head (029 · s7): a head that counts competes
              with its own content, and this line already says it better. */}
          <p className="au-outline-rail__counts">
            {headings} {headings === 1 ? 'heading' : 'headings'} · {blocks} {blocks === 1 ? 'block' : 'blocks'}
          </p>
          <input
            type="search"
            className="au-outline-rail__find"
            placeholder="Find a heading or block"
            aria-label="Find a heading or block"
            value={find}
            onChange={(event) => setFind(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setFind('');
              }
            }}
          />
          <nav className="au-outline-rail__list">
            {entries.map((entry) => {
              const kind = entry.kind ?? 'heading';
              // Dimmed, never removed: the shape of the document is the one
              // constant here, and a removed row takes its place in that shape
              // with it.
              const lit = needle === '' || entry.text.toLowerCase().includes(needle);
              return (
                <button
                  key={`${entry.offset}:${entry.text}`}
                  type="button"
                  className="au-outline-rail__item"
                  data-level={entry.level}
                  data-kind={kind}
                  data-dim={lit ? undefined : 'true'}
                  aria-current={entry.offset === currentOffset ? 'true' : undefined}
                  // A dimmed row is still a row, so the state is in the NAME
                  // rather than in the ink alone — otherwise the one reader who
                  // most needs the find field cannot tell it did anything.
                  aria-label={lit ? undefined : `${entry.text}, not matching`}
                  onClick={() => onSelect(entry.offset)}
                >
                  {/* The row's mark (027 · slice 3 · 3). A heading TICKS at its
                      level, a fence / table / formula DOTS — the same two marks
                      the phones' gutter rail draws. Decorative in the
                      accessibility tree: the level is already on the row as
                      `data-level`, and the text names the thing. */}
                  {kind === 'heading' ? (
                    <span className="au-outline-rail__tick" aria-hidden="true" />
                  ) : (
                    <span className="au-outline-rail__dot" aria-hidden="true" />
                  )}
                  {entry.text}
                </button>
              );
            })}
          </nav>
          {/* The footer 024 gave the phones, in the suite's ONE wording —
              `N words · X% through`, grouped through the reader's locale
              (spec "outline footer copy", 2026-08-22). The count lives
              HERE and not in the chrome: 026 · 5b moved Words out of the macOS
              header band on the grounds that a panel the reader opened can
              afford to be live, and an outline is a panel the reader opened. */}
          <p className="au-outline-rail__footer">
            {words.toLocaleString()} {words === 1 ? 'word' : 'words'}
            {percent !== null && ` · ${String(percent)}% through`}
          </p>
        </>
      )}
      {(metadata == null || isOpen('outline')) && children}
    </aside>
  );
}
