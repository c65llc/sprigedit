// The default theme's contract: `theme.css` gives a host with no Daylight a
// legible editor, so it must declare every custom property the editor reads.
//
// "The editor" is every `packages/markdown-editor*` package, not only this one:
// the React package carries CSS of its own (the outline rail, the inspector,
// the mode toggle) and a host that mounts it reads those properties too.
//
// A property counts as supplied when the theme declares it, or when the editor
// declares it itself — in its CSS (`--task-box: 16px`) or from script
// (`setProperty('--gutter-band-w', …)`). The two host knobs below are the only
// other exception, and the test pins the reason they are one.
//
// Reads are source text, not a browser: `var(--x` anywhere, plus a quoted
// `'--x'` in TypeScript (the Mermaid theme reads tokens with
// `getPropertyValue`). Comments are stripped first, because the sources talk
// about tokens in prose a great deal.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// vitest's cwd is this package (see sanitization-sink-guard.test.ts in the
// React package for why not `import.meta.url`).
const PACKAGE_DIR = process.cwd();
const PACKAGES_DIR = join(PACKAGE_DIR, '..');
const THEME_PATH = join(PACKAGE_DIR, 'src', 'theme.css');

/**
 * Per-render knobs a host writes onto an element (text zoom, the reading
 * column's width). The theme does not declare them: every read carries its own
 * fallback, so an unset knob is the default, and a `:root` value would only
 * restate that fallback in a second place.
 */
const HOST_KNOBS = ['--au-zoom', '--au-reading-width'];

const EDITOR_PACKAGES = readdirSync(PACKAGES_DIR).filter((name) => /^markdown-editor(-[a-z]+)?$/.test(name));

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const SOURCES = EDITOR_PACKAGES.flatMap((pkg) => walk(join(PACKAGES_DIR, pkg, 'src')))
  .filter((path) => /\.(css|ts|tsx)$/.test(path))
  .filter((path) => !/\.test\.tsx?$/.test(path) && path !== THEME_PATH);

const stripComments = (text: string, isCss: boolean): string => {
  const noBlocks = text.replace(/\/\*[\s\S]*?\*\//g, '');
  // A `//` comment, but not the `//` inside `'https://…'`.
  return isCss ? noBlocks : noBlocks.replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
};

const names = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].map((m) => m[1] as string);

const READ_VAR = /var\(\s*(--[\w-]+)/g;
const READ_TS_LITERAL = /['"`](--[a-z][\w-]*)['"`]/g;
const DECLARE_CSS = /(?:^|[{;\s])(--[\w-]+)\s*:/g;
const DECLARE_TS = /setProperty\(\s*['"`](--[\w-]+)['"`]/g;

const reads = new Set<string>();
const declaredByEditor = new Set<string>();
const sourceText = new Map<string, string>();
for (const path of SOURCES) {
  const isCss = path.endsWith('.css');
  const text = stripComments(readFileSync(path, 'utf8'), isCss);
  sourceText.set(path, text);
  names(text, READ_VAR).forEach((n) => reads.add(n));
  if (isCss) {
    names(text, DECLARE_CSS).forEach((n) => declaredByEditor.add(n));
  } else {
    names(text, READ_TS_LITERAL).forEach((n) => reads.add(n));
    names(text, DECLARE_TS).forEach((n) => declaredByEditor.add(n));
  }
}

// ── theme.css, parsed ────────────────────────────────────────────────────────

const themeSource = existsSync(THEME_PATH) ? stripComments(readFileSync(THEME_PATH, 'utf8'), true) : '';

/** The body of the first `{…}` block that starts at or after `from`. */
const blockAt = (text: string, from: number): string => {
  const open = text.indexOf('{', from);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i);
  }
  return '';
};

const declarations = (body: string): Map<string, string> => {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1] as string, (m[2] as string).trim());
  return out;
};

const layerIndex = themeSource.search(/@layer\s+sprig-defaults\s*\{/);
const layer = layerIndex < 0 ? '' : blockAt(themeSource, layerIndex);
const darkIndex = layer.search(/@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)/);
const darkMedia = darkIndex < 0 ? '' : blockAt(layer, darkIndex);
const lightLayer =
  darkIndex < 0 ? layer : layer.slice(0, darkIndex) + layer.slice(darkIndex).replace(`{${darkMedia}}`, '');
const lightRootIndex = lightLayer.search(/:root\s*\{/);
const light = declarations(lightRootIndex < 0 ? '' : blockAt(lightLayer, lightRootIndex));
const darkRootIndex = darkMedia.search(/:root\s*\{/);
const darkOverrides = declarations(darkRootIndex < 0 ? '' : blockAt(darkMedia, darkRootIndex));
const dark = new Map([...light, ...darkOverrides]);

const COLOUR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i;

// ── contrast (WCAG 2.x relative luminance) ───────────────────────────────────

const resolveValue = (scheme: Map<string, string>, name: string, depth = 0): string => {
  const value = scheme.get(name);
  if (value === undefined) throw new Error(`${name} is not declared in theme.css`);
  const alias = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value);
  if (alias && depth < 8) return resolveValue(scheme, alias[1] as string, depth + 1);
  return value;
};

const luminance = (hex: string): number => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`contrast needs a #rrggbb colour, got ${hex}`);
  const channel = (i: number) => {
    const c = parseInt((m[1] as string).slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
};

const contrast = (scheme: Map<string, string>, fg: string, bg: string): number => {
  const [a, b] = [luminance(resolveValue(scheme, fg)), luminance(resolveValue(scheme, bg))];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

/** Every property the editor sets as a text `color` somewhere. */
const TEXT_INKS = [
  '--ink',
  '--ink-muted',
  '--ink-faint',
  '--accent',
  '--accent-ink',
  '--link',
  '--hashtag-ink',
  '--danger',
  '--data',
  '--moss',
  '--warn-ink',
  '--nav-head-ink',
  '--nav-child-ink',
  '--label-amber',
  '--label-blue',
  '--label-clay',
  '--label-moss',
  '--label-plum',
  '--label-slate',
  '--label-teal',
];
/** Every fill that text sits on: the page, its panels, and the accent washes. */
const TEXT_GROUNDS = [
  '--surface',
  '--surface-raised',
  '--surface-sunken',
  '--accent-tint',
  '--accent-soft',
  '--inspector-value-hover-fill',
];
/** Text on its own coloured fill. */
const PAIRS: [string, string][] = [
  ['--accent-contrast', '--accent'],
  ['--warn-ink', '--warn-wash'],
  ['--danger', '--danger-soft'],
  ['--data', '--data-soft'],
];

describe('theme.css — the default theme for a host without Daylight', () => {
  it('finds the editor packages and their reads', () => {
    expect(EDITOR_PACKAGES).toEqual(expect.arrayContaining(['markdown-editor', 'markdown-editor-react']));
    // A sanity floor: if the scan broke, every later assertion is vacuous.
    expect(reads.size).toBeGreaterThan(60);
  });

  it('wraps everything in @layer sprig-defaults, so an unlayered host token always wins', () => {
    expect(layerIndex).toBeGreaterThanOrEqual(0);
    const outside = themeSource
      .replace(/@layer\s+sprig-defaults\s*\{/, '')
      .replace(layer, '')
      .replace(/[\s{}]/g, '');
    expect(outside).toBe('');
  });

  it('keeps the host-default-declarations marker, so the dangling-properties gate does not count it for the apps', () => {
    // Read raw: the marker lives in a comment, which `themeSource` strips.
    expect(readFileSync(THEME_PATH, 'utf8')).toContain('host-default-declarations');
  });

  it('declares every custom property the editor reads and does not declare itself', () => {
    const missing = [...reads]
      .filter((n) => !declaredByEditor.has(n) && !light.has(n) && !HOST_KNOBS.includes(n))
      .sort();
    expect(missing).toEqual([]);
  });

  it('declares nothing the editor does not read', () => {
    const unread = [...light.keys()].filter((n) => !reads.has(n)).sort();
    expect(unread).toEqual([]);
  });

  it('leaves the host knobs to the host: every read carries its own fallback', () => {
    for (const knob of HOST_KNOBS) {
      expect(light.has(knob)).toBe(false);
      const bare = new RegExp(`var\\(\\s*${knob}\\s*\\)`);
      const offenders = [...sourceText].filter(([, text]) => bare.test(text)).map(([path]) => path);
      expect(offenders).toEqual([]);
    }
  });

  it('sets every colour in the dark block too, and nothing the light block lacks', () => {
    const colours = [...light].filter(([, v]) => COLOUR_LITERAL.test(v)).map(([n]) => n);
    expect(colours.length).toBeGreaterThan(20);
    expect(colours.filter((n) => !darkOverrides.has(n))).toEqual([]);
    expect([...darkOverrides.keys()].filter((n) => !light.has(n))).toEqual([]);
  });

  it.each([
    ['light', light],
    ['dark', dark],
  ] as const)('keeps every text ink at 4.5:1 or better on every ground (%s)', (_scheme, scheme) => {
    const failures: string[] = [];
    const check = (fg: string, bg: string) => {
      const ratio = contrast(scheme, fg, bg);
      if (ratio < 4.5) failures.push(`${fg} on ${bg}: ${ratio.toFixed(2)}`);
    };
    for (const fg of TEXT_INKS) for (const bg of TEXT_GROUNDS) check(fg, bg);
    for (const [fg, bg] of PAIRS) check(fg, bg);
    expect(failures).toEqual([]);
  });

  it.each([
    ['light', light],
    ['dark', dark],
  ] as const)('keeps the strong edge (focus borders, rules) at 3:1 on the page (%s)', (_scheme, scheme) => {
    // WCAG 1.4.11: a focus border is a non-text indicator, so 3:1, not 4.5.
    expect(contrast(scheme, '--edge-strong', '--surface')).toBeGreaterThanOrEqual(3);
  });
});
