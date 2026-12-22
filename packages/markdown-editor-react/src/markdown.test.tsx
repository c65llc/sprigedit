import { describe, it, expect, vi } from 'vitest';
import { render as renderRtl, screen, fireEvent } from '@testing-library/react';
import { Markdown } from './markdown';

// A fake renderer standing in for the app's markdown renderer — keeps the
// component decoupled from any renderer in tests. The component's job is sanitize +
// display + mention-click delegation, regardless of how the HTML was produced.
const passthrough = (body: string): string => body;

describe('Markdown', () => {
  it('renders the rendered HTML and sanitizes dangerous markup', () => {
    renderRtl(<Markdown body="<script>alert(1)</script><p>safe text</p>" render={passthrough} />);
    expect(document.querySelector('script')).toBeNull();
    expect(screen.getByText('safe text')).toBeInTheDocument();
  });

  it('applies the au-markdown class plus any caller className', () => {
    const { container } = renderRtl(<Markdown body="<p>x</p>" render={passthrough} className="entry-body__content" />);
    const root = container.querySelector('.au-markdown');
    expect(root).not.toBeNull();
    expect(root).toHaveClass('entry-body__content');
  });

  it('forwards aria-label to the prose region', () => {
    renderRtl(<Markdown body="<p>x</p>" render={passthrough} aria-label="Note body" />);
    expect(screen.getByLabelText('Note body')).toBeInTheDocument();
  });

  it('memoizes via (body, render): the renderer is not called per unrelated rerender', () => {
    const spy = vi.fn(passthrough);
    const { rerender } = renderRtl(<Markdown body="<p>x</p>" render={spy} />);
    rerender(<Markdown body="<p>x</p>" render={spy} aria-label="changed" />);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('sets even lines only when asked, and lets go when that is withdrawn', () => {
    const cancel = vi.fn();
    const evenLines = { breakLines: () => null, onReady: vi.fn(() => cancel) };
    const { rerender } = renderRtl(<Markdown body="<p>x</p>" render={passthrough} />);
    expect(evenLines.onReady).not.toHaveBeenCalled();

    rerender(<Markdown body="<p>x</p>" render={passthrough} evenLines={evenLines} />);
    rerender(<Markdown body="<p>x</p>" render={passthrough} evenLines={evenLines} aria-label="changed" />);
    expect(evenLines.onReady).toHaveBeenCalledTimes(1);
    rerender(<Markdown body="<p>y</p>" render={passthrough} evenLines={evenLines} />);
    expect(evenLines.onReady).toHaveBeenCalledTimes(2);

    rerender(<Markdown body="<p>y</p>" render={passthrough} />);
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  describe('mention click delegation', () => {
    const mentionHtml =
      '<a href="#tag/world" class="au-tag au-tag--hashtag" data-sigil="#" data-mention="World">#World</a>';

    it('calls onMentionClick with the raw name and sigil, preventing default', () => {
      const onMentionClick = vi.fn();
      renderRtl(<Markdown body={mentionHtml} render={passthrough} onMentionClick={onMentionClick} />);
      const anchor = document.querySelector('a[data-mention]')!;
      fireEvent.click(anchor);
      expect(onMentionClick).toHaveBeenCalledWith({ sigil: '#', name: 'World', newTab: false });
    });

    it('defaults sigil to empty string when the anchor has no data-sigil', () => {
      const onMentionClick = vi.fn();
      renderRtl(
        <Markdown body='<a data-mention="solo">solo</a>' render={passthrough} onMentionClick={onMentionClick} />,
      );
      fireEvent.click(document.querySelector('a[data-mention]')!);
      expect(onMentionClick).toHaveBeenCalledWith({ sigil: '', name: 'solo', newTab: false });
    });

    it('carries the open-in-new-surface modifier (⌘/Ctrl-click → newTab, #2175)', () => {
      const onMentionClick = vi.fn();
      renderRtl(<Markdown body={mentionHtml} render={passthrough} onMentionClick={onMentionClick} />);
      fireEvent.click(screen.getByText('#World'), { metaKey: true });
      expect(onMentionClick).toHaveBeenCalledWith({ sigil: '#', name: 'World', newTab: true });
    });

    it('ignores clicks that are not on a mention anchor', () => {
      const onMentionClick = vi.fn();
      renderRtl(<Markdown body="<p>plain text</p>" render={passthrough} onMentionClick={onMentionClick} />);
      fireEvent.click(screen.getByText('plain text'));
      expect(onMentionClick).not.toHaveBeenCalled();
    });

    it('ignores a mention anchor whose name is empty', () => {
      const onMentionClick = vi.fn();
      renderRtl(<Markdown body='<a data-mention="">x</a>' render={passthrough} onMentionClick={onMentionClick} />);
      fireEvent.click(document.querySelector('a[data-mention]')!);
      expect(onMentionClick).not.toHaveBeenCalled();
    });

    it('does not throw when clicked without an onMentionClick handler', () => {
      renderRtl(<Markdown body={mentionHtml} render={passthrough} />);
      expect(() => fireEvent.click(document.querySelector('a[data-mention]')!)).not.toThrow();
    });
  });

  describe('rendered-content enhancement (#572/#573)', () => {
    it('syntax-highlights fenced code blocks in the read view', async () => {
      const code = 'let x = 1 // c';
      renderRtl(<Markdown body={`<pre><code class="language-swift">${code}</code></pre>`} render={passthrough} />);
      await vi.waitFor(() => {
        expect(document.querySelector('.au-hl-keyword')?.textContent).toBe('let');
      });
      expect(document.querySelector('pre')?.dataset.language).toBe('Swift');
      expect(document.querySelector('code')?.textContent).toBe(code); // text unchanged
    });

    it('decorates images and degrades broken ones to the placeholder', () => {
      renderRtl(<Markdown body='<p><img src="missing.png" alt="A pelican"></p>' render={passthrough} />);
      const img = document.querySelector('img')!;
      expect(img.title).toBe('A pelican');
      fireEvent.error(img);
      expect(document.querySelector('.au-md-img-fallback')?.getAttribute('aria-label')).toBe(
        'Image unavailable: A pelican',
      );
    });
  });
});
