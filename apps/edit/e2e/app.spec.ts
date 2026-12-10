import { expect, test } from '@playwright/test';
test('writes Markdown, restores tabs and edits metadata without console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('tab', { name: 'Welcome.md' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Source', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  const editor = page.locator('.cm-content');
  await editor.click();
  await page.keyboard.type('# My recovered note\n\nKeep this sentence.');
  page.once('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('My recovered note');
  await page.getByRole('button', { name: 'Toggle inspector' }).click();
  await page.getByRole('tab', { name: 'Metadata', exact: true }).click();
  await page.getByLabel('Document metadata (YAML)').fill('title: My note');
  await page.getByRole('button', { name: 'Apply metadata' }).click();
  await expect(page.locator('.cm-content')).toContainText('title: My note');
  await expect(page.locator('.cm-content')).toContainText('Keep this sentence.');
  expect(errors).toEqual([]);
});
test('phone fallback imports and downloads plain Markdown', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showOpenFilePicker', { value: undefined });
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined });
  });
  await page.goto('/');
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await (
    await picker
  ).setFiles({ name: 'Imported.md', mimeType: 'text/markdown', buffer: Buffer.from('# Imported\n\nPortable text.') });
  await expect(page.getByRole('tab', { name: 'Imported.md' })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('Imported.md');
  await expect(page.getByRole('status').filter({ hasText: 'Download requested' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('browser refuses to overwrite external changes', async ({ page }) => {
  await page.addInitScript(() => {
    const file = {
      name: 'Note.md',
      getFile: () => Promise.resolve(new File(['external text'], 'Note.md')),
      createWritable: () => Promise.reject(new Error('Must not write')),
    };
    let reads = 0;
    file.getFile = () => Promise.resolve(new File([reads++ === 0 ? '# Original' : 'external text'], 'Note.md'));
    Object.defineProperty(window, 'showOpenFilePicker', { value: () => Promise.resolve([file]) });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('changed outside Sprig Edit');
});

test('preloads the complete app for offline recovery', async ({ page, context }) => {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Welcome.md' }).waitFor();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  page.once('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.type('# Offline note\n\nStill writing.');
  await context.setOffline(true);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Untitled.md' })).toBeVisible();
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('Still writing.');
});
test('renders math and sandboxed Mermaid without leaking network access', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.insertText(
    '# Diagrams\n\n$$\nx^2\n$$\n\n```mermaid\ngraph LR\n A[Write] --> B[Save]\n```\n\nAfter diagram.',
  );
  await page.getByRole('button', { name: 'Visual', exact: true }).click();
  await expect(page.locator('.katex').first()).toBeVisible();
  const frame = page.locator('iframe.au-mermaid-frame');
  await expect(frame).toBeVisible();
  await expect(page.frameLocator('iframe.au-mermaid-frame').locator('svg')).toBeVisible();
  expect(await frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(errors).toEqual([]);
});
