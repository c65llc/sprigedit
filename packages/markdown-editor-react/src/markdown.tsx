import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import DOMPurify from 'dompurify';
import { attachEvenLines, enhanceRenderedMarkdown, type EvenLinesOptions } from '@sprigedit/markdown-editor';
import './markdown.css';

/**
 * A mention click surfaced by <Markdown>. `sigil` is the trigger character
 * (`'#'`, `'@'`, …) and `name` is the raw (original-case) mention text; the
 * consumer canonicalizes (e.g. lowercases) for routing as it sees fit.
 */
export interface MarkdownMention {
  readonly sigil: string;
  readonly name: string;
  /**
   * The click carried the open-in-new-surface modifier (⌘/Ctrl, #2175): the
   * wiki routes it into a new tab; a plain click follows in place. Absent for
   * hosts that ignore it.
   */
  readonly newTab?: boolean;
}

export interface MarkdownProps {
  /** Raw markdown source (the record body). */
  readonly body: string;
  /**
   * The app's configured renderer — `createMarkdownRenderer(sigils).render`
   * from the app's markdown renderer. Passed in (rather than imported here) so
   * this component stays a pure presentation layer and each app owns its sigil
   * config. Should be a stable reference (define the renderer at module scope)
   * so the memoized sanitize doesn't re-run every render.
   */
  readonly render: (body: string) => string;
  /**
   * Called when a mention anchor (any `[data-mention]` link the renderer
   * produced) is clicked. The default anchor navigation is prevented so the app
   * can route in-app. External http(s) links are left to their default behavior.
   */
  readonly onMentionClick?: (mention: MarkdownMention) => void;
  /** Extra class on the prose container (e.g. an app-specific body class). */
  readonly className?: string;
  /**
   * Break paragraphs so their lines end evenly (`createEvenLines()` from
   * `@sprigedit/editor`). Off when absent. Pass a stable reference: a new object
   * sets every paragraph again.
   */
  readonly evenLines?: EvenLinesOptions;
  /** Accessible label for the rendered region, when it stands alone. */
  readonly 'aria-label'?: string;
}

/**
 * Shared markdown **read** surface. Renders a record body to HTML via the app's
 * renderer, sanitizes it with DOMPurify (the single audited
 * `dangerouslySetInnerHTML` in the platform), and delegates mention-link clicks
 * back to the app. Mentions and external links are styled by `markdown.css` +
 * the host's shared tag treatment, so every app reads identically.
 */
export const Markdown = ({
  body,
  render,
  onMentionClick,
  className,
  evenLines,
  'aria-label': ariaLabel,
}: MarkdownProps): React.JSX.Element => {
  // Sanitize the rendered HTML. `data-*` attributes survive (DOMPurify allows
  // them by default), so the mention `data-sigil`/`data-mention` hooks remain.
  const html = useMemo(() => DOMPurify.sanitize(render(body), { USE_PROFILES: { html: true } }), [body, render]);

  // Display-only enhancement of the rendered tree (#572/#573): syntax-highlight
  // code fences and decorate images — the same pass Visual mode runs on its
  // block widgets, so read and edit surfaces look identical. Re-runs whenever
  // the sanitized HTML is re-injected (it replaces the container's children).
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current !== null) void enhanceRenderedMarkdown(ref.current);
  }, [html]);

  // Before paint, so the browser's own wrapping never shows first once the core
  // is loaded.
  useLayoutEffect(() => {
    if (ref.current === null || evenLines === undefined) return undefined;
    return attachEvenLines(ref.current, evenLines);
  }, [html, evenLines]);

  const handleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (onMentionClick === undefined) return;
    const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[data-mention]');
    if (anchor === null) return;
    const name = anchor.dataset.mention;
    // Ignore an empty/absent mention name — nothing to route to.
    if (!name) return;
    event.preventDefault();
    onMentionClick({ sigil: anchor.dataset.sigil ?? '', name, newTab: event.metaKey || event.ctrlKey });
  };

  return (
    <div
      ref={ref}
      className={['au-markdown', className].filter(Boolean).join(' ')}
      aria-label={ariaLabel}
      onClick={handleClick}
      // audited-sink: `html` is DOMPurify.sanitize(...) immediately above (#763).
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};
