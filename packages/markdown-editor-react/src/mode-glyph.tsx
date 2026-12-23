import { useEffect, useRef, useState } from 'react';
import { EditorIcon, type EditorIconName } from './icon';
import type { EditorMode } from '@sprigedit/markdown-editor';
import './mode-toggle.css';

/**
 * The suite's mode words (#688 remap, feedback item 16). One word per mode
 * across the switcher, the single toggle, and the View menus. The internal ids
 * are unchanged (`rich`/`visual`/`source` — no settings migration); only the
 * presentation is remapped:
 *   - `rich`   → **Visual** — full WYSIWYG, you never see source
 *   - `visual` → **Block**  — only the block you're editing shows source
 *   - `source` → **Source** — all markdown, syntax-highlighted
 * The fixed presentation order everywhere is **Visual · Block · Source**.
 */
export const MODE_LABELS: Record<EditorMode, string> = {
  rich: 'Visual',
  visual: 'Block',
  source: 'Source',
};

/**
 * A mode's label, read without indexing {@link MODE_LABELS} dynamically.
 *
 * Same record, reached through a `switch` — which is not ceremony: the apps lint
 * with `security/detect-object-injection`, and `MODE_LABELS[mode]` trips it at
 * every call site. One exhaustive switch here means the compiler catches a new
 * mode and the apps stay quiet.
 */
export const modeLabel = (mode: EditorMode): string => {
  switch (mode) {
    case 'rich':
      return MODE_LABELS.rich;
    case 'visual':
      return MODE_LABELS.visual;
    case 'source':
      return MODE_LABELS.source;
  }
};

/**
 * The glyph of each mode (#688, item 16; #883): **Visual** is an eye (you see
 * only the rendered result), **Source** is the markdown mark, and **Block** is
 * the `blocks` icon — a stack of rendered blocks with the active one outlined,
 * the block whose source is exposed. All three are now line icons from the
 * shared set, so the trio reads as one consistent mode-icon family (the lone
 * `¶` text glyph beside two line icons was the #883 clarity gap).
 */
const MODE_ICON: Partial<Record<EditorMode, EditorIconName>> = {
  rich: 'eye',
  visual: 'blocks',
  source: 'markdown',
};

export interface ModeGlyphProps {
  readonly mode: EditorMode;
  readonly className?: string;
}

/**
 * The shared mode glyph (`.au-modeglyph`, #688/#883). Decorative — the host
 * carries the accessible name. All three modes now render a line icon from the
 * shared set, so they read as one consistent family.
 */
export const ModeGlyph = ({ mode, className }: ModeGlyphProps): React.JSX.Element => {
  const icon = MODE_ICON[mode];
  return (
    <span aria-hidden="true" className={['au-modeglyph', `au-modeglyph--${mode}`, className].filter(Boolean).join(' ')}>
      {icon !== undefined && <EditorIcon name={icon} />}
    </span>
  );
};

/**
 * The polite mode-change announcement (#643): returns the text for an
 * `.au-mode-live` region — "{Mode} view" after every switch, empty before the
 * first. Driven by the controlled `mode` prop so the announcement fires when
 * the switch actually lands (whoever owns the state), with no focus jump.
 */
export const useModeAnnouncement = (mode: EditorMode): string => {
  const [announcement, setAnnouncement] = useState('');
  const previous = useRef(mode);
  useEffect(() => {
    if (previous.current === mode) return;
    previous.current = mode;
    setAnnouncement(`${MODE_LABELS[mode]} view`);
  }, [mode]);
  return announcement;
};
