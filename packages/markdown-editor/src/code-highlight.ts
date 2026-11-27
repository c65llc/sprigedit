// Fenced-code syntax highlighting (#572), shared by every surface that shows a
// rendered code block:
//
//   - **Source mode + the active Visual-mode block**: `fenceLanguages` feeds
//     `markdown({ codeLanguages })`, so CodeMirror parses fence content with the
//     real language grammar, and `syntaxHighlighting(codeHighlighter)` paints it.
//   - **Rendered HTML** (inactive Visual-mode block widgets and the `<Markdown>`
//     read view): `highlightCodeBlocks` re-tokenizes each `<pre><code
//     class="language-…">` through the *same* parsers + the *same* highlighter,
//     so both paths produce identical `au-hl-*` spans styled by one token-driven
//     stylesheet (rendered-content.css, Daylight CSS variables only).
//
// Engine: the @lezer parsers already in the CodeMirror dependency tree (via the
// `@codemirror/lang-*` packages; bash + swift ride `@codemirror/legacy-modes`
// stream parsers wrapped in `StreamLanguage`). Every grammar loads through a
// dynamic `import()`, so a bundle only pays for the languages a document uses.

import { LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language';
import type { Parser } from '@lezer/common';
import { tags as t, tagHighlighter, highlightCode } from '@lezer/highlight';
import { BoundedCache } from './bounded-cache';
import { mountFenceControls, type FenceChromeHost } from './fence-chrome';
import { attachScrollblock } from './scrollblock';

/**
 * The one token→class mapping both highlight paths share. Classes are styled in
 * rendered-content.css via Daylight tokens, so colors track the active theme.
 * Parent tags cover their children (e.g. `t.comment` covers line/block/doc
 * comments), keeping the list small without losing coverage.
 */
export const codeHighlighter = tagHighlighter([
  { tag: t.keyword, class: 'au-hl-keyword' },
  { tag: [t.string, t.docString, t.character, t.attributeValue, t.regexp, t.escape], class: 'au-hl-string' },
  { tag: t.comment, class: 'au-hl-comment' },
  { tag: [t.number, t.bool, t.atom, t.literal, t.unit], class: 'au-hl-number' },
  { tag: [t.typeName, t.className, t.namespace], class: 'au-hl-type' },
  { tag: t.tagName, class: 'au-hl-tag' },
  { tag: t.attributeName, class: 'au-hl-attr' },
  { tag: t.propertyName, class: 'au-hl-prop' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName, t.labelName], class: 'au-hl-func' },
  { tag: t.definition(t.variableName), class: 'au-hl-def' },
  { tag: [t.operator, t.punctuation], class: 'au-hl-punct' },
  { tag: [t.meta, t.processingInstruction], class: 'au-hl-meta' },
  { tag: t.invalid, class: 'au-hl-invalid' },
]);

/** Wrap a legacy stream parser as the `LanguageSupport` a fence loader returns. */
const legacy = (parser: import('@codemirror/language').StreamParser<unknown>): LanguageSupport =>
  new LanguageSupport(StreamLanguage.define(parser));

/**
 * The fence languages the platform highlights (#572): bash/zsh, python, rust,
 * swift, JS/TS, HTML, YAML, XML — each behind a dynamic import. The array feeds
 * `markdown({ codeLanguages })` directly (CodeMirror resolves fence info strings
 * against names + aliases) and `highlightCodeBlocks` below.
 */
export const fenceLanguages: readonly LanguageDescription[] = [
  LanguageDescription.of({
    name: 'JavaScript',
    alias: ['js', 'jsx', 'mjs', 'cjs'],
    load: () => import('@codemirror/lang-javascript').then((m) => m.javascript({ jsx: true })),
  }),
  LanguageDescription.of({
    name: 'TypeScript',
    alias: ['ts', 'tsx'],
    load: () => import('@codemirror/lang-javascript').then((m) => m.javascript({ jsx: true, typescript: true })),
  }),
  LanguageDescription.of({
    name: 'HTML',
    alias: ['htm'],
    load: () => import('@codemirror/lang-html').then((m) => m.html()),
  }),
  LanguageDescription.of({
    name: 'XML',
    alias: ['svg', 'xsl', 'plist'],
    load: () => import('@codemirror/lang-xml').then((m) => m.xml()),
  }),
  LanguageDescription.of({
    name: 'YAML',
    alias: ['yml'],
    load: () => import('@codemirror/lang-yaml').then((m) => m.yaml()),
  }),
  LanguageDescription.of({
    name: 'Python',
    alias: ['py'],
    load: () => import('@codemirror/lang-python').then((m) => m.python()),
  }),
  LanguageDescription.of({
    name: 'Rust',
    alias: ['rs'],
    load: () => import('@codemirror/lang-rust').then((m) => m.rust()),
  }),
  LanguageDescription.of({
    name: 'Bash',
    alias: ['sh', 'zsh', 'shell'],
    load: () => import('@codemirror/legacy-modes/mode/shell').then((m) => legacy(m.shell)),
  }),
  LanguageDescription.of({
    name: 'Swift',
    load: () => import('@codemirror/legacy-modes/mode/swift').then((m) => legacy(m.swift)),
  }),
];

/** The fence language for an info-string token, or null when unknown. */
export const matchFenceLanguage = (info: string): LanguageDescription | null =>
  LanguageDescription.matchLanguageName(fenceLanguages, info, true);

/**
 * Tokenize `code` with `parser` and emit it as a DOM fragment of text nodes and
 * `au-hl-*` classed spans — built node-by-node (never via `innerHTML`), so the
 * output is exactly the input text re-wrapped and is safe to insert anywhere.
 */
export const highlightedFragment = (code: string, parser: Parser, doc: Document): DocumentFragment => {
  const fragment = doc.createDocumentFragment();
  highlightCode(
    code,
    parser.parse(code),
    codeHighlighter,
    (text, classes) => {
      if (classes === '') {
        fragment.appendChild(doc.createTextNode(text));
        return;
      }
      const span = doc.createElement('span');
      span.className = classes;
      span.textContent = text;
      fragment.appendChild(span);
    },
    () => {
      fragment.appendChild(doc.createTextNode('\n'));
    },
  );
  return fragment;
};

// A Visual/Rich block widget re-runs `enhanceRenderedMarkdown` on every
// `toDOM` re-materialization (scroll / cursor churn re-creates the widget DOM,
// dropping the `data-au-highlighted` guard that lives on the node), so each
// fence is re-tokenized from scratch each time (#741). Tokenizing is the
// expensive step; cache the highlighted output keyed by `(lang, code)` and
// hand callers a fresh clone (a fragment is consumed when appended, so the
// stored value is a template the cache never mutates). Bounded LRU, matching
// the block-render cache pattern (visual-shared.ts) — long sessions stay flat.
const HIGHLIGHT_CACHE_CAP = 256;
const highlightCache = new BoundedCache<DocumentFragment>(HIGHLIGHT_CACHE_CAP);

/** Cache key for a highlighted fence: language name + a separator + the source. */
const highlightKey = (lang: string, code: string): string => `${lang}\n${code}`;

/**
 * The highlighted fragment for `code` under `parser`, memoized by `(lang, code)`.
 * Returns a deep clone of the cached template so the caller owns a detached,
 * appendable fragment and the stored template is never consumed. `lang` is the
 * resolved grammar name (so two info-string aliases of one language share an
 * entry); the parser is only used on a cache miss.
 */
const cachedHighlightedFragment = (lang: string, code: string, parser: Parser, doc: Document): DocumentFragment => {
  const key = highlightKey(lang, code);
  let template = highlightCache.get(key);
  if (template === undefined) {
    template = highlightedFragment(code, parser, doc);
    highlightCache.set(key, template);
  }
  return template.cloneNode(true) as DocumentFragment;
};

/** How long the copy button shows its "Copied" confirmation. */
const COPY_FEEDBACK_MS = 1500;

/**
 * One-time chrome on a rendered code block: the language label (a
 * `data-language` attribute rendered-content.css surfaces) and the
 * copy-to-clipboard affordance. Idempotent via the `data-language` marker.
 */
const prepareCodeChrome = (
  pre: HTMLElement,
  code: HTMLElement,
  lang: string,
  fenceHost: FenceChromeHost | undefined,
): void => {
  if (pre.dataset.language !== undefined) return;
  pre.dataset.language = matchFenceLanguage(lang)?.name ?? lang;
  const doc = pre.ownerDocument;
  // Scrollblock (013 · 2a): the head PINS outside the scroller, so the copy
  // affordance cannot scroll out of reach on a narrow page — the failure the
  // old absolutely-positioned corner had once the code overflowed. The `<pre>`
  // itself becomes the scroller; the head is a sibling above it.
  const head = doc.createElement('div');
  head.className = 'au-md-fence__head';
  // With an editing host the language becomes a control, so the static label
  // would be the same word twice; without one it is the only thing naming the
  // block (design 015 · 2).
  if (fenceHost === undefined) {
    const label = doc.createElement('span');
    label.className = 'au-md-fence__lang';
    label.textContent = pre.dataset.language;
    label.setAttribute('aria-hidden', 'true'); // the <code> carries the language for AT
    head.appendChild(label);
  }

  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'au-md-copy';
  button.setAttribute('aria-label', 'Copy code');
  button.textContent = 'Copy';
  button.addEventListener('click', () => {
    const clipboard = doc.defaultView?.navigator.clipboard;
    if (clipboard === undefined) return;
    clipboard
      .writeText(code.textContent ?? '')
      .then(() => {
        button.textContent = 'Copied';
        setTimeout(() => {
          button.textContent = 'Copy';
        }, COPY_FEEDBACK_MS);
      })
      .catch(() => undefined); // clipboard denied — leave the label as-is
  });
  head.appendChild(button);

  // Wrap: <figure.au-md-fence> ▸ head + the original <pre> as the scroller.
  // `code.textContent` above is captured by closure, so copy keeps taking the
  // WHOLE block rather than whatever happens to be visible.
  const parent = pre.parentElement;
  if (parent === null) {
    pre.prepend(head);
    return;
  }
  const figure = doc.createElement('figure');
  figure.className = 'au-md-fence';
  parent.replaceChild(figure, pre);
  figure.appendChild(head);
  figure.appendChild(pre);
  attachScrollblock(figure, pre);
  // The FIGURE is what the host resolves back to a document range: it is the
  // element CodeMirror knows the position of, and it survives the `<pre>` being
  // re-tokenized underneath it.
  if (fenceHost !== undefined) mountFenceControls(head, figure, lang, fenceHost);
};

/**
 * Highlight every `<pre><code class="language-…">` under `root` in place:
 * attach the language label + copy chrome synchronously, then (async, once the
 * grammar's dynamic import resolves) replace the code element's children with
 * the highlighted spans. Unknown languages keep their plain escaped text — the
 * chrome still applies. Idempotent: re-running on an enhanced tree is a no-op,
 * and the text content is never altered (round-trip safe by construction).
 */
export const highlightCodeBlocks = (root: HTMLElement, fenceHost?: FenceChromeHost): Promise<void> => {
  const jobs: Promise<void>[] = [];
  for (const code of Array.from(root.querySelectorAll<HTMLElement>('pre > code'))) {
    const lang = /(?:^|\s)language-([\w#+.-]+)/.exec(code.className)?.[1];
    // A fence with no info string has no `language-` class and used to be
    // skipped outright — so the one block that most needs a language picker was
    // the one block with no head to put it on. With an editing host, give it
    // the same chrome; the read view keeps its plain `<pre>` (design 015 · 2).
    if (lang === undefined && fenceHost === undefined) continue;
    prepareCodeChrome(code.parentElement as HTMLElement, code, lang ?? '', fenceHost);
    if (lang === undefined || code.dataset.auHighlighted === 'true') continue;
    const description = matchFenceLanguage(lang);
    if (description === null) continue;
    jobs.push(
      description
        .load()
        .then((support) => {
          if (code.dataset.auHighlighted === 'true') return;
          const source = code.textContent ?? '';
          code.replaceChildren(
            cachedHighlightedFragment(description.name, source, support.language.parser, code.ownerDocument),
          );
          code.dataset.auHighlighted = 'true';
        })
        .catch(() => undefined), // a failed grammar load degrades to plain text
    );
  }
  return Promise.all(jobs).then(() => undefined);
};
