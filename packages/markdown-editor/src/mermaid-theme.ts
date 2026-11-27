// The Daylight mermaid theme (B4 #1669) — mermaid's `themeVariables` derived
// from the platform's Daylight design tokens, so a rendered diagram wears the
// same house style (and the same per-app accent) as everything around it, in
// both light and dark.
//
// mermaid re-colors a diagram through `mermaid.initialize({ theme: 'base',
// themeVariables })`; on the `base` theme every surface color is driven by a
// small set of variables. This module is the single mapping from Daylight →
// those variables. It is deliberately **pure**: `mermaidThemeVariables` takes a
// resolved token record (plain color strings) and returns the theme object, so
// it unit-tests without a DOM and without mermaid. The DOM adapter
// (`readDaylightTokens`) reads the live computed values off an element, so the
// theme automatically tracks the active appearance (light/dark via the
// `prefers-color-scheme` block in tokens.css) and the app accent (the
// `[data-app="…"]` subtree override) — re-read it on an appearance change and
// re-initialize mermaid to re-theme.
//
// CSP note (B4 spike #1668): these are plain CSS color strings handed to mermaid
// as configuration. Mermaid runs inside the sandboxed, same-origin render frame
// (its own scoped CSP, no network) — the theme crosses the postMessage boundary
// as data, never as injected style, so the house style needs no CSP change.

/**
 * The Daylight tokens the mermaid theme consumes, as **resolved** color strings
 * (whatever `getComputedStyle().getPropertyValue` returns for the custom
 * property — an `oklch(…)`, `#rrggbb`, or `rgb(…)` string; mermaid passes them
 * straight through to SVG `fill`/`stroke`, which accept any CSS color).
 *
 * Names mirror the `--token` they come from (the host design system's tokens):
 * the accent family drives node fills/borders, the foreground family drives
 * text + edges, the background family drives the canvas + clusters.
 */
export interface DaylightTokenValues {
  /** `--accent` — primary node border + primary series stroke. */
  readonly accent: string;
  /** `--accent-soft` — primary node fill (tinted accent). */
  readonly accentSoft: string;
  /** `--accent-tint` — faintest accent wash (clusters / subgraphs). */
  readonly accentTint: string;
  /** `--data` (ochre) — the secondary data-viz series. */
  readonly accent2: string;
  /** `--data-soft` — the secondary series fill. */
  readonly accent2Soft: string;
  /** `--ink` — primary diagram text. */
  readonly fg: string;
  /** `--ink-muted` — secondary/label text. */
  readonly fgMuted: string;
  /** `--ink-faint` — edges + faint lines. */
  readonly fgFaint: string;
  /** `--surface` — the diagram canvas background. */
  readonly bg: string;
  /** `--surface-raised` — a raised surface (note/actor fills). */
  readonly bgElevated: string;
  /** `--edge` — hairline dividers (edge labels, grid). */
  readonly border: string;
  /** `--edge-strong` — a stronger structural line. */
  readonly borderStrong: string;
  /** The resolved `font-family` for diagram text (Daylight body face). */
  readonly fontFamily: string;
  /** Whether the active appearance is dark (drives mermaid's `darkMode`). */
  readonly dark: boolean;
}

/**
 * A mermaid `themeVariables` object (the subset Daylight drives). Typed loosely
 * as a string map so it hands straight to `mermaid.initialize` without pinning
 * a mermaid version's exact variable union.
 */
export type MermaidThemeVariables = Readonly<Record<string, string>>;

/** The mermaid init config Daylight produces: the `base` theme + our variables. */
export interface MermaidThemeConfig {
  readonly theme: 'base';
  readonly darkMode: boolean;
  readonly fontFamily: string;
  readonly themeVariables: MermaidThemeVariables;
}

/**
 * Map resolved Daylight tokens → mermaid `themeVariables` (pure). Every diagram
 * type reads from these `base`-theme variables: `primary*` clothe the default
 * node (accent family), `secondary*`/`tertiary*` clothe alternate series (ochre
 * + accent tint), `lineColor`/`textColor` drive edges + text (foreground
 * family), and `background`/cluster vars drive the canvas. mermaid derives the
 * shades it needs (hover, borders) from these via its own color math.
 */
export const mermaidThemeVariables = (tokens: DaylightTokenValues): MermaidThemeVariables => ({
  // Canvas.
  background: tokens.bg,
  mainBkg: tokens.accentSoft,
  // Primary series — the default node: accent-soft fill, accent border,
  // `--ink` ink so a label reads on the accent tint.
  primaryColor: tokens.accentSoft,
  primaryBorderColor: tokens.accent,
  primaryTextColor: tokens.fg,
  // Secondary series — ochre (`--data`), the data-viz counterpoint.
  secondaryColor: tokens.accent2Soft,
  secondaryBorderColor: tokens.accent2,
  secondaryTextColor: tokens.fg,
  // Tertiary — the faint accent wash used for clusters/subgraphs.
  tertiaryColor: tokens.accentTint,
  tertiaryBorderColor: tokens.border,
  tertiaryTextColor: tokens.fgMuted,
  // Edges + generic lines: faint foreground, house hairline strength.
  lineColor: tokens.fgFaint,
  // Text.
  textColor: tokens.fg,
  titleColor: tokens.fg,
  // Notes / actors (sequence, class) — a raised surface with muted ink.
  noteBkgColor: tokens.bgElevated,
  noteBorderColor: tokens.border,
  noteTextColor: tokens.fgMuted,
  // Clusters / subgraphs.
  clusterBkg: tokens.accentTint,
  clusterBorder: tokens.border,
  // Edge labels ride the canvas so the line reads through.
  edgeLabelBackground: tokens.bg,
  // Node label ink on the accent fill.
  nodeTextColor: tokens.fg,
  // Structural grid (gantt, etc.).
  gridColor: tokens.border,
  // A neutral strong line where mermaid wants one.
  border1: tokens.borderStrong,
  border2: tokens.border,
});

/**
 * The full mermaid init config for the active Daylight appearance: `base`
 * theme + Daylight variables + the house font. `darkMode` is passed through so
 * mermaid's internal shade math lightens (dark) vs. darkens (light) correctly.
 */
export const mermaidThemeConfig = (tokens: DaylightTokenValues): MermaidThemeConfig => ({
  theme: 'base',
  darkMode: tokens.dark,
  fontFamily: tokens.fontFamily,
  themeVariables: mermaidThemeVariables(tokens),
});

/**
 * Read one computed CSS value off `style`, trimmed (`''` when unset). Works for
 * custom properties (`--accent`) and standard properties (`font-family`) alike.
 */
const cssVar = (style: CSSStyleDeclaration, name: string): string => style.getPropertyValue(name).trim();

/**
 * Read the live Daylight tokens off an element's computed style — the DOM
 * adapter for {@link mermaidThemeVariables}. Because it reads *computed*
 * values, it captures the active appearance (light/dark) and the nearest
 * `[data-app]` accent override automatically. Call it against the element the
 * diagram sits under (so a per-app accent applies), then feed the result to
 * `mermaidThemeConfig`. Re-read + re-initialize mermaid on an appearance change.
 */
export const readDaylightTokens = (el: Element): DaylightTokenValues => {
  const style = getComputedStyle(el);
  const dark =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false;
  return {
    accent: cssVar(style, '--accent'),
    accentSoft: cssVar(style, '--accent-soft'),
    accentTint: cssVar(style, '--accent-tint'),
    accent2: cssVar(style, '--data'),
    accent2Soft: cssVar(style, '--data-soft'),
    fg: cssVar(style, '--ink'),
    fgMuted: cssVar(style, '--ink-muted'),
    fgFaint: cssVar(style, '--ink-faint'),
    bg: cssVar(style, '--surface'),
    bgElevated: cssVar(style, '--surface-raised'),
    border: cssVar(style, '--edge'),
    borderStrong: cssVar(style, '--edge-strong'),
    fontFamily: cssVar(style, 'font-family') || 'inherit',
    dark,
  };
};
