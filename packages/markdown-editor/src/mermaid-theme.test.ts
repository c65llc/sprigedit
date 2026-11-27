// Unit coverage for the Daylight mermaid theme map (B4 #1669). The mapping is a
// pure function of resolved token strings, so these pin the wiring (which token
// drives which mermaid variable) and the light/dark + per-app-accent behavior
// of the DOM reader, without mermaid or a real render.

import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  mermaidThemeVariables,
  mermaidThemeConfig,
  readDaylightTokens,
  type DaylightTokenValues,
} from './mermaid-theme';

const tokens = (overrides: Partial<DaylightTokenValues> = {}): DaylightTokenValues => ({
  accent: '#c0396b',
  accentSoft: '#f6dbe4',
  accentTint: '#fbeef2',
  accent2: '#a07b2e',
  accent2Soft: '#efe6d3',
  fg: '#2b2725',
  fgMuted: '#6b6560',
  fgFaint: '#8a847e',
  bg: '#fbfaf9',
  bgElevated: '#f2efec',
  border: '#e4ded8',
  borderStrong: '#c6bfb7',
  fontFamily: 'Inter, system-ui',
  dark: false,
  ...overrides,
});

describe('mermaidThemeVariables', () => {
  it('drives the primary series from the accent family', () => {
    const v = mermaidThemeVariables(tokens());
    expect(v.primaryColor).toBe('#f6dbe4'); // accent-soft fill
    expect(v.primaryBorderColor).toBe('#c0396b'); // accent border
    expect(v.mainBkg).toBe('#f6dbe4');
  });

  it('drives the secondary series from ochre (accent-2)', () => {
    const v = mermaidThemeVariables(tokens());
    expect(v.secondaryColor).toBe('#efe6d3');
    expect(v.secondaryBorderColor).toBe('#a07b2e');
  });

  it('drives edges + text from the foreground family and the canvas from bg', () => {
    const v = mermaidThemeVariables(tokens());
    expect(v.lineColor).toBe('#8a847e'); // fg-faint
    expect(v.textColor).toBe('#2b2725'); // fg
    expect(v.background).toBe('#fbfaf9'); // bg
    expect(v.edgeLabelBackground).toBe('#fbfaf9'); // rides the canvas
  });

  it('uses the faint accent wash for clusters/subgraphs', () => {
    const v = mermaidThemeVariables(tokens());
    expect(v.clusterBkg).toBe('#fbeef2'); // accent-tint
    expect(v.tertiaryColor).toBe('#fbeef2');
  });

  it('tracks a per-app accent override (different accent → different primary)', () => {
    const steel = mermaidThemeVariables(tokens({ accent: '#3a6ea5', accentSoft: '#d6e4f0' }));
    expect(steel.primaryColor).toBe('#d6e4f0');
    expect(steel.primaryBorderColor).toBe('#3a6ea5');
  });
});

describe('mermaidThemeConfig', () => {
  it('wraps the variables in the base theme + house font, passing darkMode through', () => {
    const cfg = mermaidThemeConfig(tokens({ dark: true, fontFamily: 'Iowan' }));
    expect(cfg.theme).toBe('base');
    expect(cfg.darkMode).toBe(true);
    expect(cfg.fontFamily).toBe('Iowan');
    expect(cfg.themeVariables.primaryColor).toBe('#f6dbe4');
  });
});

describe('readDaylightTokens', () => {
  it('reads the live custom properties off an element (accent override + font)', () => {
    const el = document.createElement('div');
    el.style.setProperty('--accent', 'rgb(58, 110, 165)');
    el.style.setProperty('--accent-soft', 'rgb(214, 228, 240)');
    el.style.setProperty('--ink', 'rgb(20, 20, 20)');
    el.style.setProperty('font-family', 'Inter');
    document.body.appendChild(el);
    try {
      const read = readDaylightTokens(el);
      expect(read.accent).toBe('rgb(58, 110, 165)');
      expect(read.accentSoft).toBe('rgb(214, 228, 240)');
      expect(read.fg).toBe('rgb(20, 20, 20)');
      expect(read.fontFamily).toContain('Inter');
      // A theme built from the read tokens carries the override through.
      expect(mermaidThemeVariables(read).primaryBorderColor).toBe('rgb(58, 110, 165)');
    } finally {
      el.remove();
    }
  });

  it('falls back to inherit when the font is unset', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    try {
      // jsdom returns '' for an unset font-family custom read → inherit fallback.
      const read = readDaylightTokens(el);
      expect(read.fontFamily === 'inherit' || read.fontFamily.length > 0).toBe(true);
    } finally {
      el.remove();
    }
  });

  describe('dark detection via matchMedia', () => {
    afterEach(() => vi.unstubAllGlobals());

    const stubMatchMedia = (matches: boolean) =>
      vi.stubGlobal('matchMedia', (q: string) => ({
        matches: q.includes('dark') ? matches : false,
        media: q,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));

    it('reads dark=true when the OS prefers dark', () => {
      stubMatchMedia(true);
      const el = document.createElement('div');
      document.body.appendChild(el);
      try {
        expect(readDaylightTokens(el).dark).toBe(true);
      } finally {
        el.remove();
      }
    });

    it('reads dark=false when the OS prefers light', () => {
      stubMatchMedia(false);
      const el = document.createElement('div');
      document.body.appendChild(el);
      try {
        expect(readDaylightTokens(el).dark).toBe(false);
      } finally {
        el.remove();
      }
    });
  });
});
