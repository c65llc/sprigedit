// The demo in each framework: the same document, the same two modes, the same
// edit. What it proves is the embedding, not the editor: each component mounts,
// takes `mode` at runtime, reports edits back, and runs under the page's CSP
// with no error on the console.
import { expect, test, type Page } from '@playwright/test';

const PAGES = [
  { framework: 'React', path: '/' },
  { framework: 'Preact', path: '/preact.html' },
  { framework: 'Vue', path: '/vue.html' },
] as const;

/** Console errors, uncaught exceptions and CSP violations, as they happen. */
const collectErrors = async (page: Page): Promise<string[]> => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  await page.exposeFunction('__reportCspViolation', (detail: string) => errors.push(`csp: ${detail}`));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const report = (window as unknown as { __reportCspViolation: (detail: string) => void }).__reportCspViolation;
      report(`${event.effectiveDirective} blocked ${event.blockedURI}`);
    });
  });
  return errors;
};

/** The computed font weight of the innermost element in the editor whose text is exactly `text`. */
const weightOf = (page: Page, text: string): Promise<number | null> =>
  page.evaluate((wanted) => {
    const content = document.querySelector('.au-md-editor .cm-content');
    if (content === null) return null;
    const matches = Array.from(content.querySelectorAll<HTMLElement>('*')).filter(
      (el) => el.textContent === wanted && Array.from(el.children).every((child) => child.textContent !== wanted),
    );
    const el = matches.at(-1);
    return el === undefined ? null : Number(getComputedStyle(el).fontWeight);
  }, text);

/** The host's own count of the document's characters, from its "N characters" readout. */
const characterCount = async (page: Page): Promise<number> => {
  const text = (await page.getByTestId('length').textContent()) ?? '';
  const match = /^([\d,]+) characters$/.exec(text);
  if (match === null) throw new Error(`unexpected length readout: ${text}`);
  return Number(match[1]!.replace(/,/g, ''));
};

for (const { framework, path } of PAGES) {
  test.describe(framework, () => {
    test('edits a document in Visual and Source', async ({ page }) => {
      const errors = await collectErrors(page);
      await page.goto(path);

      const content = page.locator('.au-md-editor .cm-content');
      const visual = page.getByRole('button', { name: 'Visual', exact: true });
      const source = page.getByRole('button', { name: 'Source', exact: true });

      // Visual: the sample renders, its heading marker concealed.
      await expect(visual).toHaveAttribute('aria-pressed', 'true');
      await expect(content).toContainText('A Markdown editor');
      await expect(content.locator('.cm-line').first()).not.toContainText('# ');
      // The heading is set larger than the text: the page's `ed-doc` styles apply.
      const sizes = await content
        .locator('.cm-line')
        .evaluateAll((lines) => lines.slice(0, 3).map((line) => parseFloat(getComputedStyle(line).fontSize)));
      expect(sizes[0]).toBeGreaterThan(sizes[2]! * 1.2);
      expect(await weightOf(page, 'bold')).toBeGreaterThanOrEqual(600);

      // Source: the same document as plain Markdown.
      await source.click();
      await expect(source).toHaveAttribute('aria-pressed', 'true');
      await expect(content.locator('.cm-line').first()).toHaveText(/^# /);

      // Type Markdown in Source; back in Visual it renders.
      const typed = '\n\n**x**';
      const before = await characterCount(page);
      await content.click();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.type(typed);
      await expect(content).toContainText('**x**');
      await visual.click();
      await expect(visual).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(() => weightOf(page, 'x')).toBeGreaterThanOrEqual(600);
      await expect(content).not.toContainText('**x**');

      // The host heard the edit: its own copy of the document grew by what was typed.
      await expect.poll(() => characterCount(page)).toBe(before + typed.length);
      expect(errors).toEqual([]);
    });
  });
}
