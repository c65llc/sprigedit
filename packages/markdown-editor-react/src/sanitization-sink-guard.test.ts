// packages/markdown-editor-react/src/sanitization-sink-guard.test.ts
//
// #763 — sanitization-boundary guard for the markdown render path.
//
// Markdown sanitization is correct *because* every render path terminates at a
// sanitization boundary: the read surface runs DOMPurify (markdown.tsx) and the
// host's renderer disables raw-HTML passthrough (`html:false`).
// Once content is shared/synced between users (CRDT v2) that invariant becomes
// load-bearing across a trust boundary.
//
// This test FAILS if a new HTML sink — `dangerouslySetInnerHTML` or a raw
// `.innerHTML =` assignment — is introduced into the editor packages without
// being explicitly accounted for as audited. The convention: every sink site
// must carry an `audited-sink` marker on the assignment line OR the line
// immediately above it, documenting why the injected HTML is safe (DOMPurify
// output, host-sanitized inline HTML, or a trusted constant). A new sink with no
// marker trips the guard, forcing the author to either route through a
// sanitization boundary or justify the trust in the marker comment.
//
// Reads source as text (rather than relying on a lint rule) so the guard travels
// with the package and runs in CI with this package's tests.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it, expect } from 'vitest';

// Resolve from the package root (vitest's cwd) rather than `import.meta.url`:
// the react/jsdom transform rewrites `import.meta.url` to a non-`file:` scheme,
// so `fileURLToPath` would throw. `process.cwd()` is this package under both
// `vitest run` and the package's `test` script. The guard scans this package's
// sources AND the framework-free core's, which hold most of the render path; the
// core is found the way Node resolves it, so the scan follows the dependency.
const REACT_DIR = join(process.cwd(), 'src');
const CORE_DIR = join(
  dirname(createRequire(join(process.cwd(), 'package.json')).resolve('@sprigedit/markdown-editor/package.json')),
  'src',
);

// Matches React's `dangerouslySetInnerHTML` and a raw `.innerHTML =` OR
// `.innerHTML +=` write (both are HTML sinks), but not a comparison (`==`/`===`)
// or a read (`x = el.innerHTML`).
const SINK_RE = /dangerouslySetInnerHTML|\.innerHTML\s*\+?=(?!=)/;
const MARKER = 'audited-sink';

// A line that is purely a comment (JSDoc continuation, block or line comment)
// can name a sink in prose without being one. The marker convention lives on
// real code lines, so prose mentions are not sinks.
const isCommentLine = (text: string): boolean => /^\s*(\/\/|\*|\/\*)/.test(text);

interface Sink {
  readonly dir: string;
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir)
    .filter((f) => (f.endsWith('.ts') || f.endsWith('.tsx')) && !f.endsWith('.test.ts') && !f.endsWith('.test.tsx'))
    .sort();

const collectSinks = (): Sink[] => {
  const sinks: Sink[] = [];
  for (const dir of [CORE_DIR, REACT_DIR]) {
    for (const file of sourceFiles(dir)) {
      const lines = readFileSync(join(dir, file), 'utf8').split('\n');
      lines.forEach((text, i) => {
        if (SINK_RE.test(text) && !isCommentLine(text)) sinks.push({ dir, file, line: i + 1, text: text.trim() });
      });
    }
  }
  return sinks;
};

// A sink is audited when the marker appears on its own line or the line directly
// above it.
const isAudited = (sink: Sink): boolean => {
  const lines = readFileSync(join(sink.dir, sink.file), 'utf8').split('\n');
  const own = lines[sink.line - 1] ?? '';
  const above = lines[sink.line - 2] ?? '';
  return own.includes(MARKER) || above.includes(MARKER);
};

describe('markdown HTML sink guard (#763)', () => {
  const sinks = collectSinks();

  it('finds the known markdown render sinks (guard is actually scanning)', () => {
    // Sanity check: if this drops to zero the regex/scope silently broke and the
    // guard would pass vacuously. markdown.tsx (DOMPurify read surface) is the
    // load-bearing one and must always be present.
    expect(sinks.length).toBeGreaterThan(0);
    expect(sinks.some((s) => s.file === 'markdown.tsx')).toBe(true);
    // ...and the core's sinks (table widget, find bar, …) are in scope too.
    expect(sinks.some((s) => s.dir === CORE_DIR)).toBe(true);
  });

  it('the DOMPurify boundary stays load-bearing on the read surface', () => {
    const md = readFileSync(join(REACT_DIR, 'markdown.tsx'), 'utf8');
    expect(md).toMatch(/DOMPurify\.sanitize\(/);
    // The sink and the sanitize call live in the same file — the boundary can't
    // be bypassed by feeding unsanitized HTML to dangerouslySetInnerHTML.
    expect(md).toMatch(/dangerouslySetInnerHTML/);
  });

  it('every HTML sink in the markdown packages is an audited boundary', () => {
    const unaudited = sinks.filter((s) => !isAudited(s));
    const detail = unaudited.map((s) => `  ${s.file}:${s.line}  ${s.text}`).join('\n');
    expect(
      unaudited,
      `Unaudited HTML sink(s) found in the markdown render path.\n` +
        `Route the HTML through DOMPurify (or a host-sanitized renderer), then add an\n` +
        `'${MARKER}' marker comment on or directly above the assignment explaining the\n` +
        `trust source. Offending sites:\n${detail}`,
    ).toEqual([]);
  });
});
