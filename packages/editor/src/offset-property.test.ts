// Unicode property tests for the char→UTF-16 offset adapter (#1815).
//
// The Rust core emits CHARACTER (Unicode-scalar) offsets; this package's
// `offset.ts` adapts them to CodeMirror's UTF-16 positions, and AmicusShell's
// `RichPresentation.swift` re-implements the same adaptation for NSRange. Each
// side pins its adapter against its platform's NATIVE UTF-16 length computation
// over generated Unicode — combining marks, ZWJ emoji, astral codepoints, mixed
// scripts, lone surrogates — so if either adapter (or the core's char-unit
// contract) drifts, a test fails NAMING the string. The Rust-side analogue is
// `crates/amicus-editor/tests/rich_projection_property.rs`.
//
// No fast-check dependency exists in this repo; per the `archive-fuzz.test.ts`
// precedent this uses a seeded mulberry32 PRNG, so every failure reproduces
// deterministically from the seed baked into the test.

import { describe, it, expect } from 'vitest';
import { richProjection, sourceToRich, richToSource, type RichProjection } from '@sprigedit/editor-wasm';
import { toCmBlocks, toCmRange, toCharRange, toCmSpans, toCmRichProjection } from './offset';
import { initEditorCoreSyncForTests } from './test-init';

initEditorCoreSyncForTests();

// ── Seeded PRNG (mulberry32 — the archive-fuzz.test.ts pattern) ─────────────
const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const pick = <T>(rand: () => number, xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
const int = (rand: () => number, maxExclusive: number): number => Math.floor(rand() * maxExclusive);

// Unicode atoms the adapter historically under-tested: combining marks (attached
// and lone), ZWJ emoji, skin tones, astral letters, mixed scripts, plus ASCII
// and markdown punctuation so delimiters land next to the hard cases.
const ATOMS: readonly string[] = [
  'plain',
  'x',
  ' ',
  'e\u0301', // e + COMBINING ACUTE ACCENT
  'o\u0308\u0323', // o + diaeresis + dot below (stacked combining)
  '\u0301', // lone combining mark
  '\u0938\u094D\u0924\u0947', // Devanagari cluster (ste)
  '\u{1F469}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}', // ZWJ family emoji
  '\u{1F3F3}\uFE0F\u200D\u{1F308}', // rainbow flag: base + VS16 + ZWJ + astral
  '\u{1F44D}\u{1F3FD}', // thumbs up + skin-tone modifier
  '\u200D', // lone ZWJ
  '\u{1F4A1}', // astral emoji
  '\u{1D518}', // astral mathematical letter
  '\u{13000}', // astral hieroglyph
  '\u0645\u0631\u062D\u0628\u0627', // Arabic (RTL)
  '\u3053\u3093\u306B\u3061\u306F', // Hiragana
  '\uD55C\uAE00', // Hangul
  '\u03A9\u03C0', // Greek
  '*',
  '`',
  '[',
  ']',
  '#',
  '>',
  '-',
  '~',
];

// Lone surrogates ARE representable in JS strings (CM documents can hold them);
// only the pure-adapter suites include them — the wasm boundary transcodes to
// UTF-8, which would replace them and change the string under test.
const LONE_SURROGATES: readonly string[] = ['\uD83D', '\uDC69'];

const randomString = (rand: () => number, atoms: readonly string[], maxAtoms = 12): string => {
  const n = int(rand, maxAtoms);
  let s = '';
  for (let i = 0; i < n; i++) s += pick(rand, atoms);
  return s;
};

/** Code points of `s` as the adapter (and Rust `chars()`) counts them. */
const codePoints = (s: string): string[] => Array.from(s);

/**
 * The ORACLE: the platform's native UTF-16 length of the first `charOffset`
 * code points — built by materializing the prefix as a real string and asking
 * the engine for `.length`, independent of the adapter's incremental walk.
 */
const nativeUtf16 = (s: string, charOffset: number): number => {
  const cps = codePoints(s);
  return cps.slice(0, Math.min(Math.max(charOffset, 0), cps.length)).join('').length;
};

/** A random char-boundary [start, end) range into `s` (may hit the ends). */
const randomCharRange = (rand: () => number, s: string): { start: number; end: number } => {
  const n = codePoints(s).length;
  const a = int(rand, n + 1);
  const b = int(rand, n + 1);
  return { start: Math.min(a, b), end: Math.max(a, b) };
};

const ITERATIONS = 400;

// ── The pure adapter vs the platform's native UTF-16 computation ────────────

describe('offset adapter vs native UTF-16 (seeded Unicode fuzz, lone surrogates included)', () => {
  it('toCmRange matches the native UTF-16 prefix length at every char boundary', () => {
    const rand = mulberry32(0x1815_0001);
    const atoms = [...ATOMS, ...LONE_SURROGATES];
    for (let i = 0; i < ITERATIONS; i++) {
      const s = randomString(rand, atoms);
      const r = randomCharRange(rand, s);
      const cm = toCmRange(r, s);
      expect(cm, `toCmRange(${JSON.stringify(r)}) diverged from native UTF-16 on ${JSON.stringify(s)}`).toEqual({
        start: nativeUtf16(s, r.start),
        end: nativeUtf16(s, r.end),
      });
    }
  });

  it('toCmBlocks and toCmSpans apply the identical conversion', () => {
    const rand = mulberry32(0x1815_0002);
    const atoms = [...ATOMS, ...LONE_SURROGATES];
    for (let i = 0; i < ITERATIONS; i++) {
      const s = randomString(rand, atoms);
      const r = randomCharRange(rand, s);
      const want = { start: nativeUtf16(s, r.start), end: nativeUtf16(s, r.end) };
      expect(
        toCmBlocks([{ sourceRange: r, kind: 'paragraph' }], s),
        `toCmBlocks diverged from native UTF-16 on ${JSON.stringify(s)}`,
      ).toEqual([{ ...want, kind: 'paragraph' }]);
      expect(
        toCmSpans([{ range: r, kind: 'bodyText' }], s),
        `toCmSpans diverged from native UTF-16 on ${JSON.stringify(s)}`,
      ).toEqual([{ ...want, kind: 'bodyText' }]);
    }
  });

  it('toCharRange inverts toCmRange on every char-boundary range', () => {
    const rand = mulberry32(0x1815_0003);
    const atoms = [...ATOMS, ...LONE_SURROGATES];
    for (let i = 0; i < ITERATIONS; i++) {
      const s = randomString(rand, atoms);
      const r = randomCharRange(rand, s);
      expect(
        toCharRange(toCmRange(r, s), s),
        `toCharRange∘toCmRange is not the identity on ${JSON.stringify(s)}`,
      ).toEqual(r);
    }
  });

  it('toCharRange rounds arbitrary UTF-16 offsets UP to the next char boundary', () => {
    const rand = mulberry32(0x1815_0004);
    const atoms = [...ATOMS, ...LONE_SURROGATES];
    for (let i = 0; i < ITERATIONS; i++) {
      const s = randomString(rand, atoms);
      // Arbitrary (possibly mid-surrogate, possibly out-of-range) UTF-16 offsets.
      const u = { start: int(rand, s.length + 3), end: int(rand, s.length + 3) };
      const c = toCharRange(u, s);
      for (const [unit, char] of [
        [u.start, c.start],
        [u.end, c.end],
      ] as const) {
        const clamped = Math.min(unit, s.length);
        const msg = `toCharRange(${unit}) → ${char} is not the tight boundary on ${JSON.stringify(s)}`;
        // The mapped boundary sits at or after the offset…
        expect(nativeUtf16(s, char), msg).toBeGreaterThanOrEqual(clamped);
        // …and is the TIGHTEST such boundary (the previous one is strictly before).
        if (char > 0) expect(nativeUtf16(s, char - 1), msg).toBeLessThan(clamped);
      }
    }
  });
});

// ── Cross-validation against the SHIPPED wasm core's char-unit contract ─────

/** A generated markdown block whose content is skewed toward hard Unicode. */
const randomBlock = (rand: () => number): string => {
  const prefix = pick(rand, ['', '', '# ', '### ', '> ', '- ', '* ', '12. ', '- [ ] ', '- [x] '] as const);
  const wrap = pick(rand, ['none', 'none', 'bold', 'italic', 'strike', 'code', 'link'] as const);
  const inner = randomString(rand, ATOMS, 8);
  const styled =
    wrap === 'bold'
      ? `**${inner}**`
      : wrap === 'italic'
        ? `*${inner}*`
        : wrap === 'strike'
          ? `~~${inner}~~`
          : wrap === 'code'
            ? `\`${inner}\``
            : wrap === 'link'
              ? `[${inner}](https://x.example)`
              : inner;
  return `${prefix}${styled}${randomString(rand, ATOMS, 4)}`;
};

describe('wasm rich_projection cross-validation (core char offsets → CM UTF-16)', () => {
  const opts = {
    tabWidth: 4,
    taskCapture: false,
    marksNotation: false,
    inlineMath: false,
    docStart: false,
    footnoteLabels: [],
  };

  it('core offsets are char units and the CM adaptation matches native UTF-16', () => {
    const rand = mulberry32(0x1815_0005);
    for (let i = 0; i < ITERATIONS; i++) {
      const s = randomBlock(rand);
      const p: RichProjection = richProjection(s, opts);
      const named = JSON.stringify(s);

      // The char-unit contract both adapters assume: sourceLen/richLen count
      // code points (a switch to bytes or UTF-16 units fails here by name).
      expect(p.sourceLen, `core sourceLen is not the code-point count of ${named}`).toBe(codePoints(s).length);
      expect(p.richLen, `core richLen is not the code-point count of its text for ${named}`).toBe(
        codePoints(p.text).length,
      );

      // Adapter output equals the native oracle on EVERY run boundary, and the
      // converted runs stay contiguous over [0, s.length] in UTF-16.
      const cm = toCmRichProjection(p, s);
      let u16pos = 0;
      for (let j = 0; j < p.runs.length; j++) {
        const core = p.runs[j];
        const run = cm.runs[j];
        if (core === undefined || run === undefined) throw new Error(`run count mismatch for ${named}`);
        expect(run.start, `run ${j} start diverged from native UTF-16 on ${named}`).toBe(
          nativeUtf16(s, core.source.start),
        );
        expect(run.end, `run ${j} end diverged from native UTF-16 on ${named}`).toBe(nativeUtf16(s, core.source.end));
        expect(run.start, `UTF-16 run coverage broke at run ${j} of ${named}`).toBe(u16pos);
        u16pos = run.end;
      }
      expect(u16pos, `UTF-16 runs do not cover ${named}`).toBe(s.length);

      // Native UTF-16 slicing over the converted runs rebuilds the core's rich
      // text: the platform and the core agree on what every run contains.
      const rebuilt = cm.runs
        .map((r) => {
          if (r.kind === 'copied') return s.slice(r.start, r.end);
          if (r.kind === 'substituted') return r.text ?? '';
          return '';
        })
        .join('');
      expect(rebuilt, `UTF-16 slices do not rebuild the rich text of ${named}`).toBe(p.text);
    }
  });

  it('the core mapping round-trips through char offsets the adapter can convert', () => {
    const rand = mulberry32(0x1815_0006);
    for (let i = 0; i < 120; i++) {
      const s = randomBlock(rand);
      const p: RichProjection = richProjection(s, opts);
      const named = JSON.stringify(s);
      for (const run of p.runs) {
        if (run.kind !== 'copied') continue;
        for (let x = run.source.start; x < run.source.end; x++) {
          const r = sourceToRich(p, x);
          expect(richToSource(p, r), `core round-trip broke at char ${x} of ${named}`).toBe(x);
          // And the round-tripped offset is a convertible char boundary.
          expect(nativeUtf16(s, x) <= s.length, `char offset ${x} is not convertible to UTF-16 for ${named}`).toBe(
            true,
          );
        }
      }
    }
  });
});
