import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import {
  canUseVaultIpc,
  chooseVault,
  createNote,
  duplicateNote,
  errorMessage,
  listVaultTree,
  moveNoteToTrash,
  type VaultTreeEntry,
} from '../../ipc/vault';

type VaultSidebarProps = {
  activeNotePath: string;
  isHidden?: boolean;
  onOpenNote: (path: string, startInTitleEdit?: boolean) => void;
};

function ancestorFolders(path: string) {
  const parts = path.split('/');
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'));
}

function fallbackTree(activeNotePath: string): VaultTreeEntry[] {
  const [folder = 'Inbox', name = activeNotePath] = activeNotePath.split('/');
  return [{
    name: folder,
    path: folder,
    kind: 'folder',
    children: [{ name, path: activeNotePath, kind: 'file', children: [] }],
  }];
}

function TreeEntry({
  entry,
  depth,
  activeNotePath,
  expanded,
  onToggleFolder,
  onOpenNote,
  onContextMenu,
  contextTargetPath,
}: {
  entry: VaultTreeEntry;
  depth: number;
  activeNotePath: string;
  expanded: Set<string>;
  onToggleFolder: (path: string) => void;
  onOpenNote: (path: string) => void;
  onContextMenu: (entry: VaultTreeEntry, x: number, y: number) => void;
  contextTargetPath?: string;
}) {
  const isFolder = entry.kind === 'folder';
  const isExpanded = expanded.has(entry.path);
  const active = !isFolder && entry.path === activeNotePath;
  const contextTarget = entry.path === contextTargetPath;
  return (
    <li className={isFolder ? 'vault-tree-folder' : 'vault-tree-note'}>
      <button
        type="button"
        tabIndex={-1}
        className={`vault-tree-row${active ? ' is-active' : ''}${contextTarget ? ' is-context-target' : ''}`}
        style={{ '--tree-depth': depth } as CSSProperties}
        data-vault-path={entry.path}
        aria-current={active ? 'page' : undefined}
        aria-expanded={isFolder ? isExpanded : undefined}
        onClick={() => isFolder ? onToggleFolder(entry.path) : onOpenNote(entry.path)}
        onContextMenu={(event) => {
          event.preventDefault();
          onContextMenu(entry, event.clientX, event.clientY);
        }}
      >
        <span className="vault-tree-disclosure" aria-hidden="true">
          {isFolder ? isExpanded ? '⌄' : '›' : '·'}
        </span>
        <span className="vault-tree-icon" aria-hidden="true">{isFolder ? '□' : '◇'}</span>
        <span className="vault-tree-name">{entry.kind === 'file' ? entry.name : entry.name.replace(/\.md$/, '')}</span>
      </button>
      {isFolder && isExpanded && entry.children.length > 0 && (
        <ul className="vault-tree-list">
          {entry.children.map((child) => (
            <TreeEntry
              key={child.path}
              entry={child}
              depth={depth + 1}
              activeNotePath={activeNotePath}
              expanded={expanded}
              onToggleFolder={onToggleFolder}
              onOpenNote={onOpenNote}
              onContextMenu={onContextMenu}
              contextTargetPath={contextTargetPath}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export function VaultSidebar({ activeNotePath, isHidden = false, onOpenNote }: VaultSidebarProps) {
  const tauriAvailable = canUseVaultIpc();
  const [tree, setTree] = useState<VaultTreeEntry[]>(() => fallbackTree(activeNotePath));
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(ancestorFolders(activeNotePath)),
  );
  const [loading, setLoading] = useState(tauriAvailable);
  const [error, setError] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ entry: VaultTreeEntry; x: number; y: number }>();
  const [actionStatus, setActionStatus] = useState<string>();
  const contextMenuRef = useRef<HTMLDivElement>(null);

  const reloadTree = async () => {
    if (!tauriAvailable) return;
    setLoading(true);
    setError(undefined);
    try {
      const entries = await listVaultTree();
      setTree(entries);
      return entries;
    } catch (reason: unknown) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reloadTree();
    // Refresh after opening or renaming a note so the active path and tree
    // remain consistent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNotePath, tauriAvailable]);

  useEffect(() => {
    setExpanded((current) => {
      const next = new Set(current);
      ancestorFolders(activeNotePath).forEach((path) => next.add(path));
      return next;
    });
  }, [activeNotePath]);

  useEffect(() => {
    if (!contextMenu) return;

    const closeOnOutsidePointerDown = (event: PointerEvent) => {
      if (!contextMenuRef.current?.contains(event.target as Node)) {
        setContextMenu(undefined);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(undefined);
    };

    window.addEventListener('pointerdown', closeOnOutsidePointerDown, true);
    window.addEventListener('keydown', closeOnEscape, true);
    return () => {
      window.removeEventListener('pointerdown', closeOnOutsidePointerDown, true);
      window.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [contextMenu]);

  const visibleTree = useMemo(
    () => tree.length > 0 ? tree : fallbackTree(activeNotePath),
    [activeNotePath, tree],
  );

  const toggleFolder = (path: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const createNewNote = async (folder?: string) => {
    if (creating) return;
    setError(undefined);
    if (!tauriAvailable) {
      setError('新規ノート作成はTauriアプリで利用できます。');
      return;
    }
    setCreating(true);
    setError(undefined);
    try {
      const note = await createNote('Untitled', folder);
      await reloadTree();
      if (folder) {
        setExpanded((current) => new Set(current).add(folder));
        setActionStatus(`${folder}/ に新規ノートを作成しました`);
      }
      onOpenNote(note.path, true);
    } catch (reason: unknown) {
      setError(errorMessage(reason));
    } finally {
      setCreating(false);
    }
  };

  const duplicate = async (path: string) => {
    if (!tauriAvailable) return;
    setContextMenu(undefined);
    setActionStatus('複製しています…');
    setError(undefined);
    try {
      const note = await duplicateNote(path);
      await reloadTree();
      onOpenNote(note.path);
      setActionStatus('複製を作成しました');
    } catch (reason: unknown) {
      setError(errorMessage(reason));
    } finally {
      window.setTimeout(() => setActionStatus(undefined), 2000);
    }
  };

  const moveToTrash = async (path: string) => {
    if (!tauriAvailable) {
      setError('ゴミ箱への移動はTauriアプリで利用できます。');
      return;
    }
    setContextMenu(undefined);
    setActionStatus('ゴミ箱に移動しています…');
    setError(undefined);
    try {
      await moveNoteToTrash(path);
      const entries = await reloadTree();
      if (path === activeNotePath) {
        const next = (entries ?? []).flatMap(function collect(entry): VaultTreeEntry[] {
          return entry.kind === 'file' ? [entry] : entry.children.flatMap(collect);
        }).find((entry) => entry.path !== path);
        if (next) onOpenNote(next.path);
      }
      setActionStatus('ゴミ箱に移動しました');
    } catch (reason: unknown) {
      setError(errorMessage(reason));
    } finally {
      window.setTimeout(() => setActionStatus(undefined), 2500);
    }
  };

  const copyLink = async (path: string) => {
    setContextMenu(undefined);
    try {
      await navigator.clipboard.writeText(`[[${path.replace(/\.md$/, '')}]]`);
    } catch (reason: unknown) {
      setError(`リンクをコピーできませんでした: ${errorMessage(reason)}`);
    }
  };

  return (
    <aside className={`sidebar${isHidden ? ' is-hidden' : ''}`} aria-hidden={isHidden}>
      <div className="sidebar-titlebar" data-tauri-drag-region aria-hidden="true" />

      {/* <div className="brand">
        <span className="brand-mark">O</span>
        <div><strong>Oresidian</strong><small>LOCAL VAULT</small></div>
      </div> */}

      <div className="vault-section-heading">
        <span>OBSIDIAN VAULT</span>
        <button
          type="button"
          className="vault-reload-button"
          tabIndex={-1}
          onClick={() => { void reloadTree(); }}
          aria-label="Vaultツリーを再読み込み"
        >↻</button>
        <button
          type="button"
          className="vault-reload-button"
          tabIndex={-1}
          onClick={() => {
            if (!tauriAvailable) return;
            void chooseVault().then((changed) => {
              if (!changed) return;
              // Note paths belong to the previous Vault. Start the refreshed
              // UI without restoring them after the native state switches.
              localStorage.removeItem('oresidian.open-note-history');
              window.location.reload();
            }).catch((reason: unknown) => setError(errorMessage(reason)));
          }}
          aria-label="Vaultを切り替える"
          title="Vaultを切り替える"
        >⌁</button>
      </div>
      <div className="vault-actions">
        <button type="button" tabIndex={-1} className="vault-new-note" onClick={() => { void createNewNote(); }} disabled={creating}>
          <span>＋</span> New note
        </button>
        <span>→ default folder</span>
      </div>
      <nav className="vault-tree" aria-label="Vaultファイル一覧">
        {loading && <p className="vault-tree-message">読み込み中…</p>}
        {!loading && (
          <ul className="vault-tree-list vault-tree-list--root">
            {visibleTree.map((entry) => (
              <TreeEntry
                key={entry.path}
                entry={entry}
                depth={0}
                activeNotePath={activeNotePath}
                expanded={expanded}
                onToggleFolder={toggleFolder}
                onOpenNote={onOpenNote}
                onContextMenu={(entry, x, y) => setContextMenu({ entry, x, y })}
                contextTargetPath={contextMenu?.entry.path}
              />
            ))}
          </ul>
        )}
      </nav>
      {contextMenu && createPortal(
        <div ref={contextMenuRef} className="vault-context-menu" role="menu" style={{ left: contextMenu.x, top: contextMenu.y }}>
          {contextMenu.entry.kind === 'folder' ? <button
            type="button"
            role="menuitem"
            disabled={creating}
            onClick={() => {
              setContextMenu(undefined);
              void createNewNote(contextMenu.entry.path);
            }}
          >New note</button> : contextMenu.entry.path.toLowerCase().endsWith('.md') ? <>
            <button type="button" role="menuitem" onClick={() => { void duplicate(contextMenu.entry.path); }}>複製</button>
            <button type="button" role="menuitem" onClick={() => { void copyLink(contextMenu.entry.path); }}>リンクをコピー</button>
            <button type="button" role="menuitem" className="is-danger" onClick={() => { void moveToTrash(contextMenu.entry.path); }}>ゴミ箱に入れる</button>
          </> : null}
        </div>
      , document.body)}
      {actionStatus && <p className="vault-tree-status" role="status">{actionStatus}</p>}
      {error && <p className="vault-tree-error" role="alert">{error}</p>}
    </aside>
  );
}
