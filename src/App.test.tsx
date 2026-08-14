import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { useCursorStore } from './stores/cursorStore';

function press(key: string) {
  fireEvent.keyDown(window, { key });
}

function selectedBlock() {
  return document.querySelector('[aria-current="true"]');
}

describe('Phase 0 walking skeleton', () => {
  beforeEach(() => {
    useCursorStore.getState().reset();
    localStorage.removeItem('oresidian.zoom-level');
    localStorage.removeItem('oresidian.open-note-history');
    document.documentElement.style.zoom = '';
  });

  it('zooms and resets the application with Command shortcuts', () => {
    render(<App />);
    fireEvent.keyDown(window, { key: '=', metaKey: true });
    expect(document.documentElement.style.zoom).toBe('1.1');
    fireEvent.keyDown(window, { key: '0', metaKey: true });
    expect(document.documentElement.style.zoom).toBe('1');
    fireEvent.keyDown(window, { key: '-', metaKey: true });
    expect(document.documentElement.style.zoom).toBe('0.9');
  });

  it('opens a new window with Command + N', () => {
    const openWindow = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<App />);
    fireEvent.keyDown(window, { key: 'n', metaKey: true });
    expect(openWindow).toHaveBeenCalledWith(window.location.href, '_blank', 'noopener,noreferrer');
    openWindow.mockRestore();
  });

  it('toggles the left pane', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '左ペインを隠す' }));
    expect(document.querySelector('.app-shell')).toHaveClass('is-sidebar-collapsed');
    expect(screen.getByRole('button', { name: '左ペインを表示' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '左ペインを表示' }));
    expect(document.querySelector('.app-shell')).not.toHaveClass('is-sidebar-collapsed');
  });

  it('opens keyboard help with ? in Normal mode and Command + /', () => {
    render(<App />);
    press('?');
    expect(screen.getByRole('dialog', { name: 'キーボードショートカット' })).toBeInTheDocument();
    press('Escape');
    expect(screen.queryByRole('dialog', { name: 'キーボードショートカット' })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: '/', metaKey: true });
    expect(screen.getByRole('dialog', { name: 'キーボードショートカット' })).toBeInTheDocument();
  });

  it('restores the last opened note and lists opened notes newest first in Command + P', () => {
    localStorage.setItem('oresidian.open-note-history', JSON.stringify([
      'Projects/newest.md',
      'Inbox/older.md',
    ]));
    render(<App />);

    expect(screen.getByRole('tab', { name: 'newest' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(window, { key: 'p', metaKey: true });

    const results = Array.from(document.querySelectorAll('.vault-search-modal-result'));
    expect(results.map((result) => result.textContent)).toEqual([
      'newestProjects/newest.md',
      'olderInbox/older.md',
    ]);
  });

  it('moves the logical cursor even when DOM focus is elsewhere', () => {
    render(<App />);
    document.body.focus();
    press('j');
    expect(selectedBlock()).toHaveAttribute('data-block-id', 'project-link');
    press('3');
    press('j');
    expect(selectedBlock()).toHaveAttribute('data-block-id', 'project-table');
  });

  it('opens a document link with Enter or a click', async () => {
    render(<App />);
    press('j');
    press('Enter');
    await waitFor(() => expect(screen.getByText('Projects/声優プロジェクト.md')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '[[声優プロジェクト]]を開く' }));
    expect(screen.getByText('Projects/声優プロジェクト.md')).toBeInTheDocument();
  });

  it('switches the current tab when opening a note and adds tabs only with the add button', async () => {
    render(<App />);
    press('j');
    press('Enter');
    await waitFor(() => expect(screen.getByRole('tab', { name: '声優プロジェクト' })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.queryByRole('tab', { name: '260808_test' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '新しいタブを開く' }));
    expect(screen.getByRole('tab', { name: '新しいタブ' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('左のファイル一覧からノートを選択してください')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新規ファイルを作成' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '声優プロジェクトを閉じる' }));
    expect(screen.queryByRole('tab', { name: '声優プロジェクト' })).not.toBeInTheDocument();
  });

  it('shows a window close button beside the only tab', () => {
    render(<App />);
    expect(screen.getByRole('button', { name: 'ウインドウを閉じる' })).toBeInTheDocument();
  });

  it('offers New note when a vault folder is right-clicked', () => {
    render(<App />);
    fireEvent.contextMenu(document.querySelector('[data-vault-path="Inbox"]')!);
    const menu = screen.getByRole('menu');
    expect(menu).toBeInTheDocument();
    expect(menu.parentElement).toBe(document.body);
    expect(screen.getByRole('menuitem', { name: 'New note' })).toBeInTheDocument();
  });

  it('restores the logical cursor when returning from a link, including a self-link', async () => {
    render(<App />);
    press('j');
    press('Enter');
    await waitFor(() => expect(screen.getByText('Projects/声優プロジェクト.md')).toBeInTheDocument());

    press('j');
    fireEvent.keyDown(window, { key: '[', metaKey: true });
    await waitFor(() => expect(selectedBlock()).toHaveAttribute('data-block-id', 'project-link'));

    fireEvent.click(screen.getByRole('button', { name: '[[声優プロジェクト]]を開く' }));
    await waitFor(() => expect(screen.getByText('Projects/声優プロジェクト.md')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '[[声優プロジェクト]]を開く' }));
    press('j');
    fireEvent.keyDown(window, { key: '[', metaKey: true });
    await waitFor(() => expect(selectedBlock()).toHaveAttribute('data-block-id', 'project-link'));
  });

  it('uses native titlebar space and exposes draggable top regions', () => {
    render(<App />);
    expect(document.querySelector('.traffic-lights')).not.toBeInTheDocument();
    expect(document.querySelector('.sidebar-titlebar')).toHaveAttribute('data-tauri-drag-region');
    expect(document.querySelector('.topbar')).toHaveAttribute('data-tauri-drag-region');
  });

  it('selects blocks and table cells with the mouse', () => {
    render(<App />);
    fireEvent(
      document.querySelector('[data-block-id="outro"]')!,
      new MouseEvent('pointerdown', { bubbles: true, button: 0 }),
    );
    expect(selectedBlock()).toHaveAttribute('data-block-id', 'outro');

    fireEvent(
      document.querySelector('[data-cell="1:2"]')!,
      new MouseEvent('pointerdown', { bubbles: true, button: 0 }),
    );
    expect(document.querySelector('[data-cell="1:2"]')).toHaveAttribute('aria-selected', 'true');
    expect(useCursorStore.getState().cursor.target).toEqual({
      kind: 'tableCell',
      blockId: 'project-table',
      row: 1,
      column: 2,
    });
  });

  it('navigates into and out of the table by keyboard', () => {
    render(<App />);
    press('4');
    press('j');
    press('Enter');
    expect(document.querySelector('[data-cell="0:0"]')).toHaveAttribute('aria-selected', 'true');
    press('l');
    press('j');
    expect(document.querySelector('[data-cell="1:1"]')).toHaveAttribute('aria-selected', 'true');
    press('j');
    expect(selectedBlock()).toHaveAttribute('data-block-id', 'outro');
  });

  it('opens and closes an image without moving DOM focus to a widget', () => {
    render(<App />);
    press('3');
    press('j');
    press('Enter');
    expect(screen.getByTestId('media-lightbox')).toBeInTheDocument();
    press('Escape');
    expect(screen.queryByTestId('media-lightbox')).not.toBeInTheDocument();
    expect(selectedBlock()).toHaveAttribute('data-block-id', 'concept-image');
  });

  it('delegates paragraph editing and restores Normal mode with Escape', async () => {
    render(<App />);
    press('i');
    await waitFor(() => expect(screen.getByTestId('insert-editor')).toHaveFocus());
    expect(screen.getByText('INSERT')).toBeInTheDocument();
    press('Escape');
    expect(screen.queryByTestId('insert-editor')).not.toBeInTheDocument();
    expect(screen.getByText('NORMAL')).toBeInTheDocument();
    expect(selectedBlock()).toHaveAttribute('data-block-id', 'intro');
  });
});
