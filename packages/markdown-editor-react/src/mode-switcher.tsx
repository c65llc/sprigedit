import { useRef } from 'react';
import { formatKeyHint, modeShortcut, type EditorMode } from '@sprigedit/markdown-editor';
import { ModeGlyph, modeLabel, useModeAnnouncement } from './mode-glyph';
import type { EnabledModes } from '@sprigedit/markdown-editor/editor-modes';
import './mode-toggle.css';

/**
 * One segment per editor mode, in the fixed presentation order **Visual ·
 * Block · Source** (#688, item 16). The glyphs are the shared mode glyphs
 * (`<ModeGlyph>` — also used by `<ModeToggle>` and the View menus, web + mac —
 * so one shape means one mode everywhere).
 *
 * The tooltip's shortcut is NOT listed here (#2435). It used to be, as a fixed
 * ⌘1 Visual · ⌘2 Block · ⌘3 Source table — and that table went stale the moment
 * Block started replacing Visual rather than joining it, because Block then
 * answers ⌘1 and nothing answers ⌘2. It is derived per render from the offered
 * set instead, by the same {@link modeShortcut} the View menus use, so a
 * tooltip can no longer promise a key that does nothing.
 */
const SEGMENTS: readonly { mode: EditorMode }[] = [{ mode: 'rich' }, { mode: 'visual' }, { mode: 'source' }];

/** How a segment renders its label (#690). `glyph` shows the shared mode glyph
 *  only; `word` shows the word label only. Omitting `labelStyle` keeps the
 *  structural glyph + label markup and lets CSS (e.g. the `iconOnly` modifier)
 *  hide one — that's how CSS-driven hosts like wiki render. */
export type ModeLabelStyle = 'glyph' | 'word';

export interface ModeSwitcherProps {
  /** The current editor mode (controlled — the host owns persistence). */
  readonly mode: EditorMode;
  /** Independent representation toggles; both selected represents Split. */
  readonly selectedModes?: readonly EditorMode[];
  readonly onChange: (mode: EditorMode) => void;
  /**
   * The modes to render, in the fixed Visual · Block · Source order regardless
   * of the array order (#690 — only enabled modes appear).
   *
   * **Required since #2435**, and that is the point: it used to default to all
   * three, which is precisely how Pigeonpile Wiki came to offer Block in a
   * shipping build for months — nobody decided to, a prop was simply omitted. A
   * host that renders a mode picker must now say which modes it offers.
   */
  readonly modes: readonly EditorMode[];
  /**
   * Label style (#690): `'glyph'` renders only the shared mode glyph,
   * `'word'` only the word label. Omitted keeps the legacy structure (glyph +
   * label, the label hidden by `iconOnly` in CSS).
   */
  readonly labelStyle?: ModeLabelStyle;
  /**
   * Drop the mono mode labels (`.au-modeseg--icononly`, #643) where the bar
   * is tight — wiki's page header does; edit's toolbar keeps labels. Ignored
   * when `labelStyle` is set (that prop owns visibility explicitly).
   */
  readonly iconOnly?: boolean;
  readonly className?: string;
}

/**
 * The document-surface mode switcher (`.au-modeseg`, #627 reconciled with the
 * #688 remap): a segmented control for Visual / Block / Source whose glyphs are
 * the shared mode glyphs (Visual eye, Block blocks, Source markdown mark).
 * The active cell is a neutral raised chip —
 * accent appears only as the focus ring. A `radiogroup` with roving tabindex —
 * arrow keys move (and select) the mode, wrapping at the ends; tooltips carry
 * the full name plus the platform shortcut, and a polite live region announces
 * the mode a switch lands on. App-agnostic, so wiki adopts it unchanged.
 *
 * The host may narrow the offered modes (#690 `modes`) and pick the label style
 * (#690 `labelStyle`); only enabled segments render, always in the fixed order.
 */
/** A segment's tooltip: the label, plus its live shortcut when it has one. */
const shortcutHint = (offered: EnabledModes, mode: EditorMode): string => {
  const key = modeShortcut(offered, mode);
  const label = modeLabel(mode);
  return key === undefined ? label : `${label} ${formatKeyHint(key)}`;
};

export const ModeSwitcher = ({
  mode,
  selectedModes,
  onChange,
  modes,
  labelStyle,
  iconOnly = false,
  className,
}: ModeSwitcherProps): React.JSX.Element => {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const announcement = useModeAnnouncement(mode);

  // Render only the offered segments, preserving the fixed Visual · Block ·
  // Source order.
  const offered = modes;
  const segments = SEGMENTS.filter((s) => offered.includes(s.mode));
  // The set the shortcut hints are read from — the offered modes, as the flags
  // the contract speaks in.
  const offeredSet: EnabledModes = {
    rich: offered.includes('rich'),
    visual: offered.includes('visual'),
    source: offered.includes('source'),
  };

  const index = Math.max(
    0,
    segments.findIndex((s) => s.mode === mode),
  );

  // Radio-group convention: arrows both move focus and select, wrapping over
  // the rendered (enabled) segments.
  const move = (delta: number): void => {
    if (segments.length === 0) return;
    const focused = selectedModes === undefined ? index : refs.current.findIndex((el) => el === document.activeElement);
    const next = (Math.max(0, focused) + delta + segments.length) % segments.length;
    const segment = segments[next];
    if (segment === undefined) return;
    if (selectedModes === undefined) onChange(segment.mode);
    refs.current[next]?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      move(1);
    }
  };

  // `labelStyle` overrides the CSS icononly mechanism; without it, `iconOnly`
  // keeps the legacy CSS-hidden-label behavior.
  const showGlyph = labelStyle !== 'word';
  const showLabel = labelStyle === undefined ? true : labelStyle === 'word';
  const iconOnlyClass = labelStyle === undefined ? iconOnly : labelStyle === 'glyph';

  return (
    <>
      <div
        role={selectedModes === undefined ? 'radiogroup' : 'group'}
        aria-label="View mode"
        className={['au-modeseg', iconOnlyClass ? 'au-modeseg--icononly' : undefined, className]
          .filter(Boolean)
          .join(' ')}
        onKeyDown={onKeyDown}
      >
        {segments.map((segment, i) => (
          <button
            key={segment.mode}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role={selectedModes === undefined ? 'radio' : undefined}
            aria-checked={selectedModes === undefined ? segment.mode === mode : undefined}
            aria-pressed={selectedModes?.includes(segment.mode)}
            // Roving tabindex: the group is ONE tab stop (the checked segment).
            tabIndex={selectedModes !== undefined || segment.mode === mode ? 0 : -1}
            aria-label={modeLabel(segment.mode)}
            title={shortcutHint(offeredSet, segment.mode)}
            className="au-modeseg__btn"
            onClick={() => onChange(segment.mode)}
          >
            {showGlyph && <ModeGlyph mode={segment.mode} />}
            {showLabel && <span className="au-modeseg__label">{modeLabel(segment.mode)}</span>}
          </button>
        ))}
      </div>
      <span className="au-mode-live" aria-live="polite">
        {selectedModes?.length === 2 ? 'Visual and Source' : announcement}
      </span>
    </>
  );
};
