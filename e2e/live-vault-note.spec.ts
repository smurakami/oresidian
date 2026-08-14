import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const vaultRoot = process.env.ORESIDIAN_VAULT_PATH;
const notePath = `${vaultRoot}/Inbox/260808_test.md`;
const imagePath = `${vaultRoot}/Extra/260808_test-image.png`;

test.skip(!vaultRoot, 'Set ORESIDIAN_VAULT_PATH to run this test against a real vault.');

test('renders the real 260808_test.md and returns to its top', async ({ page }) => {
  const [content, image] = await Promise.all([readFile(notePath, 'utf8'), readFile(imagePath)]);
  const sourceLines = content.split(/\r?\n/);
  const titleLine = sourceLines.findIndex((line) => line === '# Markdown標準機能テスト') + 1;
  const editableTextLine = sourceLines.findIndex((line) => line.startsWith('普通のテキストです。')) + 1;
  const formattedLineNumber = sourceLines.findIndex((line) => line.startsWith('これは **太字**')) + 1;
  const hardBreakFirstLine = sourceLines.findIndex((line) => line.startsWith('1行目の末尾に半角スペースを2個')) + 1;
  const hardBreakSecondLine = sourceLines.findIndex((line) => line === 'これは同じ段落内の明示的な改行です。') + 1;
  const paragraphGapLine = hardBreakSecondLine + 1;
  const listAline = sourceLines.findIndex((line) => line === '- 箇条書きA') + 1;
  const listBline = sourceLines.findIndex((line) => line === '- 箇条書きB') + 1;
  const quoteStartLine = sourceLines.findIndex((line) => line === '> これは引用です。') + 1;
  const quoteEndLine = sourceLines.findIndex((line) => line === '> > これはネストした引用です。') + 1;
  const tableStartLine = sourceLines.findIndex((line) => line.startsWith('| 項目 |')) + 1;
  const tableEndLine = sourceLines.findIndex((line) => line.startsWith('| 画像 |')) + 1;
  const codeStartLine = sourceLines.findIndex((line) => line === '```typescript') + 1;
  const codeEndLine = sourceLines.findIndex(
    (line, index) => index >= codeStartLine && line === '```',
  ) + 1;
  await page.route('**/test-vault-image.png', (route) => route.fulfill({
    body: image,
    contentType: 'image/png',
  }));
  await page.addInitScript(({ markdown }) => {
    let currentMarkdown = markdown;
    let currentPath = 'Inbox/260808_test.md';
    let currentRevision = 'e2e-live-vault-revision';
    Object.assign(globalThis, { isTauri: true });
    Object.assign(window, {
      __ORESIDIAN_E2E_SAVED_CONTENT__: '',
      __TAURI_INTERNALS__: {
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
              revision: currentRevision,
              modifiedAtMs: 0,
            };
          }
          if (command === 'write_note') {
            if (args?.expectedRevision !== currentRevision) {
              throw new Error('revision conflict');
            }
            currentMarkdown = args.content;
            currentRevision = 'e2e-saved-revision';
            Object.assign(window, { __ORESIDIAN_E2E_SAVED_CONTENT__: currentMarkdown });
            return {
              path: currentPath,
              content: currentMarkdown,
              revision: currentRevision,
              modifiedAtMs: 1,
            };
          }
          if (command === 'rename_note') {
            const name = (args?.name ?? '').replace(/\.md$/i, '');
            currentPath = `Inbox/${name}.md`;
            return {
              path: currentPath,
              content: currentMarkdown,
              revision: currentRevision,
              modifiedAtMs: 1,
            };
          }
          if (command === 'resolve_media') {
            return {
              absolutePath: '/test-vault-image.png',
              vaultPath: 'Extra/260808_test-image.png',
            };
          }
          throw new Error(`Unexpected command: ${command}`);
        },
        convertFileSrc: () => 'http://127.0.0.1:1420/test-vault-image.png',
      },
    });
  }, { markdown: content });

  await page.goto('/');
  await expect(page.getByText('LIVE VAULT · Inbox/260808_test.md')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Markdown標準機能テスト' }).first()).toBeVisible();
  const imageElement = page.locator('img[alt="知識の庭を表したテスト画像"]');
  await expect(imageElement).toBeVisible();
  await expect.poll(() => imageElement.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);

  await expect(page.locator(`[data-line-number="${hardBreakFirstLine}"]`)).toContainText('1行目の末尾に半角スペースを2個');
  await expect(page.locator(`[data-line-number="${hardBreakSecondLine}"]`)).toContainText('これは同じ段落内の明示的な改行です');
  await expect(page.locator(`[data-line-number="${paragraphGapLine}"]`)).toHaveAttribute('aria-label', `${paragraphGapLine}行目 blank`);
  await expect(page.locator(`[data-line-number="${listAline}"]`)).toContainText('箇条書きA');
  await expect(page.locator(`[data-line-number="${listBline}"]`)).toContainText('箇条書きB');

  const paragraphHeight = await page.locator(`[data-line-number="${editableTextLine}"]`).evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  const listItemHeight = await page.locator(`[data-line-number="${listAline}"]`).evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  const headingHeight = await page.locator(`[data-line-number="${titleLine}"]`).evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  expect(paragraphHeight).toBeLessThanOrEqual(32);
  expect(listItemHeight).toBeLessThanOrEqual(32);
  expect(headingHeight).toBeGreaterThan(paragraphHeight);
  const paragraphGapHeight = await page.locator(`[data-line-number="${paragraphGapLine}"]`).evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  expect(paragraphGapHeight).toBeLessThan(paragraphHeight);

  await page.locator(`[data-line-number="${paragraphGapLine}"]`).click();
  await expect(page.locator('[aria-current="true"]')).toHaveAttribute('data-line-number', String(paragraphGapLine));
  await expect(page.locator('.vim-character-cursor')).toHaveCount(0);
  await expect(page.locator(`[data-line-number="${paragraphGapLine}"] .blank-line-marker`)).toHaveCount(0);
  expect(paragraphGapAlignment.markerBottom).toBeLessThanOrEqual(paragraphGapAlignment.blockBottom);
  await page.locator(`[data-line-number="${editableTextLine}"]`).click();
  await expect(page.locator('[aria-current="true"]')).toHaveAttribute('data-line-number', String(editableTextLine));
  await page.keyboard.press('0');
  const vimCursor = page.locator('.vim-character-cursor');
  await expect(vimCursor).toBeVisible();
  const initialCursorLeft = await vimCursor.evaluate((element) => element.getBoundingClientRect().left);
  await page.keyboard.press('w');
  await expect(page.locator('.position')).toContainText(`line-${editableTextLine}:3`);
  await page.keyboard.press('b');
  await expect(page.locator('.position')).toContainText(`line-${editableTextLine}:1`);
  await page.keyboard.press('e');
  await expect(page.locator('.position')).toContainText(`line-${editableTextLine}:2`);
  await page.keyboard.press('0');
  await expect(page.locator('.position')).toContainText(`line-${editableTextLine}:1`);
  await page.keyboard.press('$');
  const lineEndCursorLeft = await vimCursor.evaluate((element) => element.getBoundingClientRect().left);
  expect(lineEndCursorLeft).toBeGreaterThan(initialCursorLeft);
  await page.keyboard.press('0');
  await page.keyboard.press('5');
  await page.keyboard.press('l');
  await expect(page.locator('.position')).toContainText(`line-${editableTextLine}:6`);
  await expect.poll(
    () => vimCursor.evaluate((element) => element.getBoundingClientRect().left),
  ).toBeGreaterThan(initialCursorLeft);

  const editedLine = page.locator(`[data-line-number="${editableTextLine}"]`);
  const normalMetrics = await editedLine.evaluate((element) => {
    const text = element.querySelector('p')!;
    const style = getComputedStyle(text);
    return {
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      blockHeight: element.getBoundingClientRect().height,
    };
  });
  await page.keyboard.press('A');
  const editor = page.getByTestId('insert-editor');
  await expect(editor).toBeFocused();
  await expect(editedLine.locator('.source-range-editor')).toHaveAttribute('data-height-locked', 'true');
  const insertMetrics = await editedLine.evaluate((element) => {
    const text = element.querySelector('.cm-line')!;
    const style = getComputedStyle(text);
    return {
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      blockHeight: element.getBoundingClientRect().height,
    };
  });
  expect(insertMetrics.fontFamily).toBe(normalMetrics.fontFamily);
  expect(insertMetrics.fontSize).toBe(normalMetrics.fontSize);
  expect(insertMetrics.lineHeight).toBe(normalMetrics.lineHeight);
  expect(Math.abs(insertMetrics.blockHeight - normalMetrics.blockHeight)).toBeLessThanOrEqual(1);
  await editor.pressSequentially(' 編集保存テスト');
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();
  await expect(page.locator('.save-state--saved')).toContainText('SAVED');
  await expect(page.locator(`[data-line-number="${editableTextLine}"]`)).toContainText('編集保存テスト');
  const savedContent = await page.evaluate(() =>
    (window as Window & { __ORESIDIAN_E2E_SAVED_CONTENT__: string }).__ORESIDIAN_E2E_SAVED_CONTENT__,
  );
  expect(savedContent).toContain('記号（括弧）、「かぎ括弧」、絵文字🌱を含みます。 編集保存テスト');
  const savedLineLength = await editedLine.locator('.line-block-content').evaluate(
    (element) => Array.from(element.textContent ?? '').length,
  );
  await expect(page.locator('.position')).toContainText(`line-${editableTextLine}:${savedLineLength}`);

  await page.keyboard.press('I');
  await expect(editor).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await expect(page.locator('.position')).toContainText(`line-${editableTextLine}:5`);

  const formattedLine = page.locator(`[data-line-number="${formattedLineNumber}"]`);
  await formattedLine.click({ position: { x: 80, y: 12 } });
  await page.keyboard.press('I');
  await expect(editor).toBeFocused();
  for (let index = 0; index < 7; index += 1) {
    await page.keyboard.press('ArrowRight');
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('.position')).toContainText(`line-${formattedLineNumber}:6`);

  const sourceLine = page.locator(`[data-line-number="${hardBreakFirstLine}"]`);
  await sourceLine.click({ position: { x: 125, y: 12 } });
  const sourcePosition = Number((await page.locator('.position').textContent())?.split(':').at(-1));
  await page.keyboard.press('i');
  await expect(editor).toHaveAttribute('aria-label', `${hardBreakFirstLine}行目から${hardBreakFirstLine}行目のMarkdownを編集`);
  await page.keyboard.press('ArrowDown');
  await expect(editor).toHaveAttribute('aria-label', `${hardBreakSecondLine}行目から${hardBreakSecondLine}行目のMarkdownを編集`);
  await page.keyboard.press('ArrowUp');
  await expect(editor).toHaveAttribute('aria-label', `${hardBreakFirstLine}行目から${hardBreakFirstLine}行目のMarkdownを編集`);
  await page.keyboard.press('ArrowDown');
  await expect(editor).toHaveAttribute('aria-label', `${hardBreakSecondLine}行目から${hardBreakSecondLine}行目のMarkdownを編集`);
  await page.keyboard.press('Escape');
  await expect(page.locator(`[data-line-number="${hardBreakSecondLine}"]`)).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('.position')).toContainText(`line-${hardBreakSecondLine}:${sourcePosition}`);

  const frontmatter = page.locator('.structured-block--yaml');
  await expect(frontmatter).toHaveAttribute('data-line-number', '1');
  await expect(frontmatter).toHaveAttribute('data-line-end', '11');
  await expect(frontmatter).toContainText('markdown-test-note');

  const propertyRows = frontmatter.locator('.frontmatter-row');
  const initialPropertyCount = await propertyRows.count();
  await expect(frontmatter.locator('.frontmatter-card .frontmatter-help')).toHaveCount(0);
  await expect(frontmatter.locator('.frontmatter-card + .frontmatter-help')).toHaveCount(1);
  const propertyHelpFontSize = await frontmatter.locator('.frontmatter-help').evaluate(
    (element) => Number.parseFloat(getComputedStyle(element).fontSize),
  );
  const propertyCellFontSize = await propertyRows.first().locator('.frontmatter-cell').first().evaluate(
    (element) => Number.parseFloat(getComputedStyle(element).fontSize),
  );
  expect(propertyHelpFontSize).toBeLessThan(propertyCellFontSize);
  const tagsValue = propertyRows.nth(1).locator('.frontmatter-cell--value');
  const normalPropertyMetrics = await tagsValue.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      height: element.getBoundingClientRect().height,
    };
  });
  await tagsValue.click();
  await expect(tagsValue).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(editor).toHaveAttribute('aria-label', '2行値を編集');
  const insertPropertyMetrics = await tagsValue.evaluate((element) => {
    const text = element.querySelector('.cm-line')!;
    const style = getComputedStyle(text);
    return {
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      height: element.getBoundingClientRect().height,
    };
  });
  expect(insertPropertyMetrics.fontSize).toBe(normalPropertyMetrics.fontSize);
  expect(insertPropertyMetrics.lineHeight).toBe(normalPropertyMetrics.lineHeight);
  expect(insertPropertyMetrics.height).toBe(normalPropertyMetrics.height);
  await page.keyboard.press('Meta+A');
  await editor.pressSequentially('[test, edited]');
  await page.keyboard.press('Escape');
  await expect(tagsValue).toContainText('test, edited');

  await page.keyboard.press('O');
  await expect(propertyRows).toHaveCount(initialPropertyCount + 1);
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await expect(propertyRows).toHaveCount(initialPropertyCount);

  await page.keyboard.press('Escape');
  await page.keyboard.press('g');
  await page.keyboard.press('g');
  const pageTitle = page.locator('[data-page-title="true"]');
  await expect(pageTitle).toHaveAttribute('aria-current', 'true');
  const normalTitleFont = await pageTitle.locator('h1').evaluate((element) => {
    const style = getComputedStyle(element);
    return { fontSize: style.fontSize, lineHeight: style.lineHeight };
  });
  await page.keyboard.press('A');
  await expect(editor).toHaveAttribute('aria-label', 'ページタイトルを編集');
  const insertTitleFont = await pageTitle.locator('.cm-line').evaluate((element) => {
    const style = getComputedStyle(element);
    return { fontSize: style.fontSize, lineHeight: style.lineHeight };
  });
  expect(insertTitleFont).toEqual(normalTitleFont);
  await editor.pressSequentially(' 更新');
  await page.keyboard.press('Escape');
  await expect(pageTitle).toContainText('Markdown標準機能テスト 更新');
  await expect(page.locator(`[data-line-number="${titleLine}"]`)).toContainText('# Markdown標準機能テスト');
  await expect(page.getByText('LIVE VAULT · Inbox/Markdown標準機能テスト 更新.md')).toBeVisible();

  const quote = page.locator('.structured-block--blockquote').first();
  await expect(quote).toHaveAttribute('data-line-number', String(quoteStartLine));
  await expect(quote).toHaveAttribute('data-line-end', String(quoteEndLine));
  const quoteBody = quote.locator('blockquote').first();
  await expect(quoteBody).toContainText('複数段落の引用を確認します');
  const quoteChildTops = await quoteBody.evaluate((element) =>
    Array.from(element.children).map((child) => child.getBoundingClientRect().top),
  );
  expect(quoteChildTops).toHaveLength(3);
  expect(quoteChildTops[1]).toBeGreaterThan(quoteChildTops[0]);
  expect(quoteChildTops[2]).toBeGreaterThan(quoteChildTops[1]);

  const table = page.locator('.structured-block--table');
  await expect(table).toHaveAttribute('data-line-number', String(tableStartLine));
  await expect(table).toHaveAttribute('data-line-end', String(tableEndLine));
  await expect(table.locator('table')).toContainText('中央・右寄せを確認');
  await expect(page.locator(`[data-line-number="${tableStartLine + 1}"]`)).toHaveCount(0);

  const fencedCode = page.locator('.structured-block--code').first();
  await expect(fencedCode).toHaveAttribute('data-line-number', String(codeStartLine));
  await expect(fencedCode).toHaveAttribute('data-line-end', String(codeEndLine));
  await expect(fencedCode.locator('pre')).toContainText('function describeMode');

  const urlLink = page.locator('a[href="https://example.com/path?q=markdown"]');
  const emailLink = page.locator('a[href="mailto:test@example.com"]');
  await expect(urlLink).toHaveText('https://example.com/path?q=markdown');
  await expect(emailLink).toHaveText('test@example.com');

  const clickableLine = page.locator(`[data-line-number="${editableTextLine}"]`);
  await clickableLine.click({ position: { x: 125, y: 12 } });
  await expect(clickableLine).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('.position')).not.toContainText(`line-${editableTextLine}:1`);
  await expect(page.locator('.vim-character-cursor')).toBeVisible();

  await clickableLine.dblclick({ position: { x: 125, y: 12 } });
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().length ?? 0)).toBeGreaterThan(0);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());

  await quote.click({ position: { x: 180, y: 30 } });
  await expect(quote).toHaveAttribute('aria-current', 'true');
  const tableCell = table.locator('tbody td').nth(1);
  await tableCell.click();
  await expect(tableCell).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.position')).toContainText('table 1:2');
  await page.keyboard.press('Escape');
  await expect(table).toHaveAttribute('aria-current', 'true');

  await page.keyboard.press('i');
  await expect(editor).toHaveAttribute(
    'aria-label',
    `${tableStartLine}行目から${tableEndLine}行目のMarkdownを編集`,
  );
  await page.keyboard.press('Escape');
  await expect(table).toHaveAttribute('aria-current', 'true');

  const headerCell = table.locator('thead th').nth(1);
  await headerCell.click();
  await expect(headerCell).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.position')).toContainText('table header:2');
  const normalHeaderHeight = await headerCell.evaluate((element) => element.getBoundingClientRect().height);
  await page.keyboard.press('Enter');
  await expect(editor).toHaveAttribute('aria-label', 'ヘッダ2列を編集');
  await expect.poll(async () => headerCell.evaluate((element) => element.getBoundingClientRect().height))
    .toBe(normalHeaderHeight);
  await page.keyboard.press('End');
  await editor.pressSequentially('更新');
  await page.keyboard.press('Escape');
  await expect(headerCell).toContainText('更新');
  await expect(headerCell).toHaveAttribute('aria-selected', 'true');

  const alignmentCell = table.locator('.source-table-alignment-row td').nth(1);
  await alignmentCell.click();
  await expect(page.locator('.position')).toContainText('table align:2');
  const normalAlignmentHeight = await alignmentCell.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  expect(normalAlignmentHeight).toBeLessThan(15);
  await expect(alignmentCell.locator('.source-table-alignment-value')).toHaveCSS(
    'clip-path',
    'inset(50%)',
  );
  await page.keyboard.press('Enter');
  await expect(editor).toHaveAttribute('aria-label', '配置指定2列を編集');
  await expect.poll(async () => alignmentCell.evaluate(
    (element) => element.getBoundingClientRect().height,
  )).toBeGreaterThan(normalAlignmentHeight);
  await page.keyboard.press('Meta+A');
  await editor.pressSequentially('---:');
  await page.keyboard.press('Escape');
  await expect(alignmentCell).toContainText('---:');

  await tableCell.click();
  const normalCellHeight = await tableCell.evaluate((element) => element.getBoundingClientRect().height);
  await page.keyboard.press('Enter');
  await expect(editor).toHaveAttribute('aria-label', '1行2列を編集');
  await expect.poll(async () => tableCell.evaluate((element) => element.getBoundingClientRect().height))
    .toBe(normalCellHeight);
  await page.keyboard.press('End');
  await editor.pressSequentially('済');
  await page.keyboard.press('Escape');
  await expect(tableCell).toContainText('完了済');
  await expect(tableCell).toHaveAttribute('aria-selected', 'true');

  await page.keyboard.press('i');
  await expect(editor).toHaveAttribute('aria-label', '1行2列を編集');
  await editor.pressSequentially('先');
  await page.keyboard.press('Escape');
  await expect(tableCell).toContainText('先完了済');

  await page.keyboard.press('a');
  await expect(editor).toHaveAttribute('aria-label', '1行2列を編集');
  await editor.pressSequentially('末');
  await page.keyboard.press('Escape');
  await expect(tableCell).toContainText('先完了済末');

  const initialColumnCount = await table.locator('thead th').count();
  const initialRowCount = await table.locator('tbody tr').count();
  await page.keyboard.press('I');
  await expect(table.locator('thead th')).toHaveCount(initialColumnCount + 1);
  await expect(page.locator('.position')).toContainText('table 1:2');

  await page.keyboard.press('A');
  await expect(table.locator('thead th')).toHaveCount(initialColumnCount + 2);
  await expect(page.locator('.position')).toContainText('table 1:3');

  await page.keyboard.press('O');
  await expect(table.locator('tbody tr')).toHaveCount(initialRowCount + 1);
  await expect(table.locator('tbody tr').first().locator('td').nth(2)).toHaveAttribute('aria-selected', 'true');

  await page.keyboard.press('o');
  await expect(table.locator('tbody tr')).toHaveCount(initialRowCount + 2);
  await expect(page.locator('.position')).toContainText('table 2:3');

  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await expect(table.locator('tbody tr')).toHaveCount(initialRowCount + 1);
  await page.keyboard.press('d');
  await page.keyboard.press('c');
  await expect(table.locator('thead th')).toHaveCount(initialColumnCount + 1);
  await expect(page.locator('.position')).toContainText('table 2:3');
  await page.keyboard.press('Escape');
  await expect(table).toHaveAttribute('aria-current', 'true');

  const scroller = page.getByTestId('workspace-scroll');
  const selected = page.locator('[aria-current="true"]');
  await page.keyboard.press('G');
  await expect(selected).toContainText('ここがファイル末尾の通常テキストです');
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  await page.keyboard.press('g');
  await page.keyboard.press('g');
  await expect(selected).toHaveAttribute('data-page-title', 'true');
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0);
});
