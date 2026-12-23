// Source ink (design 036 · R18). Source mode tints each role off the
// `--label-*` family at one of two intensities, FULL (default) or QUIET, chosen
// by a reader setting; weight survives on headings and strong in both. The
// role → ink TABLE is the core's (`crates/amicus-editor/src/source_ink.rs`,
// #2816), read from the core's own output (`source-ink-table.generated.json`,
// see `CORE_SOURCE_INK`); what is the web's own is only the Lezer tag each role rides on and the
// CSS name of each token.
//
// Nothing here is a literal: a hex would be a copy of a token, and the
// `Token values in comments` row says why that always rots. The eight
// `--label-*` roles exist for exactly this and are emitted to every shell, so a
// markdown file is tinted from one vocabulary on five homes.
//
// The web's highlighter is Lezer's markdown tree, not the core's
// `HighlightClass` — so the table is keyed on Lezer TAGS. Lezer folds every
// marker into one `processingInstruction`; the subtags below give the kinds the
// ruling tells apart (a quote mark is moss, an emphasis mark is faint) their own
// names, and `sourceInkTags` teaches the parser which node carries which. A
// subtag still matches a rule keyed on its parent, so nothing keyed on
// `processingInstruction` elsewhere loses its match.
//
// Two halves, on purpose. `sourceInkClasses` is a class-only highlighter: it
// NAMES each role on its span (`cm-src-quote-mark`) and paints nothing.
// `sourceInkTheme` paints, as an editor theme built from the same table. A
// theme rule carries the editor's own theme class, so it stands at two-class
// specificity — which is what lets moss on a quote mark win against the fence
// highlighter's single-class `au-hl-meta` (that highlighter files every
// `processingInstruction` as meta, markdown markers included) whichever
// stylesheet the page mounted last. And flipping the intensity swaps a theme
// rather than re-highlighting the document.
import { HighlightStyle } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import type { Extension } from '@codemirror/state';
import { Tag, styleTags, tags as t } from '@lezer/highlight';
import coreSourceInkTable from './source-ink-table.generated.json';

/** How much colour Source carries: every role, or markers only. */
export type SourceHighlighting = 'full' | 'quiet';

/**
 * The roles Source mode tints — Android's `SourceRole`, so a reader who moves
 * between homes meets one vocabulary. `tableCell`, `tag`, `mark`, `footnote`,
 * `frontmatterKey`/`Value` and `math` have no node in the commonmark tree the
 * web parses Source with; their inks are declared so the table stays total
 * over the vocabulary and lights up the day the tree can name them.
 */
export const SOURCE_ROLES = [
  'headingMarker',
  'headingText',
  'bold',
  'italic',
  'strike',
  'linkLabel',
  'linkUrl',
  'code',
  'fenceDelimiter',
  'quoteMark',
  'quoteText',
  'listMarker',
  'rule',
  'tableDelimiter',
  'tableCell',
  'tag',
  'mark',
  'superscript',
  'footnote',
  'frontmatterKey',
  'frontmatterValue',
  'math',
  'marker',
  'body',
] as const;

export type SourceRole = (typeof SOURCE_ROLES)[number];

/** One role's paint: a Daylight token for the colour, and what survives of weight and slant. */
export interface SourceInk {
  readonly color: string;
  readonly fontWeight?: string;
  readonly fontStyle?: string;
  readonly textDecoration?: string;
  readonly background?: string;
}

// The marker kinds, as subtags of Lezer's one marker tag.
const headingMark = Tag.define(t.processingInstruction);
const quoteMark = Tag.define(t.processingInstruction);
const listMark = Tag.define(t.processingInstruction);
const codeMark = Tag.define(t.processingInstruction);
const linkMark = Tag.define(t.processingInstruction);
const emphasisMark = Tag.define(t.processingInstruction);
const tableMark = Tag.define(t.processingInstruction);
const strikeMark = Tag.define(t.processingInstruction);
// Notation content (`^sup^`, `~sub~`), which Lezer gives no tag of its own.
const notation = Tag.define();

/**
 * Node → tag, for the parser. Names the commonmark base does not produce
 * (tables, strikethrough, super/subscript) are listed so they take their ink
 * the day the base grows them — `styleTags` ignores a name the grammar lacks.
 */
export const sourceInkTags = styleTags({
  HeaderMark: headingMark,
  QuoteMark: quoteMark,
  ListMark: listMark,
  CodeMark: codeMark,
  LinkMark: linkMark,
  EmphasisMark: emphasisMark,
  TableDelimiter: tableMark,
  StrikethroughMark: strikeMark,
  'Superscript/... Subscript/...': notation,
});

/**
 * A Daylight ink role by NAME — the core's `InkToken` (`crates/amicus-editor`,
 * `source_ink.rs`). Restated here rather than imported because the editor
 * stays decoupled from `@sprigedit/editor-wasm` (the convention `rich-mode.ts`
 * states); `INK_TOKEN_VAR` below is total over it, and `source-ink.test.ts`
 * fails on a token in the core's table that this union lacks.
 */
export type InkToken =
  | 'fg'
  | 'fgMuted'
  | 'fgFaint'
  | 'accent'
  | 'link'
  | 'hashtagFg'
  | 'labelAmber'
  | 'labelBlue'
  | 'labelClay'
  | 'labelMoss'
  | 'labelPlum'
  | 'labelSlate'
  | 'labelTeal';

/** A wash behind a run, by name — the core's `WashToken`. */
export type WashToken = 'accent2Soft';

/** One role's ink at one intensity, in the core's shape (`SourceInkStyle`). */
export interface CoreSourceInk {
  readonly ink: InkToken;
  readonly weight?: number;
  readonly italic: boolean;
  readonly strike: boolean;
  readonly wash?: WashToken;
}

/** One row of the core's table (`SourceInkRow`). */
interface CoreSourceInkRow {
  readonly role: SourceRole;
  readonly full: CoreSourceInk;
  readonly quiet: CoreSourceInk;
}

/**
 * The web's name for each Daylight ink role: `--ink` for `fg`, `--accent-ink`
 * for the accent as TEXT (022 · 1f), `--hashtag-ink` for `hashtagFg`.
 */
export const INK_TOKEN_VAR: Record<InkToken, string> = {
  fg: 'var(--ink)',
  fgMuted: 'var(--ink-muted)',
  fgFaint: 'var(--ink-faint)',
  accent: 'var(--accent-ink)',
  link: 'var(--link)',
  hashtagFg: 'var(--hashtag-ink)',
  labelAmber: 'var(--label-amber)',
  labelBlue: 'var(--label-blue)',
  labelClay: 'var(--label-clay)',
  labelMoss: 'var(--label-moss)',
  labelPlum: 'var(--label-plum)',
  labelSlate: 'var(--label-slate)',
  labelTeal: 'var(--label-teal)',
};

/** The web's name for each wash: `--data-soft` is the ochre `accent-2-soft`. */
export const WASH_TOKEN_VAR: Record<WashToken, string> = {
  accent2Soft: 'var(--data-soft)',
};

/**
 * The suite's role → ink table, as the core states it (`source_ink`, 036 ·
 * R18: "the role → hue mapping lives once"). Nobody authors it here: it is
 * the core's `sourceInkTable()` written out verbatim to
 * `source-ink-table.generated.json` by `source-ink.test.ts` (a vitest file
 * snapshot — `pnpm -F @sprigedit/markdown-editor exec vitest run -u src/source-ink`
 * rewrites it). It is read from a committed file rather than from the wasm
 * because the table must be synchronous at module load and the core boots
 * asynchronously; the snapshot is what keeps the file the core's answer
 * rather than a second authority — change a cell in the core and the test
 * fails until the file is regenerated.
 */
export const CORE_SOURCE_INK: Record<SourceRole, { readonly full: CoreSourceInk; readonly quiet: CoreSourceInk }> =
  Object.fromEntries(
    (coreSourceInkTable as { readonly rows: readonly CoreSourceInkRow[] }).rows.map((row) => [
      row.role,
      { full: row.full, quiet: row.quiet },
    ]),
  ) as Record<SourceRole, { readonly full: CoreSourceInk; readonly quiet: CoreSourceInk }>;

/** A core ink resolved to the web's tokens and CSS properties. */
export const cssInk = (core: CoreSourceInk): SourceInk => ({
  color: INK_TOKEN_VAR[core.ink],
  ...(core.weight !== undefined ? { fontWeight: String(core.weight) } : {}),
  ...(core.italic ? { fontStyle: 'italic' } : {}),
  ...(core.strike ? { textDecoration: 'line-through' } : {}),
  ...(core.wash !== undefined ? { background: WASH_TOKEN_VAR[core.wash] } : {}),
});

/**
 * Role → Lezer tag, the web's own half: which node of the commonmark tree
 * carries each role. `null` is a role the tree cannot name yet.
 */
const SOURCE_TAGS: Record<SourceRole, Tag | readonly Tag[] | null> = {
  headingMarker: headingMark,
  headingText: t.heading,
  bold: t.strong,
  italic: t.emphasis,
  strike: t.strikethrough,
  linkLabel: t.link,
  linkUrl: t.url,
  code: t.monospace,
  fenceDelimiter: codeMark,
  quoteMark: quoteMark,
  quoteText: t.quote,
  listMarker: listMark,
  rule: t.contentSeparator,
  tableDelimiter: tableMark,
  tableCell: null,
  tag: null,
  mark: null,
  superscript: notation,
  footnote: null,
  frontmatterKey: null,
  frontmatterValue: null,
  math: null,
  // The markers that only ever recede: emphasis, link and strike delimiters,
  // and whatever else Lezer files under its one marker tag (a hard break).
  marker: [emphasisMark, linkMark, strikeMark, t.processingInstruction],
  // Prose inherits the editor's `--ink`; no rule, so no span per paragraph.
  body: null,
};

/**
 * Role → tag and paint at both intensities: the web's tag for the role, and
 * the core's ink resolved to the web's tokens. Since #2816 the web keeps no
 * paint decisions of its own — the cells it used to differ on (heading text
 * at 700 rather than 600, QUIET code in `--ink-muted`) now follow the core.
 */
export const SOURCE_INK: Record<
  SourceRole,
  { readonly tag: Tag | readonly Tag[] | null; readonly full: SourceInk; readonly quiet: SourceInk }
> = Object.fromEntries(
  SOURCE_ROLES.map((role) => [
    role,
    {
      tag: SOURCE_TAGS[role],
      full: cssInk(CORE_SOURCE_INK[role].full),
      quiet: cssInk(CORE_SOURCE_INK[role].quiet),
    },
  ]),
) as Record<
  SourceRole,
  { readonly tag: Tag | readonly Tag[] | null; readonly full: SourceInk; readonly quiet: SourceInk }
>;

/** The class a role's span carries in Source mode: `cm-src-quote-mark`. */
export const sourceRoleClass = (role: SourceRole): string =>
  `cm-src-${role.replace(/[A-Z]/g, (upper) => `-${upper.toLowerCase()}`)}`;

const TAGGED_ROLES = SOURCE_ROLES.filter((role) => SOURCE_INK[role].tag !== null);

/**
 * The NAMING half: one class per tagged role, no styling. A class-only entry
 * adds no CSS of its own, so this highlighter can stay mounted while the
 * intensity changes underneath it.
 */
export const sourceInkClasses: HighlightStyle = HighlightStyle.define(
  TAGGED_ROLES.map((role) => ({ tag: SOURCE_INK[role].tag as Tag | readonly Tag[], class: sourceRoleClass(role) })),
);

/** The theme spec for one intensity — the table, as `& .cm-src-*` rules. */
export const sourceInkThemeSpec = (intensity: SourceHighlighting): Record<string, Record<string, string>> =>
  Object.fromEntries(
    TAGGED_ROLES.map((role) => {
      const ink = SOURCE_INK[role][intensity];
      return [
        `& .${sourceRoleClass(role)}`,
        {
          color: ink.color,
          ...(ink.fontWeight !== undefined ? { fontWeight: ink.fontWeight } : {}),
          ...(ink.fontStyle !== undefined ? { fontStyle: ink.fontStyle } : {}),
          ...(ink.textDecoration !== undefined ? { textDecoration: ink.textDecoration } : {}),
          ...(ink.background !== undefined ? { backgroundColor: ink.background } : {}),
        },
      ];
    }),
  );

// One theme per intensity, built once: a theme owns a stylesheet, and a fresh
// one per reconfigure would mount a new sheet every time the reader flipped
// the setting.
const THEMES: Record<SourceHighlighting, Extension> = {
  full: EditorView.theme(sourceInkThemeSpec('full')),
  quiet: EditorView.theme(sourceInkThemeSpec('quiet')),
};

/**
 * The PAINTING half for one intensity: the theme, and a `data-source-ink`
 * attribute on the editor root so a capture or a test can read which
 * intensity is on without computing a style.
 */
export const sourceInkTheme = (intensity: SourceHighlighting): Extension => [
  THEMES[intensity],
  EditorView.editorAttributes.of({ 'data-source-ink': intensity }),
];
