import { describe, it, expect, afterEach } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { visualMode, type VisualBlock } from './visual-mode';

// Integration of the rendered-block enhancement pass (#572/#573) with Visual
// mode: inactive code-fence blocks gain syntax token spans + chrome, image
// blocks gain decoration + fallback — and the document source never changes
// (round-trip losslessness). The renderer fake mirrors the markdown-it shapes
// the injected (DOMPurify-sanitized) `renderBlock` produces for these blocks.

const blockSegment = (source: string): VisualBlock[] => {
  const blocks: VisualBlock[] = [];
  let offset = 0;
  for (const chunk of source.split('\n\n')) {
    if (chunk.trim().length > 0) blocks.push({ start: offset, end: offset + chunk.length });
    offset += chunk.length + 2;
  }
  return blocks;
};

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** markdown-it-shaped rendering for the three block kinds these tests use. */
const renderBlock = (source: string): string => {
  const fence = /^```(\w+)\n([\s\S]*?)\n?```$/.exec(source);
  if (fence !== null) return `<pre><code class="language-${fence[1]}">${escapeHtml(fence[2] as string)}</code></pre>`;
  const image = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(source);
  if (image !== null) return `<p><img src="${image[2]}" alt="${image[1]}"></p>`;
  return `<p>${escapeHtml(source)}</p>`;
};

const mount = (doc: string): EditorView =>
  new EditorView({
    state: EditorState.create({ doc, extensions: [visualMode({ segment: blockSegment, renderBlock })] }),
    parent: document.body,
  });

/** Poll until `probe` returns non-null (the enhancement pass is async). */
const eventually = async <T>(probe: () => T | null): Promise<T> => {
  for (let i = 0; i < 200; i += 1) {
    const hit = probe();
    if (hit !== null) return hit;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition not reached');
};

afterEach(() => {
  document.body.innerHTML = '';
});

const FENCE_DOC = 'intro\n\n```swift\nlet x = "hi" // c\n```';
const IMAGE_DOC = 'intro\n\n![A pelican](pelican.png)';

describe('visual mode × code highlighting (#572)', () => {
  it('an inactive fence block renders with syntax token spans', async () => {
    const view = mount(FENCE_DOC); // cursor at 0 → the fence block is a widget
    const keyword = await eventually(() => view.contentDOM.querySelector('.cm-visual-block .au-hl-keyword'));
    expect(keyword.textContent).toBe('let');
    expect(view.contentDOM.querySelector('.cm-visual-block .au-hl-string')).not.toBeNull();
    // The label + copy chrome rode along.
    expect(view.contentDOM.querySelector<HTMLElement>('.cm-visual-block pre')?.dataset.language).toBe('Swift');
    expect(view.contentDOM.querySelector('.cm-visual-block .au-md-copy')).not.toBeNull();
    view.destroy();
  });

  it('highlighting never touches the document source (round-trip)', async () => {
    const view = mount(FENCE_DOC);
    await eventually(() => view.contentDOM.querySelector('.au-hl-keyword'));
    expect(view.state.doc.toString()).toBe(FENCE_DOC);
    view.destroy();
  });

  it('pressing the copy affordance does not activate (tear down) the block', async () => {
    const view = mount(FENCE_DOC);
    const copy = await eventually(() => view.contentDOM.querySelector<HTMLButtonElement>('.au-md-copy'));
    const before = view.state.selection.main.head;
    copy.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(view.state.selection.main.head).toBe(before); // caret did not move into the block
    expect(view.contentDOM.querySelector('.cm-visual-block pre')).not.toBeNull(); // widget intact
    view.destroy();
  });
});

describe('visual mode × images (#573)', () => {
  it('an inactive image block renders the decorated <img>', () => {
    const view = mount(IMAGE_DOC);
    const img = view.contentDOM.querySelector<HTMLImageElement>('.cm-visual-block img');
    expect(img).not.toBeNull();
    expect(img?.title).toBe('A pelican'); // alt surfaced as tooltip
    expect(img?.loading).toBe('lazy');
    expect(view.state.doc.toString()).toBe(IMAGE_DOC); // round-trip
    view.destroy();
  });

  it('a broken image degrades to the placeholder inside the widget', () => {
    const view = mount(IMAGE_DOC);
    const img = view.contentDOM.querySelector<HTMLImageElement>('.cm-visual-block img') as HTMLImageElement;
    img.dispatchEvent(new Event('error'));
    const fallback = view.contentDOM.querySelector('.cm-visual-block .au-md-img-fallback');
    expect(fallback?.getAttribute('aria-label')).toBe('Image unavailable: A pelican');
    expect(view.state.doc.toString()).toBe(IMAGE_DOC); // source still untouched
    view.destroy();
  });
});
