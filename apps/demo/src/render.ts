// The block renderer the editor draws Visual mode with: Markdown to HTML with
// markdown-it, then made safe with DOMPurify. The editor puts what this returns
// into the page as HTML, so the sanitising is not optional.
import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';

const markdown = new MarkdownIt({ html: false, linkify: true });

/** Render one block of Markdown to sanitised HTML. */
export const renderBlock = (source: string): string => DOMPurify.sanitize(markdown.render(source));
