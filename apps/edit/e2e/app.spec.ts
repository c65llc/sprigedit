import { expect, test, type Page } from '@playwright/test';
async function fileAction(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
test('writes Markdown, restores tabs and edits metadata without console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByLabel('Current document')).toContainText('Welcome.md');
  await expect(page.getByRole('button', { name: 'Source', exact: true })).toBeVisible();
  await fileAction(page, 'New');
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
  await fileAction(page, 'Open');
  await (
    await picker
  ).setFiles({ name: 'Imported.md', mimeType: 'text/markdown', buffer: Buffer.from('# Imported\n\nPortable text.') });
  await expect(page.getByRole('tab', { name: 'Imported.md' })).toBeVisible();
  const download = page.waitForEvent('download');
  await fileAction(page, 'Download');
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
  await fileAction(page, 'Open');
  await fileAction(page, 'Save');
  await expect(page.getByRole('alert')).toContainText('changed outside Sprig Edit');
});

test('preloads the complete app for offline recovery', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByLabel('Current document')).toContainText('Welcome.md');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  page.once('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await fileAction(page, 'New');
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
  await fileAction(page, 'New');
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.insertText(
    '# Diagrams\n\n$$\nx^2\n$$\n\n```mermaid\ngraph LR\n A[Write] --> B[Save]\n```\n\nAfter diagram.',
  );
  await page.getByRole('button', { name: 'Visual', exact: true }).click();
  await expect(page.locator('.katex').first()).toBeVisible();
  const frame = page.locator('iframe.au-mermaid-frame');
  await expect(frame).toBeVisible();
  await expect(page.frameLocator('iframe.au-mermaid-frame').locator('#au-mermaid-mount svg').first()).toBeVisible();
  expect(await frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(errors).toEqual([]);
});

test('matches the document chrome without top-left branding and keeps commands reachable', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sprig Edit', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Application menu')).toBeVisible();
  const menuBounds = await page.getByLabel('Application menu').boundingBox();
  const sidebarControlBounds = await page.getByRole('button', { name: 'Toggle files', exact: true }).boundingBox();
  expect(menuBounds!.y + menuBounds!.height).toBeLessThanOrEqual(sidebarControlBounds!.y);
  await expect(page.getByLabel('Current document')).toContainText('Welcome.md');
  await expect(page.getByRole('tablist', { name: 'Documents', exact: true })).toHaveCount(0);
  await expect(page.locator('.formatbar')).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Document controls', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Save as', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'File', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'File', exact: true }).press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'New', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'Untitled.md' })).toBeVisible();
  const tabBounds = await page.getByRole('tablist', { name: 'Documents', exact: true }).boundingBox();
  expect(menuBounds!.y + menuBounds!.height).toBeLessThanOrEqual(tabBounds!.y);
  const mainBounds = await page.getByRole('main').boundingBox();
  expect(Math.abs(tabBounds!.x - mainBounds!.x)).toBeLessThan(1);
  expect(
    Math.abs(tabBounds!.y + tabBounds!.height / 2 - (sidebarControlBounds!.y + sidebarControlBounds!.height / 2)),
  ).toBeLessThan(1);
  await page.getByRole('button', { name: 'Toggle files', exact: true }).click();
  const collapsedTabs = await page.getByRole('tablist', { name: 'Documents', exact: true }).boundingBox();
  expect(collapsedTabs!.x).toBeLessThan(tabBounds!.x);
  expect(await page.getByRole('main').evaluate((el) => el.getBoundingClientRect().x)).toBe(0);
  await page.getByRole('button', { name: 'Toggle files', exact: true }).click();
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.type('format me');
  await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Bold', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('**format me**');
  await page.getByRole('button', { name: 'Toggle inspector', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Toggle inspector', exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Info', exact: true }).click();
  await page.getByRole('button', { name: 'About Sprig Edit', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const policy = page.context().waitForEvent('page');
  await page.getByRole('link', { name: 'Privacy', exact: true }).click();
  const privacy = await policy;
  await expect(privacy.getByRole('heading', { name: 'Sprig Edit privacy', exact: true })).toBeVisible();
  await expect(privacy.getByText('Cloudflare Web Analytics', { exact: true })).toBeVisible();
  await privacy.close();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Hide inspector', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Toggle inspector', exact: true })).toBeVisible();
  for (const width of [900, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const tabs = await page.getByRole('tablist', { name: 'Documents', exact: true }).boundingBox();
    const toggle = await page.getByRole('button', { name: 'Toggle files', exact: true }).boundingBox();
    expect(Math.abs(tabs!.y + tabs!.height / 2 - (toggle!.y + toggle!.height / 2))).toBeLessThan(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (width === 900) {
      const main = await page.getByRole('main').boundingBox();
      expect(Math.abs(tabs!.x - main!.x)).toBeLessThan(1);
    }
  }
});

test('permits the hosted Cloudflare beacon and keeps unrelated scripts blocked', async ({ page }) => {
  await page.route('https://static.cloudflareinsights.com/beacon.min.js/test', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: "navigator.sendBeacon('/cdn-cgi/rum', JSON.stringify({eventType: 1}));",
    }),
  );
  await page.route('**/cdn-cgi/rum', (route) => route.fulfill({ status: 204 }));
  await page.goto('/');
  const beacon = page.waitForRequest(
    (request) => request.url().endsWith('/cdn-cgi/rum') && request.method() === 'POST',
  );
  await page.evaluate(() => {
    const script = document.createElement('script');
    script.src = 'https://static.cloudflareinsights.com/beacon.min.js/test';
    document.body.append(script);
  });
  expect((await beacon).postDataJSON()).toEqual({ eventType: 1 });
  const blocked = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        document.addEventListener('securitypolicyviolation', (event) => resolve(event.blockedURI), { once: true });
        const script = document.createElement('script');
        script.src = 'https://unrelated.example.invalid/tracker.js';
        document.body.append(script);
      }),
  );
  expect(blocked).toContain('unrelated.example.invalid');
});
