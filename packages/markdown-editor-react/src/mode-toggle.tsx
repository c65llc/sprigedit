import { ModeGlyph, MODE_LABELS, useModeAnnouncement } from './mode-glyph';
import './mode-toggle.css';

/**
 * The two entry-field modes. This older persisted vocabulary calls prose
 * `visual`, while the document editor calls it `rich` (#2894). Entry fields
 * offer Visual and Source, never Block. Map before passing to a document-mode
 * label, glyph, announcement, or editor; the identical string ids mean
 * different things at those two boundaries.
 */
export type EntryMode = 'visual' | 'source';

/**
 * Reads an app's persisted entry-field default (`{app}.entryMode`, #643).
 * One value per app; a field's toggle holds a session-only override and NEVER
 * writes back, so this is read once per field mount. Unknown/missing values
 * (and storage-denied environments) fall back to `fallback` — `'visual'`
 * (presented as **Visual**), the suite-wide entry-field default (every app but
 * edit is prose-first).
 */
export const loadEntryMode = (app: string, fallback: EntryMode = 'visual'): EntryMode => {
  try {
    const stored = localStorage.getItem(`${app}.entryMode`);
    return stored === 'visual' || stored === 'source' ? stored : fallback;
  } catch {
    return fallback;
  }
};

/**
 * Persists an app's default entry-field mode (`{app}.entryMode`, #890) — the
 * value {@link loadEntryMode} reads when a field mounts. This is the DEFAULT a
 * field opens in; a field's own toggle is still a session-only override that
 * never writes back here. Storage-denied environments swallow the write (the
 * default just won't persist), mirroring {@link loadEntryMode}'s read fallback.
 */
export const saveEntryMode = (app: string, mode: EntryMode): void => {
  try {
    localStorage.setItem(`${app}.entryMode`, mode);
  } catch {
    /* storage denied — the default simply won't persist this session */
  }
};

export interface ModeToggleProps {
  /** The field's current mode (controlled — the host owns the session state). */
  readonly mode: EntryMode;
  /** Called with the TARGET mode when the toggle is activated. */
  readonly onChange: (mode: EntryMode) => void;
  /**
   * Density tier (#643): `'md'` (28px — sosta composer), `'sm'` (24px, the
   * legibility floor — tasks CaptureBar), `'touch'` (44px hit target, small
   * glyph — tasks CaptureSheet).
   */
  readonly size?: 'md' | 'sm' | 'touch';
  readonly className?: string;
}

/**
 * The single-glyph mode toggle for inline entry fields (#643): the segmented
 * control with the active cell elided. It renders the glyph of the mode it
 * switches TO — the field's own content is the current-state signal — and is
 * always rendered (never hover-only) so the affordance stays discoverable.
 * Space/Enter flip it (native button activation); a polite live region
 * announces the mode that switching landed on.
 */
export const ModeToggle = ({ mode, onChange, size = 'md', className }: ModeToggleProps): React.JSX.Element => {
  const target: EntryMode = mode === 'visual' ? 'source' : 'visual';
  const targetEditorMode = target === 'visual' ? 'rich' : 'source';
  const announcement = useModeAnnouncement(mode === 'visual' ? 'rich' : 'source');
  const label = `Switch to ${MODE_LABELS[targetEditorMode]} view`;
  return (
    <>
      <button
        type="button"
        className={['au-modetoggle', size === 'md' ? undefined : `au-modetoggle--${size}`, className]
          .filter(Boolean)
          .join(' ')}
        aria-label={label}
        title={label}
        onClick={() => onChange(target)}
      >
        <ModeGlyph mode={targetEditorMode} />
      </button>
      <span className="au-mode-live" aria-live="polite">
        {announcement}
      </span>
    </>
  );
};
