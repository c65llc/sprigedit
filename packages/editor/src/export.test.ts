// Export-to-dialect through the wasm bridge (B5, #1633). The exhaustive
// degrade-table coverage lives in the crate's unit tests
// (`crates/amicus-editor/src/export.rs`); these assert the JS glue — the
// `exportDocument` wrapper, its defaults merge, and that each dialect +
// nested-record opts shape crosses the wasm boundary intact.

import { describe, it, expect } from 'vitest';
import { initEditorCoreSyncForTests } from './test-init';

initEditorCoreSyncForTests();

import { exportDocument, defaultExportOpts } from './index';

describe('exportDocument', () => {
  it('GFM export of pure-GFM input is byte-stable', async () => {
    const src = '# Title\n\nSome **bold** and ~~struck~~.\n\n- [ ] task\n\n| a |\n| - |\n| 1 |\n';
    await expect(exportDocument(src, 'gfm')).resolves.toBe(src);
  });

  it('CommonMark degrades strike, tables, and soft breaks', async () => {
    const out = await exportDocument('soft\nbreak with ~~gone~~\n\n| a |\n| - |\n| 1 |', 'commonMark');
    expect(out).toContain('soft\\\nbreak');
    expect(out).toContain('<del>gone</del>');
    expect(out).toContain('<table>');
  });

  it('resolves wikilinks through the opts map and keeps unresolved verbatim', async () => {
    const opts = { wikilinks: [{ id: 'pg1', path: 'Guide.md', title: 'Guide' }] };
    await expect(exportDocument('See [[pg1]] and [[nope]].', 'gfm', opts)).resolves.toBe(
      'See [Guide](Guide.md) and [[nope]].',
    );
  });

  it('renders an XSS-safe HTML fragment and a standalone document', async () => {
    const fragment = await exportDocument('<script>x</script>\n\n#tag stays', 'html');
    expect(fragment).not.toContain('<script>');
    expect(fragment).toContain('#tag stays');
    const doc = await exportDocument('hello', 'html', { standalone: true, title: 'T' });
    expect(doc).toContain('<!doctype html>');
    expect(doc).toContain('<title>T</title>');
  });

  it('applies the image map under inline mode only', async () => {
    const imageMap = [{ src: 'a.png', replacement: 'data:image/png;base64,AA' }];
    await expect(exportDocument('![x](a.png)', 'gfm', { imageMode: 'inlineDataUri', imageMap })).resolves.toBe(
      '![x](data:image/png;base64,AA)',
    );
    // keepRef (the default) ignores the map.
    await expect(exportDocument('![x](a.png)', 'gfm', { imageMap })).resolves.toBe('![x](a.png)');
  });

  it('degrades a mermaid fence to a diagram island in HTML, verbatim in markdown (B4 #1672)', async () => {
    const src = '```mermaid\nflowchart LR\n  A --> B\n```';
    // HTML: a `<pre class="mermaid">` island carrying the escaped source.
    await expect(exportDocument(src, 'html')).resolves.toBe('<pre class="mermaid">flowchart LR\n  A --&gt; B\n</pre>');
    // Markdown targets keep the portable fence as the source of truth.
    await expect(exportDocument(src, 'gfm')).resolves.toBe(src);
    await expect(exportDocument(src, 'commonMark')).resolves.toBe(src);
  });

  it('defaultExportOpts is the neutral shape', () => {
    expect(defaultExportOpts()).toEqual({
      wikilinks: [],
      imageMode: 'keepRef',
      imageMap: [],
      softBreaks: 'dialectDefault',
      standalone: false,
    });
  });
});
