import { describe, it, expect, vi } from 'vitest';
import { rasterizeMermaidHtml, hasMermaidIsland } from './mermaid-export';
import type { MermaidApi } from './mermaid-frame-runtime';
import type { MermaidThemeConfig } from './mermaid-theme';

// Cover the default `import('./mermaid-loader')` path without the real library.
const mockMermaid: MermaidApi = {
  initialize: vi.fn(),
  render: vi.fn((_id: string, src: string) => Promise.resolve({ svg: `<svg data-src="${src.trim()}"></svg>` })),
};
vi.mock('./mermaid-loader', () => ({ loadMermaid: () => Promise.resolve(mockMermaid) }));

const theme: MermaidThemeConfig = { theme: 'base', darkMode: false, fontFamily: 'x', themeVariables: {} };

/** A mermaid fake that renders `src → <svg>`, or throws for a flagged source. */
const fake = (failOn?: string): MermaidApi => ({
  initialize: vi.fn(),
  render: vi.fn((_id: string, src: string) =>
    failOn !== undefined && src.includes(failOn)
      ? Promise.reject(new Error('parse error'))
      : Promise.resolve({ svg: `<svg data-diagram="${src.trim()}"></svg>` }),
  ),
});

describe('hasMermaidIsland', () => {
  it('detects a mermaid degrade island', () => {
    expect(hasMermaidIsland('<pre class="mermaid">flowchart</pre>')).toBe(true);
    expect(hasMermaidIsland("<pre class='foo mermaid'>x</pre>")).toBe(true);
    expect(hasMermaidIsland('<pre class="language-rust">x</pre>')).toBe(false);
    expect(hasMermaidIsland('<p>no diagrams here</p>')).toBe(false);
  });
});

describe('rasterizeMermaidHtml', () => {
  it('returns the html untouched (and never loads mermaid) when there is no island', async () => {
    const load = vi.fn();
    const html = '<h1>Title</h1><p>text</p>';
    expect(await rasterizeMermaidHtml(html, { theme, loadMermaid: load })).toBe(html);
    expect(load).not.toHaveBeenCalled();
  });

  it('replaces a mermaid island with an inline svg figure', async () => {
    const html = '<h2>Doc</h2><pre class="mermaid">flowchart LR\n A--&gt;B</pre><p>after</p>';
    const out = await rasterizeMermaidHtml(html, { theme, loadMermaid: () => Promise.resolve(fake()) });
    expect(out).toContain('<figure class="au-mermaid-export"><svg');
    // Serializers now escape `<`/`>` inside attribute values (HTML spec 2025; jsdom 31, Chrome 138).
    expect(out).toContain('data-diagram="flowchart LR\n A--&gt;B"');
    expect(out).not.toContain('<pre class="mermaid">');
    expect(out).toContain('<p>after</p>');
  });

  it('keeps the source island for a diagram that fails to render', async () => {
    const html = '<pre class="mermaid">good</pre><pre class="mermaid">BAD-boom</pre>';
    const out = await rasterizeMermaidHtml(html, { theme, loadMermaid: () => Promise.resolve(fake('BAD')) });
    expect(out).toContain('<figure class="au-mermaid-export"><svg data-diagram="good"');
    expect(out).toContain('<pre class="mermaid">BAD-boom</pre>');
  });

  it('round-trips a full standalone document', async () => {
    const html =
      '<!doctype html><html><head><title>T</title></head><body><pre class="mermaid">graph</pre></body></html>';
    const out = await rasterizeMermaidHtml(html, { theme, loadMermaid: () => Promise.resolve(fake()) });
    expect(out.startsWith('<!doctype html>')).toBe(true);
    expect(out).toContain('<title>T</title>');
    expect(out).toContain('<figure class="au-mermaid-export">');
  });

  it('defaults the theme to the live tokens and the loader to the real lazy import', async () => {
    const html = '<pre class="mermaid">flowchart</pre>';
    const out = await rasterizeMermaidHtml(html);
    expect(out).toContain('<figure class="au-mermaid-export"><svg data-src="flowchart"');
  });
});
