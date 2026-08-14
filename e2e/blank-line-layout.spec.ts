import { expect, test } from '@playwright/test';

test('turns an edited first empty line into a normal line and shifts the compact gap down', async ({ page }) => {
  await page.addInitScript(() => {
    let revision = 0;
    let content = '# Empty line test\n\n\nfollowing paragraph';
    Object.assign(globalThis, { isTauri: true });
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 0,
        invoke: async (command: string, args?: Record<string, string>) => {
          if (command === 'list_vault_tree') return [];
          if (command === 'read_note') {
            return {
              path: 'Inbox/260808_test.md', content, revision: `revision-${revision}`, modifiedAtMs: revision,
            };
          }
          if (command === 'write_note') {
            content = args?.content ?? content;
            revision += 1;
            return {
              path: 'Inbox/260808_test.md', content, revision: `revision-${revision}`, modifiedAtMs: revision,
            };
          }
          throw new Error(`Unexpected command: ${command}`);
        },
        convertFileSrc: (path: string) => path,
      },
    });
  });
  await page.goto('/');

  const firstEmptyLine = page.locator('[data-line-number="2"]');
  const followingEmptyLine = page.locator('[data-line-number="3"]');
  const followingParagraph = page.locator('[data-line-number="4"]');
  const normalHeight = await firstEmptyLine.evaluate((element) => element.getBoundingClientRect().height);
  const normalTextHeight = await followingParagraph.evaluate((element) => element.getBoundingClientRect().height);
  await firstEmptyLine.click();
  await page.keyboard.press('i');

  await expect(page.getByTestId('insert-editor')).toBeFocused();
  await expect(firstEmptyLine).toHaveClass(/line-block--blank-editing/);
  await expect(followingEmptyLine).toHaveClass(/line-block--blank-paragraphGap/);
  const insertHeight = await firstEmptyLine.evaluate((element) => element.getBoundingClientRect().height);
  expect(insertHeight).toBe(normalHeight);
  await page.keyboard.insertText('x');
  await expect(firstEmptyLine).toHaveClass(/line-block--blank-editing-has-content/);
  await expect.poll(() => firstEmptyLine.evaluate((element) => element.getBoundingClientRect().height))
    .toBe(normalTextHeight);
});

test('keeps empty-line labels hidden while retaining the cursor rail', async ({ page }) => {
  await page.addInitScript(() => {
    const content = '# Empty line hint\n\nfollowing paragraph';
    Object.assign(globalThis, { isTauri: true });
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 0,
        invoke: async (command: string) => {
          if (command === 'list_vault_tree') return [];
          if (command === 'read_note') {
            return { path: 'Inbox/260808_hint.md', content, revision: 'revision-0', modifiedAtMs: 0 };
          }
          throw new Error(`Unexpected command: ${command}`);
        },
        convertFileSrc: (path: string) => path,
      },
    });
  });
  await page.goto('/');

  const blankRow = page.locator('[data-line-number="2"]');
  await blankRow.click();
  const cursor = blankRow.locator('.vim-character-cursor');
  const rail = blankRow.locator('.block-rail');
  await expect(cursor).toBeVisible();
  await expect(rail).toBeVisible();
  await expect(blankRow.locator('.blank-line-marker')).toHaveCount(0);
});

test('keeps empty list rows the same height when entering Insert mode', async ({ page }) => {
  await page.addInitScript(() => {
    let revision = 0;
    let content = '# Stable rows\n\n- \n- [ ] \n- item';
    Object.assign(globalThis, { isTauri: true });
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 0,
        invoke: async (command: string, args?: Record<string, string>) => {
          if (command === 'list_vault_tree') return [];
          if (command === 'read_note') {
            return {
              path: 'Inbox/260812_stable-rows.md', content, revision: `revision-${revision}`, modifiedAtMs: revision,
            };
          }
          if (command === 'write_note') {
            content = args?.content ?? content;
            revision += 1;
            return {
              path: 'Inbox/260812_stable-rows.md', content, revision: `revision-${revision}`, modifiedAtMs: revision,
            };
          }
          throw new Error(`Unexpected command: ${command}`);
        },
        convertFileSrc: (path: string) => path,
      },
    });
  });
  await page.goto('/');

  for (const lineNumber of ['3', '4']) {
    const line = page.locator(`[data-line-number="${lineNumber}"]`);
    const normalHeight = await line.evaluate((element) => element.getBoundingClientRect().height);
    await line.click();
    await page.keyboard.press('i');
    await expect(page.getByTestId('insert-editor')).toBeFocused();
    const insertHeight = await line.evaluate((element) => element.getBoundingClientRect().height);
    expect(insertHeight).toBe(normalHeight);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('insert-editor')).toBeHidden();
  }
});

test('keeps heading text in place when entering Insert mode', async ({ page }) => {
  await page.addInitScript(() => {
    const content = '# Heading 1\n## Heading 2\n### Heading 3';
    Object.assign(globalThis, { isTauri: true });
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 0,
        invoke: async (command: string) => {
          if (command === 'list_vault_tree') return [];
          if (command === 'read_note') {
            return { path: 'Inbox/260808_test.md', content, revision: 'revision-0', modifiedAtMs: 0 };
          }
          throw new Error(`Unexpected command: ${command}`);
        },
        convertFileSrc: (path: string) => path,
      },
    });
  });
  await page.goto('/');

  for (const lineNumber of ['2', '3']) {
    const line = page.locator(`[data-line-number="${lineNumber}"]`);
    const normalTextTop = await line.locator('h2, h3').evaluate((element) => (
      element.getBoundingClientRect().top
        - element.closest('[data-line-number]')!.getBoundingClientRect().top
    ));
    await line.click();
    await page.keyboard.press('i');
    await expect(page.getByTestId('insert-editor')).toBeFocused();
    const insertTextTop = await line.locator('.cm-line').evaluate((element) => (
      element.getBoundingClientRect().top
        - element.closest('[data-line-number]')!.getBoundingClientRect().top
    ));
    expect(insertTextTop).toBe(normalTextTop);
    await page.keyboard.press('Escape');
  }
});

test('keeps a resolved image mounted when a preceding row is added or deleted', async ({ page }) => {
  await page.addInitScript(() => {
    let revision = 0;
    let content = '# Image stability\nabove image\n![stable image](stable.png)';
    Object.assign(globalThis, { isTauri: true });
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 0,
        invoke: async (command: string, args?: Record<string, string>) => {
          if (command === 'list_vault_tree') return [];
          if (command === 'read_note') {
            return { path: 'Inbox/260808_test.md', content, revision: `revision-${revision}`, modifiedAtMs: revision };
          }
          if (command === 'write_note') {
            content = args?.content ?? content;
            revision += 1;
            return { path: 'Inbox/260808_test.md', content, revision: `revision-${revision}`, modifiedAtMs: revision };
          }
          if (command === 'resolve_media') return { absolutePath: '/stable.png', vaultPath: 'stable.png' };
          throw new Error(`Unexpected command: ${command}`);
        },
        convertFileSrc: () => 'http://127.0.0.1:1420/stable.png',
      },
    });
  });
  await page.goto('/');

  const image = page.locator('img[alt="stable image"]');
  await expect(image).toBeVisible();
  await image.evaluate((element) => element.setAttribute('data-instance', 'preserved'));

  await page.locator('[data-line-number="2"]').click();
  await page.keyboard.press('o');
  await expect(page.getByTestId('insert-editor')).toBeFocused();
  await expect(image).toHaveAttribute('data-instance', 'preserved');

  await page.keyboard.press('Escape');
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await expect(image).toHaveAttribute('data-instance', 'preserved');
});

test('moves into a split line before the deferred Markdown write completes', async ({ page }) => {
  await page.addInitScript(() => {
    let writes = 0;
    let revision = 0;
    let content = '# Deferred write\nfirst line\nlast line';
    Object.assign(globalThis, { isTauri: true });
    Object.assign(window, {
      __draftWriteCount__: () => writes,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 0,
        invoke: async (command: string, args?: Record<string, string>) => {
          if (command === 'list_vault_tree') return [];
          if (command === 'read_note') return { path: 'Inbox/260808_test.md', content, revision: `revision-${revision}`, modifiedAtMs: revision };
          if (command === 'write_note') {
            writes += 1;
            content = args?.content ?? content;
            revision += 1;
            return { path: 'Inbox/260808_test.md', content, revision: `revision-${revision}`, modifiedAtMs: revision };
          }
          throw new Error(`Unexpected command: ${command}`);
        },
        convertFileSrc: (path: string) => path,
      },
    });
  });
  await page.goto('/');

  await page.locator('[data-line-number="2"]').click();
  await page.keyboard.press('A');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-line-number="3"]')).toHaveAttribute('data-mode', 'insert');
  await expect.poll(() => page.evaluate(() => (window as Window & { __draftWriteCount__: () => number }).__draftWriteCount__())).toBe(0);
  await expect.poll(
    () => page.evaluate(() => (window as Window & { __draftWriteCount__: () => number }).__draftWriteCount__()),
    { timeout: 1_500 },
  ).toBe(1);
});

test('keeps the new editor usable at the end of a line and renders text split from its start', async ({ page }) => {
  await page.addInitScript(() => {
    let revision = 0;
    let content = 'alpha';
    Object.assign(globalThis, { isTauri: true });
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 0,
        invoke: async (command: string, args?: Record<string, string>) => {
          if (command === 'list_vault_tree') return [];
          if (command === 'read_note') return { path: 'Inbox/260808_test.md', content, revision: `revision-${revision}`, modifiedAtMs: revision };
          if (command === 'write_note') {
            content = args?.content ?? content;
            revision += 1;
            return { path: 'Inbox/260808_test.md', content, revision: `revision-${revision}`, modifiedAtMs: revision };
          }
          throw new Error(`Unexpected command: ${command}`);
        },
        convertFileSrc: (path: string) => path,
      },
    });
  });
  await page.goto('/');

  await page.locator('[data-line-number="1"]').click();
  await page.keyboard.press('A');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-line-number="1"]')).toContainText('alpha');
  const editor = page.getByTestId('insert-editor');
  await expect(editor).toBeFocused();
  await editor.pressSequentially('beta');
  await expect(page.locator('[data-line-number="2"]')).toContainText('beta');
  await page.keyboard.press('Escape');

  await page.locator('[data-line-number="2"]').click();
  await page.keyboard.press('0');
  await page.keyboard.press('i');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-line-number="3"]')).toContainText('beta');

  // Splitting at the start creates a paragraph gap. Its final compact height
  // must be used from the first rendered frame, rather than briefly mounting
  // a full-height blank editor and pulling the following row down and up.
  await page.keyboard.press('Escape');
  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('0');
  await page.keyboard.press('i');
  await page.evaluate(() => {
    const samples: number[] = [];
    const sample = () => {
      const row = document.querySelector<HTMLElement>('[data-line-number="4"]');
      if (row) samples.push(row.getBoundingClientRect().top);
      if (samples.length < 12) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    Object.assign(window, { __splitRowTops__: samples });
  });
  await page.keyboard.press('Enter');
  const splitTarget = page.locator('[data-line-number="4"]');
  await expect(splitTarget).toHaveAttribute('data-mode', 'insert');
  await expect.poll(() => page.evaluate(() => (
    (window as Window & { __splitRowTops__: number[] }).__splitRowTops__.length
  ))).toBe(12);
  const finalTop = await splitTarget.evaluate((element) => element.getBoundingClientRect().top);
  const sampledTops = await page.evaluate(() => (
    (window as Window & { __splitRowTops__: number[] }).__splitRowTops__
  ));
  expect(Math.max(...sampledTops)).toBeLessThanOrEqual(finalTop + 1);
});
