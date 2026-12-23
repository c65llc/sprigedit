// Even line endings in a real layout engine: the unit tests fake the geometry.
import { expect, test, type Page } from '@playwright/test';

const lines = '.au-even-lines__line';

/** For each paragraph: its column width, and the right end of every line but the last, from the column's left. */
const lineEnds = (page: Page) =>
  page.locator('.au-markdown p').evaluateAll((paragraphs) =>
    paragraphs.map((p) => {
      const box = p.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(p);
      const ends: { y: number; right: number }[] = [];
      for (const rect of range.getClientRects()) {
        const y = rect.top + rect.height / 2;
        const line = ends.find((end) => Math.abs(end.y - y) < 8);
        if (line === undefined) ends.push({ y, right: rect.right - box.left });
        else line.right = Math.max(line.right, rect.right - box.left);
      }
      return { width: box.width, ends: ends.slice(0, -1).map((end) => end.right) };
    }),
  );

const meanGap = (paragraphs: Awaited<ReturnType<typeof lineEnds>>): number => {
  const gaps = paragraphs.flatMap(({ width, ends }) => ends.map((end) => (width - end) / width));
  return gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
};

const selectedText = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const selection = getSelection()!;
    selection.selectAllChildren(document.querySelector('.au-markdown')!);
    return selection.toString();
  });

const errorsOn = (page: Page): string[] => {
  const errors: string[] = [];
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
};

for (const width of [900, 360]) {
  test(`lines end more evenly at ${width}px, and the text is unchanged`, async ({ page }) => {
    const errors = errorsOn(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/reading.html');
    await expect(page.locator(lines).first()).toBeVisible();
    const even = await lineEnds(page);
    const evenText = await page.locator('.au-markdown').textContent();
    const evenCopy = await selectedText(page);

    for (const { width: column, ends } of even) for (const end of ends) expect(end).toBeLessThanOrEqual(column + 0.5);

    await page.getByLabel('Even lines').uncheck();
    await expect(page.locator(lines)).toHaveCount(0);
    expect(meanGap(even)).toBeLessThan(meanGap(await lineEnds(page)));
    expect(await page.locator('.au-markdown').textContent()).toBe(evenText);
    expect(await selectedText(page)).toBe(evenCopy);
    expect(errors).toEqual([]);
  });
}

test('the lines are set again when the column narrows', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await page.goto('/reading.html');
  await expect(page.locator(lines).first()).toBeVisible();
  const before = (await lineEnds(page))[0]!.ends.length;

  await page.setViewportSize({ width: 360, height: 900 });
  // One look at a time: until the next frame the old lines still stand, too wide for the column.
  await expect
    .poll(async () => {
      const paragraphs = await lineEnds(page);
      const tooWide = paragraphs.flatMap(({ width, ends }) => ends.filter((end) => end > width + 0.5));
      return { moreLines: paragraphs[0]!.ends.length > before, tooWide };
    })
    .toEqual({ moreLines: true, tooWide: [] });
  await expect(page.locator(lines).first()).toBeVisible();
});

test('a printed page wraps to its own width', async ({ page }) => {
  await page.goto('/reading.html');
  await expect(page.locator(lines).first()).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  const breaks = await page
    .locator('.au-even-lines__break')
    .evaluateAll((spaces) => spaces.map((space) => getComputedStyle(space, '::after').content));
  expect(new Set(breaks)).toEqual(new Set(['none']));
});

/** Open a document of 200 paragraphs. */
const openLong = async (page: Page): Promise<void> => {
  const sentence = 'The boats that had gone out before breakfast were coming back one at a time, late in the day. ';
  // Lengths vary, so that some paragraphs lose a line when they are set.
  const body = Array.from(
    { length: 200 },
    (_, i) => `Paragraph ${i}. ${sentence.repeat(6).slice(0, 240 + ((i * 37) % 300))}`,
  );
  await page
    .getByLabel('Your own Markdown file')
    .setInputFiles({ name: 'long.md', mimeType: 'text/markdown', buffer: Buffer.from(body.join('\n\n')) });
  await expect(page.locator('.au-markdown p')).toHaveCount(200);
};

test('a long document is set in the background without moving the text on screen', async ({ page }) => {
  const errors = errorsOn(page);
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto('/reading.html');
  await page.getByLabel('Even lines').uncheck();
  await openLong(page);

  const { atOnce, moved, height, shifts } = await page.evaluate(async () => {
    const frames = (count: number): Promise<void> =>
      new Promise((done) => {
        const next = (left: number): void => void (left === 0 ? done() : requestAnimationFrame(() => next(left - 1)));
        next(count);
      });
    scrollTo(0, document.documentElement.scrollHeight / 2);
    await frames(5);
    const paragraphs = Array.from(document.querySelectorAll('.au-markdown p'));
    const visible = paragraphs.find((p) => p.getBoundingClientRect().bottom > 0)!;
    const start = visible.getBoundingClientRect().top;
    const before = document.documentElement.scrollHeight;
    document.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    await frames(1);
    const set = (): number => document.querySelectorAll('.au-even-lines').length;
    const first = set();
    let most = 0;
    // Each time the paragraph shifted, for the failure message.
    const shifts: object[] = [];
    let last = 0;
    const look = (): void => {
      const { top, bottom, height } = visible.getBoundingClientRect();
      const shift = top - start;
      if (shift !== last) shifts.push({ shift, set: set(), top, bottom, height, scrollY });
      last = shift;
      most = Math.max(most, Math.abs(shift));
    };
    look();
    for (let i = 0; i < 1500 && set() < paragraphs.length; i++) {
      await frames(1);
      look();
    }
    await frames(10);
    look();
    return { atOnce: first, moved: most, shifts, height: before - document.documentElement.scrollHeight };
  });

  expect(atOnce).toBeGreaterThan(0);
  expect(atOnce).toBeLessThan(200);
  await expect(page.locator('.au-even-lines')).toHaveCount(200);
  // Nothing is left on the page's own style once the work is done.
  await expect(page.locator('html')).not.toHaveAttribute('style', /overflow-anchor/);
  // The text above did change height, and the text on screen did not follow it.
  expect(height).toBeGreaterThan(100);
  expect(moved, JSON.stringify(shifts)).toBeLessThan(2);
  expect(errors).toEqual([]);
});

test('a long document stays inside a column that narrows, and is set again', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto('/reading.html');
  await openLong(page);
  // The page's own scroll anchoring comes back when every paragraph is set.
  const settled = () => expect(page.locator('html')).not.toHaveAttribute('style', /overflow-anchor/);
  // Paragraphs are set a few at a time while the page is idle, which takes WebKit on a busy runner over 5 s.
  await expect(page.locator('.au-even-lines')).toHaveCount(200, { timeout: 20_000 });
  await settled();

  const widest = page.evaluate(async () => {
    let most = 0;
    let turns = 0;
    const { documentElement } = document;
    // The document alone: the demo's own controls may not fit a narrow window.
    const root = document.querySelector('.au-markdown')!;
    while (innerWidth === 900 || turns < 5 || documentElement.style.getPropertyValue('overflow-anchor') !== '') {
      await new Promise(requestAnimationFrame);
      if (innerWidth === 900) continue;
      turns += 1;
      most = Math.max(most, root.scrollWidth - root.clientWidth);
    }
    return most;
  });
  await page.setViewportSize({ width: 360, height: 700 });
  expect(await widest).toBe(0);
  await settled();

  // Set for the new column: no line leaves a word or two behind, as old lines that wrap would.
  const narrowed = await lineEnds(page);
  await page.getByLabel('Even lines').uncheck();
  await expect(page.locator(lines)).toHaveCount(0);
  expect(meanGap(narrowed)).toBeLessThan(meanGap(await lineEnds(page)));
});
