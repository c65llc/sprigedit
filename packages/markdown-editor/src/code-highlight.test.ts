import { describe, it, expect, vi, afterEach } from 'vitest';
import { fenceLanguages, matchFenceLanguage, highlightCodeBlocks, highlightedFragment } from './code-highlight';

/** Build the `<pre><code class="language-…">` shape the markdown renderer emits. */
const blockFor = (lang: string | null, code: string): HTMLElement => {
  const root = document.createElement('div');
  const pre = document.createElement('pre');
  const codeEl = document.createElement('code');
  if (lang !== null) codeEl.className = `language-${lang}`;
  codeEl.textContent = code;
  pre.appendChild(codeEl);
  root.appendChild(pre);
  return root;
};

/** All `au-hl-*` classes present under `root`, as a deduplicated set. */
const tokenClasses = (root: HTMLElement): Set<string> => {
  const classes = new Set<string>();
  for (const span of Array.from(root.querySelectorAll('[class*="au-hl-"]'))) {
    for (const cls of Array.from(span.classList)) if (cls.startsWith('au-hl-')) classes.add(cls);
  }
  return classes;
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('fence language registry', () => {
  it.each([
    ['bash', 'Bash'],
    ['zsh', 'Bash'],
    ['sh', 'Bash'],
    ['shell', 'Bash'],
    ['python', 'Python'],
    ['py', 'Python'],
    ['rust', 'Rust'],
    ['rs', 'Rust'],
    ['swift', 'Swift'],
    ['javascript', 'JavaScript'],
    ['js', 'JavaScript'],
    ['jsx', 'JavaScript'],
    ['typescript', 'TypeScript'],
    ['ts', 'TypeScript'],
    ['tsx', 'TypeScript'],
    ['html', 'HTML'],
    ['yaml', 'YAML'],
    ['yml', 'YAML'],
    ['xml', 'XML'],
  ])('resolves the fence info %s → %s', (info, name) => {
    expect(matchFenceLanguage(info)?.name).toBe(name);
  });

  it('returns null for an unknown language', () => {
    expect(matchFenceLanguage('brainfuck')).toBeNull();
  });
});

describe('highlight-spans output per language (#572)', () => {
  // One realistic snippet per target language, with the token classes its
  // grammar must produce. Text round-trip is asserted for every case.
  const cases: readonly [lang: string, code: string, expected: readonly string[]][] = [
    ['bash', 'if true; then\n  echo "hi there"\nfi # done', ['au-hl-keyword', 'au-hl-string', 'au-hl-comment']],
    ['python', 'def f(x):\n    return x + 1  # add', ['au-hl-keyword', 'au-hl-number', 'au-hl-comment']],
    ['rust', 'fn main() { let s = "hi"; } // entry', ['au-hl-keyword', 'au-hl-string', 'au-hl-comment']],
    ['swift', 'let greeting = "hello" // constant', ['au-hl-keyword', 'au-hl-string', 'au-hl-comment']],
    ['javascript', 'const n = 1; // count', ['au-hl-keyword', 'au-hl-number', 'au-hl-comment']],
    ['typescript', 'const s: string = "x";', ['au-hl-keyword', 'au-hl-type', 'au-hl-string']],
    ['html', '<div class="box">hi</div>', ['au-hl-tag', 'au-hl-attr', 'au-hl-string']],
    ['yaml', 'name: amicus\ncount: 3', ['au-hl-prop', 'au-hl-punct']],
    ['xml', '<note id="a"><to>You</to></note>', ['au-hl-tag', 'au-hl-attr', 'au-hl-string']],
  ];

  it.each(cases)('%s gets token spans', async (lang, code, expected) => {
    const root = blockFor(lang, code);
    await highlightCodeBlocks(root);
    const classes = tokenClasses(root);
    for (const cls of expected) expect(classes, `${lang} should emit ${cls}`).toContain(cls);
    // Round-trip: highlighting re-wraps the text without altering a character.
    expect(root.querySelector('code')?.textContent).toBe(code);
    expect(root.querySelector('code')?.dataset.auHighlighted).toBe('true');
  });

  it('every registered language loads a parser that can highlight', async () => {
    for (const description of fenceLanguages) {
      const support = await description.load();
      const fragment = highlightedFragment('x', support.language.parser, document);
      expect(fragment.textContent).toBe('x');
    }
  });

  it('preserves line breaks across highlighted output', async () => {
    const code = 'let a = 1\nlet b = 2';
    const root = blockFor('swift', code);
    await highlightCodeBlocks(root);
    expect(root.querySelector('code')?.textContent).toBe(code);
  });
});

describe('highlightCodeBlocks chrome + edge cases', () => {
  it('labels the block with the language and adds the copy affordance', async () => {
    const root = blockFor('python', 'x = 1');
    await highlightCodeBlocks(root);
    expect(root.querySelector('pre')?.dataset.language).toBe('Python');
    const copy = root.querySelector<HTMLButtonElement>('.au-md-copy');
    expect(copy?.getAttribute('aria-label')).toBe('Copy code');
  });

  it('wraps a labelled fence in a scrollblock with a PINNED head', async () => {
    // The head is a sibling ABOVE the scroller, not chrome inside it — that is
    // the whole point: the copy affordance must not scroll out of reach on a
    // narrow page, which is exactly what the old absolute corner did.
    const root = blockFor('python', 'x = 1');
    await highlightCodeBlocks(root);
    const fence = root.querySelector('.au-md-fence');
    expect(fence).not.toBeNull();
    const head = fence?.firstElementChild;
    expect(head?.className).toBe('au-md-fence__head');
    expect(head?.querySelector('.au-md-fence__lang')?.textContent).toBe('Python');
    expect(head?.querySelector('.au-md-copy')).not.toBeNull();
    // The scroller is the pre, and it is a SIBLING of the head.
    expect(fence?.lastElementChild?.tagName.toLowerCase()).toBe('pre');
  });

  it('publishes scrollblock overflow state for the fades', async () => {
    const root = blockFor('python', 'x = 1');
    await highlightCodeBlocks(root);
    // jsdom has no layout, so everything measures 0 and reads as "fits" — what
    // matters is that the attribute is published at all, i.e. the block is wired.
    expect(root.querySelector<HTMLElement>('.au-md-fence')?.dataset.sb).toBe('none');
  });

  it('copies the WHOLE block, not the visible part', async () => {
    const root = blockFor('python', 'line one\nline two\nline three');
    await highlightCodeBlocks(root);
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    root.querySelector<HTMLButtonElement>('.au-md-copy')!.click();
    expect(writeText).toHaveBeenCalledWith('line one\nline two\nline three');
    vi.unstubAllGlobals();
  });

  it('leaves an unlabelled block unwrapped — no fence, no head', async () => {
    const root = blockFor(null, 'plain text');
    await highlightCodeBlocks(root);
    expect(root.querySelector('.au-md-fence')).toBeNull();
    expect(root.querySelector('pre')).not.toBeNull();
  });

  it('keeps an unknown language as plain text but still labels it', async () => {
    const root = blockFor('brainfuck', '+++.');
    await highlightCodeBlocks(root);
    expect(root.querySelector('pre')?.dataset.language).toBe('brainfuck');
    expect(root.querySelector('code')?.textContent).toBe('+++.');
    expect(root.querySelector('code')?.dataset.auHighlighted).toBeUndefined();
    expect(tokenClasses(root).size).toBe(0);
  });

  it('ignores code blocks without a language class', async () => {
    const root = blockFor(null, 'plain text');
    await highlightCodeBlocks(root);
    expect(root.querySelector('pre')?.dataset.language).toBeUndefined();
    expect(root.querySelector('.au-md-copy')).toBeNull();
  });

  it('is idempotent — re-running never duplicates chrome or re-highlights', async () => {
    const root = blockFor('python', 'x = 1');
    await highlightCodeBlocks(root);
    const spans = root.querySelectorAll('span').length;
    await highlightCodeBlocks(root);
    expect(root.querySelectorAll('.au-md-copy').length).toBe(1);
    expect(root.querySelectorAll('span').length).toBe(spans);
  });

  // #741: a Visual/Rich block widget re-runs highlighting on every `toDOM`
  // re-materialization (scroll / cursor churn re-creates the DOM and drops the
  // `data-au-highlighted` guard), re-tokenizing each fence from scratch. The
  // (lang, code)-keyed cache reuses the prior highlighted output across separate
  // DOM trees, so re-rendering the same fence does not re-parse it.
  describe('highlight cache (#741)', () => {
    it('reuses the highlighted output for the same (lang, code) across fresh DOM trees', async () => {
      const code = 'def f(x):\n    return x + 1  # add';
      const first = blockFor('python', code);
      await highlightCodeBlocks(first);
      const firstHtml = first.querySelector('code')?.innerHTML;
      expect(firstHtml).toBeDefined();

      // A second, independent tree (mimicking a re-materialized widget) for the
      // same fence: same highlighted markup, and the text round-trips.
      const second = blockFor('python', code);
      await highlightCodeBlocks(second);
      expect(second.querySelector('code')?.innerHTML).toBe(firstHtml);
      expect(second.querySelector('code')?.textContent).toBe(code);
    });

    it('hands each tree its own DOM nodes (clone, not the shared template)', async () => {
      const code = 'let a = 1';
      const a = blockFor('swift', code);
      const b = blockFor('swift', code);
      await highlightCodeBlocks(a);
      await highlightCodeBlocks(b);
      const spanA = a.querySelector('code span');
      const spanB = b.querySelector('code span');
      expect(spanA).not.toBeNull();
      expect(spanB).not.toBeNull();
      // Same rendered markup, but distinct node identities (no shared/moved node).
      expect(spanA).not.toBe(spanB);
      expect((spanA as HTMLElement).outerHTML).toBe((spanB as HTMLElement).outerHTML);
    });

    it('keys on the source, so different code under one language highlights independently', async () => {
      const one = blockFor('javascript', 'const n = 1; // count');
      const two = blockFor('javascript', 'const s = "x";');
      await highlightCodeBlocks(one);
      await highlightCodeBlocks(two);
      expect(one.querySelector('code')?.textContent).toBe('const n = 1; // count');
      expect(two.querySelector('code')?.textContent).toBe('const s = "x";');
    });
  });

  describe('copy-to-clipboard', () => {
    const withClipboard = (writeText: (text: string) => Promise<void>): (() => void) => {
      const nav = document.defaultView?.navigator as Navigator;
      Object.defineProperty(nav, 'clipboard', { value: { writeText }, configurable: true });
      return () => {
        delete (nav as unknown as Record<string, unknown>).clipboard;
      };
    };

    it('copies the code text and flashes a confirmation', async () => {
      const writeText = vi.fn(() => Promise.resolve());
      const restore = withClipboard(writeText);
      const root = blockFor('python', 'x = 1');
      document.body.appendChild(root);
      await highlightCodeBlocks(root);
      const copy = root.querySelector<HTMLButtonElement>('.au-md-copy') as HTMLButtonElement;

      vi.useFakeTimers();
      copy.click();
      await vi.advanceTimersByTimeAsync(0); // flush the writeText promise
      expect(writeText).toHaveBeenCalledWith('x = 1');
      expect(copy.textContent).toBe('Copied');
      await vi.advanceTimersByTimeAsync(1500);
      expect(copy.textContent).toBe('Copy');
      vi.useRealTimers();
      restore();
    });

    it('leaves the label alone when the clipboard write is denied', async () => {
      const restore = withClipboard(() => Promise.reject(new Error('denied')));
      const root = blockFor('python', 'x = 1');
      await highlightCodeBlocks(root);
      const copy = root.querySelector<HTMLButtonElement>('.au-md-copy') as HTMLButtonElement;
      copy.click();
      await Promise.resolve();
      await Promise.resolve();
      expect(copy.textContent).toBe('Copy');
      restore();
    });

    it('does nothing when no clipboard API exists (jsdom default)', async () => {
      const root = blockFor('python', 'x = 1');
      await highlightCodeBlocks(root);
      const copy = root.querySelector<HTMLButtonElement>('.au-md-copy') as HTMLButtonElement;
      expect(() => copy.click()).not.toThrow();
      expect(copy.textContent).toBe('Copy');
    });
  });
});
