import { expect, test } from '@playwright/test';

test('opens notes from the Vault tree and creates new notes directly in Inbox', async ({ page }) => {
  await page.addInitScript(() => {
    const notes: Record<string, { content: string; revision: string }> = {
      'Inbox/260808_test.md': { content: '# First note\n\nfirst body', revision: 'first' },
      'Projects/second.md': { content: '# Second note\n\nsecond body', revision: 'second' },
    };
    Object.assign(globalThis, { isTauri: true });
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args?: Record<string, string>) => {
          if (command === 'list_vault_tree') {
            return [
              {
                name: 'Inbox', path: 'Inbox', kind: 'folder',
                children: Object.keys(notes)
                  .filter((path) => path.startsWith('Inbox/'))
                  .map((path) => ({
                    name: path.split('/').at(-1), path, kind: 'note', children: [],
                  })),
              },
              {
                name: 'Projects', path: 'Projects', kind: 'folder', children: [
                  { name: 'second.md', path: 'Projects/second.md', kind: 'note', children: [] },
                ],
              },
            ];
          }
          if (command === 'read_note') {
            const note = notes[args?.path ?? ''];
            if (!note) throw new Error('not found');
            return { path: args?.path, ...note, modifiedAtMs: 0 };
          }
          if (command === 'create_inbox_note') {
            const name = args?.name ?? '';
            const path = `Inbox/${name}.md`;
            const content = '';
            notes[path] = { content, revision: `created-${name}` };
            return { path, content, revision: `created-${name}`, modifiedAtMs: 1 };
          }
          if (command === 'write_note') {
            const path = args?.path ?? '';
            const current = notes[path];
            if (!current || current.revision !== args?.expectedRevision) throw new Error('revision conflict');
            notes[path] = { content: args?.content ?? '', revision: `${current.revision}-next` };
            return { path, ...notes[path], modifiedAtMs: 2 };
          }
          throw new Error(`Unexpected command: ${command}`);
        },
      },
    });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'First note' }).first()).toBeVisible();
  await expect(page.locator('[data-vault-path="Inbox/260808_test.md"]')).toHaveAttribute('aria-current', 'page');

  await page.locator('[data-vault-path="Projects"]').click();
  await page.locator('[data-vault-path="Projects/second.md"]').click();
  await expect(page.getByRole('heading', { name: 'Second note' }).first()).toBeVisible();
  await expect(page.locator('[data-vault-path="Projects/second.md"]')).toHaveAttribute('aria-current', 'page');

  await page.getByRole('button', { name: /New note/ }).click();
  await expect(page.getByTestId('insert-editor')).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Untitled' }).first()).toBeVisible();
  await expect(page.locator('[data-vault-path="Inbox/Untitled.md"]')).toHaveAttribute('aria-current', 'page');
});
