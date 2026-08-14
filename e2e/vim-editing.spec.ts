import { expect, test, type Page } from '@playwright/test';

const markdown = '# Vim editing test\n\nalpha beta\ngamma';

async function installVaultMock(page: Page) {
  await page.addInitScript(({ initialMarkdown }) => {
    let currentMarkdown = initialMarkdown;
    let currentPath = 'Inbox/260808_test.md';
    let revisionNumber = 0;
    Object.assign(globalThis, { isTauri: true });
    Object.assign(window, {
      __ORESIDIAN_E2E_CONTENT__: currentMarkdown,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 0,
        invoke: async (command: string, args?: Record<string, string>) => {
          if (command === 'list_vault_tree') {
            return [{
              name: 'Inbox',
              path: 'Inbox',
              kind: 'folder',
              children: [{
                name: '260808_test.md',
                path: 'Inbox/260808_test.md',
                kind: 'note',
                children: [],
              }],
            }];
          }
          if (command === 'read_note') {
            return {
              path: currentPath,
              content: currentMarkdown,
              revision: `revision-${revisionNumber}`,
              modifiedAtMs: revisionNumber,
            };
          }
          if (command === 'write_note') {
            if (args?.expectedRevision !== `revision-${revisionNumber}`) {
              throw new Error('revision conflict');
            }
            currentMarkdown = args.content ?? '';
            revisionNumber += 1;
            Object.assign(window, { __ORESIDIAN_E2E_CONTENT__: currentMarkdown });
            return {
              path: currentPath,
              content: currentMarkdown,
              revision: `revision-${revisionNumber}`,
              modifiedAtMs: revisionNumber,
            };
          }
          if (command === 'rename_note') {
            const name = (args?.name ?? '').replace(/\.md$/i, '');
            currentPath = `Inbox/${name}.md`;
            return {
              path: currentPath,
              content: currentMarkdown,
              revision: `revision-${revisionNumber}`,
              modifiedAtMs: revisionNumber,
            };
          }
          throw new Error(`Unexpected command: ${command}`);
        },
        convertFileSrc: (path: string) => path,
      },
    });
  }, { initialMarkdown: markdown });
}

async function savedContent(page: Page) {
  return page.evaluate(() => (window as Window & {
    __ORESIDIAN_E2E_CONTENT__: string;
  }).__ORESIDIAN_E2E_CONTENT__);
}

test.beforeEach(async ({ page }) => {
  await installVaultMock(page);
  await page.goto('/');
  await expect(page.locator('[data-line-number="3"]')).toContainText('alpha beta');
});

test('uses the filename as the page title while keeping the first Markdown heading as content', async ({ page }) => {
  await expect(page.getByRole('heading', { name: '260808_test', exact: true })).toHaveCount(1);
  await expect(page.locator('[data-line-number="1"]')).toHaveCount(1);
  await expect(page.locator('[data-line-number="1"]')).toContainText('Vim editing test');
});

test('renaming the page title renames the note path', async ({ page }) => {
  await page.locator('[data-page-title="true"]').click();
  await page.keyboard.press('i');
  const editor = page.getByTestId('insert-editor');
  await editor.press('Meta+a');
  await editor.pressSequentially('議事録');
  await page.keyboard.press('Escape');
  await expect(page.locator('.breadcrumb')).toContainText('Inbox/議事録.md');
  await expect(page.getByRole('heading', { name: '議事録', exact: true })).toHaveCount(1);
});

test('title Enter confirms the name and inserts an editable row after leading properties', async ({ page }) => {
  await page.addInitScript(() => {
    let content = '---\ntags: [work]\n---\n# First heading';
    let path = 'Inbox/property-note.md';
    let revision = 0;
    Object.assign(window, {
      __ORESIDIAN_E2E_CONTENT__: content,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 0,
        invoke: async (command: string, args?: Record<string, string>) => {
          if (command === 'list_vault_tree') return [];
          if (command === 'read_note') return { path, content, revision: `revision-${revision}`, modifiedAtMs: revision };
          if (command === 'rename_note') {
            path = `Inbox/${(args?.name ?? '').replace(/\.md$/i, '')}.md`;
            return { path, content, revision: `revision-${revision}`, modifiedAtMs: revision };
          }
          if (command === 'write_note') {
            content = args?.content ?? content;
            revision += 1;
            Object.assign(window, { __ORESIDIAN_E2E_CONTENT__: content });
            return { path, content, revision: `revision-${revision}`, modifiedAtMs: revision };
          }
          throw new Error(`Unexpected command: ${command}`);
        },
        convertFileSrc: (value: string) => value,
      },
    });
  });
  await page.goto('/');

  await page.locator('[data-page-title="true"]').click();
  await page.keyboard.press('i');
  const editor = page.getByTestId('insert-editor');
  await editor.press('Meta+a');
  await editor.pressSequentially('Property note');
  await page.keyboard.press('Enter');

  await expect(editor).toBeFocused();
  await expect(editor).toHaveAttribute('aria-label', '4行目から4行目のMarkdownを編集');
  await editor.pressSequentially('Body after properties');
  await page.keyboard.press('Escape');
  await expect.poll(() => savedContent(page)).toBe('---\ntags: [work]\n---\nBody after properties\n# First heading');
});

test('does not leave an updating placeholder when o is followed immediately by Enter', async ({ page }) => {
  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('o');
  await page.keyboard.press('Enter');
  const editor = page.getByTestId('insert-editor');
  await expect(editor).toBeFocused();
  await expect(page.getByText('ブロックを更新しています…')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect.poll(() => savedContent(page)).toBe(
    '# Vim editing test\n\nalpha beta\n\ngamma',
  );
});

test('keeps the same focused editor when typing promotes a line to a list', async ({ page }) => {
  await page.locator('[data-line-number="2"]').click();
  await page.keyboard.press('i');
  const editor = page.getByTestId('insert-editor');
  await expect(editor).toBeFocused();
  await page.evaluate(() => {
    (window as Window & { editorBeforePromotion?: Element | null }).editorBeforePromotion =
      document.querySelector('[data-testid="insert-editor"]');
  });

  await editor.pressSequentially('- ');
  await expect(page.locator('[data-line-number="2"]')).toHaveClass(/line-block--list/);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText('');
  expect(await page.evaluate(() => (
    (window as Window & { editorBeforePromotion?: Element | null }).editorBeforePromotion ===
      document.querySelector('[data-testid="insert-editor"]')
  ))).toBe(true);

  await editor.pressSequentially('todo');
  await page.keyboard.press('Escape');
  await expect.poll(() => savedContent(page)).toContain('todo');
});

test('removes a heading marker from the editor as soon as it becomes structural', async ({ page }) => {
  await page.locator('[data-line-number="2"]').click();
  await page.keyboard.press('i');
  const editor = page.getByTestId('insert-editor');

  await editor.pressSequentially('# ');
  await expect(page.locator('[data-line-number="2"]')).toHaveClass(/line-block--heading/);
  await expect(editor).toHaveText('');

  await editor.pressSequentially('Heading');
  await page.keyboard.press('Escape');
  await expect.poll(() => savedContent(page)).toContain('\n# Heading\n');
});

test('Backspace removes a structural marker before lowering its indentation', async ({ page }) => {
  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('i');
  const editor = page.getByTestId('insert-editor');
  await editor.press('Meta+a');
  await editor.pressSequentially('  - item');
  await expect(page.locator('[data-line-number="3"]')).toHaveClass(/line-block--list/);
  await expect(editor).toBeFocused();
  await editor.press('Home');
  await page.keyboard.press('Backspace');
  await expect.poll(() => savedContent(page)).toBe('# Vim editing test\n\n  item\ngamma');

  await expect(editor).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect.poll(() => savedContent(page)).toBe('# Vim editing test\n\nitem\ngamma');
});

test('joining into a heading preserves the caret at the visible text boundary', async ({ page }) => {
  await page.locator('[data-line-number="2"]').click();
  await page.keyboard.press('i');
  const editor = page.getByTestId('insert-editor');
  await editor.pressSequentially('|xxxx');
  await editor.press('Home');
  await editor.press('Backspace');

  await expect.poll(() => savedContent(page)).toBe('# Vim editing test|xxxx\nalpha beta\ngamma');
  await expect(editor).toBeFocused();
  await editor.pressSequentially('y');
  await page.keyboard.press('Escape');
  await expect.poll(() => savedContent(page)).toBe('# Vim editing testy|xxxx\nalpha beta\ngamma');
});

test('o/O insert lines and yy/p yank and paste complete Markdown lines', async ({ page }) => {
  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('o');
  const editor = page.getByTestId('insert-editor');
  await expect(editor).toBeFocused();
  await editor.pressSequentially('delta');
  await page.keyboard.press('Escape');
  await expect.poll(() => savedContent(page)).toBe(
    '# Vim editing test\n\nalpha beta\ndelta\ngamma',
  );

  await page.keyboard.press('y');
  await page.keyboard.press('y');
  await page.keyboard.press('p');
  await expect.poll(() => savedContent(page)).toBe(
    '# Vim editing test\n\nalpha beta\ndelta\ndelta\ngamma',
  );

  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('O');
  await expect(editor).toBeFocused();
  await editor.pressSequentially('above');
  await page.keyboard.press('Escape');
  await expect.poll(() => savedContent(page)).toBe(
    '# Vim editing test\n\nabove\nalpha beta\ndelta\ndelta\ngamma',
  );
});

test('v/V select text or lines, and visual yank/delete work with undo', async ({ page }) => {
  await page.locator('[data-line-number="3"]').click({ position: { x: 8, y: 8 } });
  await page.keyboard.press('v');
  await page.keyboard.press('3');
  await page.keyboard.press('l');
  await expect(page.locator('.mode-badge')).toHaveText('VISUAL');
  await expect(page.locator('.vim-visual-selection')).toBeVisible();
  await page.keyboard.press('y');
  await expect(page.locator('.mode-badge')).toHaveText('NORMAL');
  await page.keyboard.press('$');
  await page.keyboard.press('p');
  await expect.poll(() => savedContent(page)).toContain('alpha betaalph');

  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('V');
  await page.keyboard.press('j');
  await expect(page.locator('.document-block.is-visual-selected')).toHaveCount(2);
  await page.keyboard.press('d');
  await expect.poll(() => savedContent(page)).toBe('# Vim editing test\n');
  await page.keyboard.press('u');
  await expect.poll(() => savedContent(page)).toContain('alpha betaalph\ngamma');
});

test('Ctrl+C/V/X/Z use the system-style editing shortcuts outside Insert mode', async ({ page }) => {
  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('Control+c');
  await page.keyboard.press('p');
  await expect.poll(() => savedContent(page)).toBe(
    '# Vim editing test\n\nalpha beta\nalpha beta\ngamma',
  );

  await page.keyboard.press('Control+x');
  await expect.poll(() => savedContent(page)).toBe('# Vim editing test\n\nalpha beta\ngamma');
  await page.keyboard.press('Control+z');
  await expect.poll(() => savedContent(page)).toBe(
    '# Vim editing test\n\nalpha beta\nalpha beta\ngamma',
  );
});

test('Enter splits a block and Backspace/Ctrl+h delete backward across block boundaries', async ({ page }) => {
  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('0');
  await page.keyboard.press('5');
  await page.keyboard.press('l');
  await page.keyboard.press('i');
  const editor = page.getByTestId('insert-editor');
  await expect(editor).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => savedContent(page)).toBe(
    '# Vim editing test\n\nalpha\n beta\ngamma',
  );
  await expect(editor).toBeFocused();
  await editor.pressSequentially('X');
  await page.keyboard.press('Escape');
  await expect.poll(() => savedContent(page)).toBe(
    '# Vim editing test\n\nalpha\nX beta\ngamma',
  );

  await page.locator('[data-line-number="4"]').click();
  await page.keyboard.press('0');
  await page.keyboard.press('i');
  await expect(editor).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect.poll(() => savedContent(page)).toBe(
    '# Vim editing test\n\nalphaX beta\ngamma',
  );
  await expect(editor).toBeFocused();
  await expect(page.locator('[data-page-title="true"]')).not.toHaveAttribute('aria-current', 'true');
  await editor.pressSequentially('Y');
  await page.keyboard.press('Escape');
  await expect.poll(() => savedContent(page)).toBe(
    '# Vim editing test\n\nalphaYX beta\ngamma',
  );

  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('A');
  await expect(editor).toBeFocused();
  await page.keyboard.press('Control+h');
  await page.keyboard.press('Escape');
  await expect.poll(() => savedContent(page)).toBe(
    '# Vim editing test\n\nalphaYX bet\ngamma',
  );

  await page.locator('[data-line-number="4"]').click();
  await page.keyboard.press('0');
  await page.keyboard.press('i');
  await expect(editor).toBeFocused();
  await page.keyboard.press('Control+h');
  await expect.poll(() => savedContent(page)).toBe(
    '# Vim editing test\n\nalphaYX betgamma',
  );
});

test('keeps a one-space paragraph prefix visible in Normal mode', async ({ page }) => {
  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('0');
  await page.keyboard.press('i');
  await page.keyboard.press('Space');
  await page.keyboard.press('Escape');

  await expect.poll(() => savedContent(page)).toContain('\n alpha beta\n');
  await expect(page.locator('[data-line-number="3"] .line-block-content')).toHaveText(' alpha beta');
});

test('dd keeps the cursor in the document instead of briefly selecting the page title', async ({ page }) => {
  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('d');
  await page.keyboard.press('d');

  await expect(page.locator('[data-line-number="3"]')).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('[data-page-title="true"]')).not.toHaveAttribute('aria-current', 'true');
});

test('deleting the final line restores the cursor to the previous document line', async ({ page }) => {
  await page.locator('[data-line-number="4"]').click();
  await page.keyboard.press('d');
  await page.keyboard.press('d');

  await expect(page.locator('[data-line-number="3"]')).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('[data-page-title="true"]')).not.toHaveAttribute('aria-current', 'true');
});

test('deleting a final multi-line selection restores the cursor inside the document', async ({ page }) => {
  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('V');
  await page.keyboard.press('j');
  await page.keyboard.press('d');

  await expect(page.locator('[data-line-number="2"]')).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('[data-page-title="true"]')).not.toHaveAttribute('aria-current', 'true');
});

test('J joins adjacent non-ASCII text without inserting a space', async ({ page }) => {
  const editor = page.getByTestId('insert-editor');
  for (const [lineNumber, text] of [['3', '日本'], ['4', '語']] as const) {
    await page.locator(`[data-line-number="${lineNumber}"]`).click();
    await page.keyboard.press('i');
    await expect(editor).toBeFocused();
    await editor.press('Meta+a');
    await editor.pressSequentially(text);
    await page.keyboard.press('Escape');
  }

  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('V');
  await page.keyboard.press('j');
  await page.keyboard.press('J');
  await expect.poll(() => savedContent(page)).toBe('# Vim editing test\n\n日本語');
});

test('Visual J joins every selected line', async ({ page }) => {
  await page.locator('[data-line-number="3"]').click();
  await page.keyboard.press('V');
  await page.keyboard.press('j');
  await page.keyboard.press('J');

  await expect.poll(() => savedContent(page)).toBe('# Vim editing test\n\nalpha beta gamma');
});

test('joined and split long blocks keep the exact caret boundary and natural wrapped height', async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 800 });
  const initialHeight = await page.locator('[data-line-number="3"]').evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  await page.locator('[data-line-number="4"]').click();
  await page.keyboard.press('0');
  await page.keyboard.press('i');
  const editor = page.getByTestId('insert-editor');
  await expect(editor).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect(editor).toHaveAttribute('aria-label', '3行目から3行目のMarkdownを編集');
  await expect(page.locator('[data-line-number="3"] .source-range-editor'))
    .toHaveAttribute('data-height-locked', 'false');

  const longText = '長い文章の折り返し確認'.repeat(24);
  await page.keyboard.insertText(longText);
  await page.keyboard.press('Enter');
  await expect.poll(() => savedContent(page)).toBe(
    `# Vim editing test\n\nalpha beta${longText}\ngamma`,
  );
  await expect(editor).toHaveAttribute('aria-label', '4行目から4行目のMarkdownを編集');
  await expect(page.locator('[data-line-number="4"] .source-range-editor'))
    .toHaveAttribute('data-height-locked', 'false');
  const wrappedLine = page.locator('[data-line-number="3"]');
  await expect(wrappedLine).toContainText(longText.slice(-20));
  await expect.poll(() => wrappedLine.evaluate(
    (element) => element.getBoundingClientRect().height,
  )).toBeGreaterThan(initialHeight * 2);

  await page.keyboard.press('Escape');
  await wrappedLine.click();
  await page.keyboard.press('0');
  await page.keyboard.press('j');
  await expect(wrappedLine).toHaveAttribute('aria-current', 'true');
});
