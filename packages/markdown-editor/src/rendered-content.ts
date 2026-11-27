// The one enhancement pass every rendered-markdown surface runs over its DOM
// (#572/#573): fenced-code syntax highlighting + image decoration. Both the
// Visual-mode block widget (visual-mode.ts) and the `<Markdown>` read view
// (markdown.tsx) call this on their freshly rendered tree, so a code block or
// image looks identical wherever the same source renders.

import { highlightCodeBlocks } from './code-highlight';
import type { FenceChromeHost } from './fence-chrome';
import { decorateImages } from './image-fallback';
import { enhanceMermaidBlocks } from './mermaid-diagram';
import './rendered-content.css';

/**
 * Enhance rendered markdown HTML in place: turn ` ```mermaid ` fences into live
 * diagram islands (B4 #1670 — a no-op until an app opts in via
 * `configureMermaidFrame`), decorate images (sync), and highlight code blocks
 * (async — grammars load through dynamic imports). Mermaid runs first so its
 * blocks are claimed before code highlighting sees them. Idempotent and
 * text-preserving; the returned promise resolves when highlighting settles
 * (callers may fire-and-forget).
 *
 * `fenceHost` (design 015 · 2) adds the language picker and the delete control
 * to each code block's head. It is optional because the read view is a real
 * caller: `<Markdown>` renders the same HTML and passes nothing, so it cannot
 * grow an editing control by accident.
 */
export const enhanceRenderedMarkdown = (root: HTMLElement, fenceHost?: FenceChromeHost): Promise<void> => {
  enhanceMermaidBlocks(root);
  decorateImages(root);
  return highlightCodeBlocks(root, fenceHost);
};
