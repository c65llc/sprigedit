import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import { createRichMode, createToolbarCore } from '@sprigedit/editor';
import { metadata } from './session';
export const markdown = new MarkdownIt({ html: false, linkify: true });
export const toolbar = createToolbarCore();
export function richMode(assets: ReadonlyMap<string, string>) {
  const renderer = new MarkdownIt({ html: false, linkify: true });
  const image = renderer.renderer.rules['image']!;
  renderer.renderer.rules['image'] = (tokens, index, options, env, self) => {
    const token = tokens[index]!;
    const src = String(token.attrGet('src') ?? '');
    token.attrSet('src', assets.get(src) ?? (/^data:image\/(png|jpeg|webp|gif|avif);base64,/i.test(src) ? src : ''));
    return image(tokens, index, options, env, self);
  };
  return createRichMode((source) => DOMPurify.sanitize(renderer.render(source)));
}
export function headings(text: string): { label: string; level: number; offset: number }[] {
  const frontmatter = metadata(text);
  const prefix = frontmatter?.end ?? 0;
  const body = text.slice(prefix);
  const lines = body.split('\n');
  const offsets: number[] = [];
  let offset = prefix;
  for (const line of lines) {
    offsets.push(offset);
    offset += line.length + 1;
  }
  const tokens = markdown.parse(body, {});
  return tokens.flatMap((token, i) =>
    token.type === 'heading_open'
      ? [
          {
            label: tokens[i + 1]?.content ?? '',
            level: Number(token.tag.slice(1)),
            offset: offsets[token.map?.[0] ?? 0] ?? prefix,
          },
        ]
      : [],
  );
}
export function images(text: string): string[] {
  const result = new Set<string>();
  for (const token of markdown.parse(text, {}))
    for (const child of token.children ?? []) {
      if (child.type === 'image') {
        const src = String(child.attrGet('src') ?? '');
        if (src && !src.startsWith('data:')) result.add(src);
      }
    }
  return [...result];
}
