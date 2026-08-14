import { expect, test } from '@playwright/test';

test('moves paragraph → image → table → paragraph with one logical cursor', async ({ page }) => {
  await page.goto('/');
  const selectedBlock = page.locator('[aria-current="true"]');
  await expect(selectedBlock).toHaveAttribute('data-block-id', 'intro');

  await page.evaluate(() => document.body.focus());
  await page.keyboard.press('j');
  await expect(selectedBlock).toHaveAttribute('data-block-id', 'project-link');
  await page.keyboard.press('2');
  await page.keyboard.press('j');
  await expect(selectedBlock).toHaveAttribute('data-block-id', 'concept-image');

  await page.keyboard.press('Enter');
  await expect(page.getByTestId('media-lightbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('media-lightbox')).toBeHidden();

  await page.keyboard.press('j');
  await expect(selectedBlock).toHaveAttribute('data-block-id', 'project-table');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-cell="0:0"]')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('l');
  await page.keyboard.press('j');
  await expect(page.locator('[data-cell="1:1"]')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('j');
  await expect(selectedBlock).toHaveAttribute('data-block-id', 'outro');
});

test('enters text Insert mode with Enter and returns on Escape', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[aria-current="true"]')).toHaveAttribute('data-block-id', 'intro');
  await page.keyboard.press('Enter');
  const editor = page.getByTestId('insert-editor');
  await expect(editor).toBeFocused();
  await editor.pressSequentially('追記');
  await expect(editor).toContainText('追記');
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();
  await expect(page.locator('.mode-badge')).toHaveText('NORMAL');
  await expect(page.locator('[aria-current="true"]')).toHaveAttribute('data-block-id', 'intro');
});

test('returns to the top after the document has scrolled down', async ({ page }) => {
  await page.goto('/');
  const scroller = page.getByTestId('workspace-scroll');
  const selectedBlock = page.locator('[aria-current="true"]');
  await expect(selectedBlock).toHaveAttribute('data-block-id', 'intro');

  await page.keyboard.press('G');
  await expect(selectedBlock).toHaveAttribute('data-block-id', 'outro');
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  await page.keyboard.press('g');
  await page.keyboard.press('g');
  await expect(selectedBlock).toHaveAttribute('data-block-id', 'intro');
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeLessThan(10);
});
