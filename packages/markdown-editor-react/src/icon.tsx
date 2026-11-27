import type { CSSProperties, ReactNode } from 'react';

/**
 * The line glyphs the editor's own components render, drawn on the same 16×16
 * grid and stroke style as a host's icon set. Icons inherit the current text
 * colour (`currentColor`) and are decorative (`aria-hidden`), so the surrounding
 * control carries its own accessible label.
 *
 * A host with a larger set spreads {@link editorGlyphs} into its own table, so
 * each glyph is drawn in exactly one place.
 */
export const editorGlyphs = {
  // Disclosure chevron (the outline rail's collapse control).
  chevDown: (
    <polyline
      points="3 6 8 11 13 6"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  // The edit affordance (the document inspector's editable rows).
  pencil: (
    <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M11.4 2.6a1.4 1.4 0 0 1 2 2L4.9 13l-2.6.7.7-2.6 8.4-8.5z" />
      <path d="M10.2 3.8 12.2 5.8" />
    </g>
  ),
  // Editor-mode glyphs (#688 remap, feedback item 16): Visual = eye (full
  // WYSIWYG, you never see source), Source = the markdown mark, Block = the
  // `blocks` icon (#883: a proper line icon — a stack of rendered blocks with
  // one outlined as the editable/active one — so the three modes read as one
  // consistent icon set instead of a lone `¶` text glyph beside two line icons).
  // Shared by `<ModeGlyph>` (mode-glyph.tsx), the mode switcher, and the host's
  // View menus.
  eye: (
    <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2" />
    </g>
  ),
  // Three stacked blocks; the middle one is the "active" block whose source is
  // exposed in Block mode — drawn heavier + with an inner fill cue.
  blocks: (
    <g fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2.5" y="2.5" width="11" height="2.6" rx="0.8" />
      <rect x="2.5" y="6.7" width="11" height="2.6" rx="0.8" strokeWidth="1.8" />
      <line x1="4.3" y1="8" x2="9" y2="8" strokeWidth="1.8" />
      <rect x="2.5" y="10.9" width="11" height="2.6" rx="0.8" />
    </g>
  ),
  markdown: (
    <g fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <rect x="1.5" y="3.5" width="13" height="9" rx="1.5" />
      <path d="M3.8 10.4V6.1l2 2.2 2-2.2v4.3" />
      <path d="M10.7 6.1v3.2M9.3 8.1l1.4 1.6 1.4-1.6" />
    </g>
  ),
} satisfies Record<string, ReactNode>;

export type EditorIconName = keyof typeof editorGlyphs;

export interface EditorIconProps {
  readonly name: EditorIconName;
  /** Rendered px (square). Defaults to 14, the set's native footprint. */
  readonly size?: number;
  /** Optional class on the <svg>. */
  readonly className?: string;
  /** Optional inline style on the <svg>. */
  readonly style?: CSSProperties;
}

/**
 * Render one of the editor's glyphs. Decorative (`aria-hidden`); the
 * surrounding control owns the accessible name. The markup matches a host
 * `Icon` that spreads {@link editorGlyphs}, so either renders the same SVG.
 */
export const EditorIcon = ({ name, size = 14, className, style }: EditorIconProps): React.JSX.Element => (
  <svg
    data-icon={name}
    className={className}
    style={style}
    width={size}
    height={size}
    viewBox="0 0 16 16"
    aria-hidden="true"
    focusable="false"
  >
    {editorGlyphs[name]}
  </svg>
);
