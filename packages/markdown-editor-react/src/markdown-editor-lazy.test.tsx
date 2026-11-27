import { describe, it, expect } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MarkdownEditor } from './markdown-editor';

// #740: <MarkdownEditor> is code-split — the heavy CM6 implementation lives
// behind a `React.lazy` dynamic `import()` so it stays out of every app's
// initial chunk. These pin the boundary's behavior: a stable fallback host
// while the chunk loads, then the real editor once it resolves, with props
// (and the `ref` handle) forwarded across the boundary intact.

describe('MarkdownEditor — lazy boundary (#740)', () => {
  it('renders a stable host div (with className) before the chunk resolves', () => {
    const { container } = render(<MarkdownEditor value="hi" onChange={() => {}} className="composer__editor" />);
    // The Suspense fallback is the editor's empty host, so layout holds steady.
    const host = container.querySelector('.au-md-editor');
    expect(host).not.toBeNull();
    expect(host).toHaveClass('composer__editor');
    // The CM6 editor has not mounted yet (it arrives with the async chunk).
    expect(container.querySelector('.cm-editor')).toBeNull();
  });

  it('mounts the real CM6 editor once the lazy chunk loads', async () => {
    const { container } = render(<MarkdownEditor value="hello world" onChange={() => {}} />);
    // Generous timeout: the async chunk is the whole CM6 graph, and a loaded
    // worker pool can take well over waitFor's default 1s to transform it.
    await waitFor(() => expect(container.querySelector('.cm-content')).not.toBeNull(), { timeout: 15_000 });
    expect(container.querySelector('.cm-content')!.textContent).toContain('hello world');
  });

  it('forwards create-time props across the boundary (e.g. aria-label)', async () => {
    render(<MarkdownEditor value="" onChange={() => {}} aria-label="New entry body" />);
    await waitFor(() => expect(screen.getByLabelText('New entry body')).toBeInTheDocument(), { timeout: 15_000 });
  });
});
