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
  await expect.poll(async () => (await lineEnds(page))[0]!.ends.length).toBeGreaterThan(before);
  for (const { width, ends } of await lineEnds(page))
    for (const end of ends) expect(end).toBeLessThanOrEqual(width + 0.5);
  await expect(page.locator(lines).first()).toBeVisible();
});

test('a printed page wraps to its own width', async ({ page }) => {
  await page.goto('/reading.html');
  await expect(page.locator(lines).first()).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.au-even-lines').first()).toHaveCSS('white-space', 'normal');
});
