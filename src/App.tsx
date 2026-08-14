import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import { VaultSidebar } from './features/sidebar/VaultSidebar';
import { VaultSearchModal } from './features/search/VaultSearchModal';
import { HeadingSymbolModal } from './features/search/HeadingSymbolModal';
import { KeyboardHelpModal } from './features/help/KeyboardHelpModal';
import { useGlobalKeymap } from './features/keymap/useGlobalKeymap';
import { InitialDocument } from './features/viewer/InitialDocument';
import { FilePreview } from './features/viewer/FilePreview';
import { canUseVaultIpc, createNote, errorMessage, getVaultAppearance, INITIAL_NOTE_PATH, openExternalUrl, openMedia, openVaultSettings, type VaultAppearance } from './ipc/vault';
import { useCursorStore } from './stores/cursorStore';
import type { LogicalCursor } from './core/cursor';
import './styles/app.css';

type NavigationEntry = {
  path: string;
  cursor: LogicalCursor;
};

type NoteTab = {
  id: number;
  path?: string;
};

const ZOOM_STORAGE_KEY = 'oresidian.zoom-level';
const LEGACY_ZOOM_STORAGE_KEY = 'vimsidian.zoom-level';
const OPEN_NOTE_HISTORY_STORAGE_KEY = 'oresidian.open-note-history';
const DEFAULT_ZOOM = 1;
const ZOOM_STEP = 0.1;
const MIN_ZOOM = 0.7;
const MAX_ZOOM = 1.5;
const MAX_OPEN_NOTE_HISTORY = 100;

function storedZoomLevel() {
  const value = Number(localStorage.getItem(ZOOM_STORAGE_KEY) ?? localStorage.getItem(LEGACY_ZOOM_STORAGE_KEY));
  return Number.isFinite(value) && value >= MIN_ZOOM && value <= MAX_ZOOM
    ? value
    : DEFAULT_ZOOM;
}

function storedOpenNoteHistory() {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(OPEN_NOTE_HISTORY_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    return Array.from(new Set(value.filter((path): path is string => typeof path === 'string' && path.length > 0)))
      .slice(0, MAX_OPEN_NOTE_HISTORY);
  } catch {
    return [];
  }
}

function tabLabel(path?: string) {
  if (!path) return '新しいタブ';
  const name = path.split('/').at(-1) ?? path;
  return name.replace(/\.md$/i, '');
}

function isMarkdownFile(path: string) {
  return path.toLowerCase().endsWith('.md');
}

function ModeBadge() {
  const mode = useCursorStore((state) => state.mode);
  return <span className={`mode-badge mode-badge--${mode}`}>{mode.toUpperCase()}</span>;
}

function useViewportHeight() {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const sync = () => {
      const height = Math.round(viewport?.height ?? window.innerHeight);
      document.documentElement.style.setProperty('--app-viewport-height', `${height}px`);
    };
    sync();
    window.addEventListener('resize', sync);
    viewport?.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('resize', sync);
      viewport?.removeEventListener('resize', sync);
    };
  }, []);
}

function App() {
  useViewportHeight();
  useGlobalKeymap();
  const [zoomLevel, setZoomLevel] = useState(storedZoomLevel);
  const [openNoteHistory, setOpenNoteHistory] = useState(storedOpenNoteHistory);
  const [activeNotePath, setActiveNotePath] = useState(() => storedOpenNoteHistory()[0] ?? INITIAL_NOTE_PATH);
  const [tabs, setTabs] = useState<NoteTab[]>(() => [{ id: 1, path: storedOpenNoteHistory()[0] ?? INITIAL_NOTE_PATH }]);
  const [activeTabId, setActiveTabId] = useState(1);
  const [nextTabId, setNextTabId] = useState(2);
  const [backStack, setBackStack] = useState<NavigationEntry[]>([]);
  const [forwardStack, setForwardStack] = useState<NavigationEntry[]>([]);
  const [navigationCursor, setNavigationCursor] = useState<{ id: number; cursor: LogicalCursor }>();
  const [navigationSequence, setNavigationSequence] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [headingSearchOpen, setHeadingSearchOpen] = useState(false);
  const [keyboardHelpOpen, setKeyboardHelpOpen] = useState(false);
  const [titleEditPath, setTitleEditPath] = useState<string>();
  const [creatingNewFile, setCreatingNewFile] = useState(false);
  const [newFileError, setNewFileError] = useState<string>();
  const announcement = useCursorStore((state) => state.announcement);
  const cursor = useCursorStore((state) => state.cursor);
  const target = cursor.target;
  const keymapState = useCursorStore((state) => state.keymapState);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const notePath = activeTab?.path ?? '新しいタブ';
  const pendingNoteOpen = useCursorStore((state) => state.pendingNoteOpen);
  const clearPendingNoteOpen = useCursorStore((state) => state.clearPendingNoteOpen);
  const pendingLinkOpen = useCursorStore((state) => state.pendingLinkOpen);
  const clearPendingLinkOpen = useCursorStore((state) => state.clearPendingLinkOpen);
  const recentNotePaths = useMemo(() => openNoteHistory, [openNoteHistory]);

  useEffect(() => {
    setOpenNoteHistory((history) => {
      const next = [activeNotePath, ...history.filter((path) => path !== activeNotePath)]
        .slice(0, MAX_OPEN_NOTE_HISTORY);
      localStorage.setItem(OPEN_NOTE_HISTORY_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, [activeNotePath]);

  useEffect(() => {
    if (!canUseVaultIpc()) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    const applyTheme = ({ theme }: VaultAppearance) => {
      document.documentElement.dataset.theme = theme;
    };
    void getVaultAppearance()
      .then(({ theme }) => {
        if (active) applyTheme({ theme });
      })
      .catch(() => {
        // Keep the default dark appearance when the settings file is invalid.
      });
    void listen<VaultAppearance>('vault://appearance-changed', (event) => {
      applyTheme(event.payload);
    }).then((cleanup) => { unlisten = cleanup; });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const openNewWindow = useCallback(() => {
    if (canUseVaultIpc()) {
      const label = `oresidian-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
      new WebviewWindow(label, {
        url: '/',
        title: 'Oresidian',
        width: 1180,
        height: 800,
        minWidth: 840,
        minHeight: 620,
        resizable: true,
        titleBarStyle: 'overlay',
        hiddenTitle: true,
      });
      return;
    }
    window.open(window.location.href, '_blank', 'noopener,noreferrer');
  }, []);

  useEffect(() => {
    localStorage.setItem(ZOOM_STORAGE_KEY, String(zoomLevel));
    if (canUseVaultIpc()) {
      void getCurrentWebview().setZoom(zoomLevel);
      return;
    }
    document.documentElement.style.zoom = String(zoomLevel);
  }, [zoomLevel]);

  const updateActiveTabPath = useCallback((path: string) => {
    setTabs((current) => current.map((tab) => (
      tab.id === activeTabId ? { ...tab, path } : tab
    )));
  }, [activeTabId]);

  const createNewFile = useCallback(async () => {
    if (creatingNewFile) return;
    if (!canUseVaultIpc()) {
      setNewFileError('新規ファイル作成はTauriアプリで利用できます。');
      return;
    }
    setCreatingNewFile(true);
    setNewFileError(undefined);
    try {
      const note = await createNote('Untitled');
      setActiveNotePath(note.path);
      updateActiveTabPath(note.path);
      setNavigationCursor(undefined);
      setNavigationSequence((sequence) => sequence + 1);
      setTitleEditPath(note.path);
    } catch (reason: unknown) {
      setNewFileError(errorMessage(reason));
    } finally {
      setCreatingNewFile(false);
    }
  }, [creatingNewFile, updateActiveTabPath]);

  const selectTab = useCallback((tab: NoteTab) => {
    if (tab.id === activeTabId) return;
    setActiveTabId(tab.id);
    if (tab.path) setActiveNotePath(tab.path);
    setNavigationCursor(undefined);
    setNavigationSequence((sequence) => sequence + 1);
    setTitleEditPath(undefined);
  }, [activeTabId]);

  const addTab = useCallback(() => {
    setTabs((current) => [...current, { id: nextTabId }]);
    setActiveTabId(nextTabId);
    setNextTabId((id) => id + 1);
    setNavigationCursor(undefined);
    setNavigationSequence((sequence) => sequence + 1);
    setTitleEditPath(undefined);
  }, [nextTabId]);

  const closeTab = useCallback((id: number) => {
    setTabs((current) => {
      if (current.length === 1) return current;
      const index = current.findIndex((tab) => tab.id === id);
      const next = current.filter((tab) => tab.id !== id);
      if (id === activeTabId) {
        const replacement = next[Math.min(Math.max(index, 0), next.length - 1)];
        setActiveTabId(replacement.id);
        if (replacement.path) setActiveNotePath(replacement.path);
        setNavigationCursor(undefined);
        setNavigationSequence((sequence) => sequence + 1);
        setTitleEditPath(undefined);
      }
      return next;
    });
  }, [activeTabId]);

  const closeActiveTab = useCallback(() => {
    if (tabs.length === 1) {
      if (canUseVaultIpc()) void getCurrentWindow().close();
      return;
    }
    closeTab(activeTabId);
  }, [activeTabId, closeTab, tabs.length]);

  const openNote = useCallback((path: string) => {
    const cursor = useCursorStore.getState().cursor;
    setBackStack((stack) => [...stack, { path: activeNotePath, cursor }].slice(-100));
    setForwardStack([]);
    setActiveNotePath(path);
    updateActiveTabPath(path);
    setNavigationCursor(undefined);
    setNavigationSequence((sequence) => sequence + 1);
    setTitleEditPath(undefined);
  }, [activeNotePath, updateActiveTabPath]);
  const goBack = useCallback(() => {
    setBackStack((stack) => {
      const previous = stack.at(-1);
      if (!previous) return stack;
      setForwardStack((forward) => [
        { path: activeNotePath, cursor: useCursorStore.getState().cursor },
        ...forward,
      ].slice(0, 100));
      setActiveNotePath(previous.path);
      updateActiveTabPath(previous.path);
      setNavigationCursor((current) => ({ id: (current?.id ?? 0) + 1, cursor: previous.cursor }));
      setNavigationSequence((sequence) => sequence + 1);
      setTitleEditPath(undefined);
      return stack.slice(0, -1);
    });
  }, [activeNotePath, updateActiveTabPath]);
  const goForward = useCallback(() => {
    setForwardStack((stack) => {
      const next = stack[0];
      if (!next) return stack;
      setBackStack((back) => [...back, { path: activeNotePath, cursor: useCursorStore.getState().cursor }].slice(-100));
      setActiveNotePath(next.path);
      updateActiveTabPath(next.path);
      setNavigationCursor((current) => ({ id: (current?.id ?? 0) + 1, cursor: next.cursor }));
      setNavigationSequence((sequence) => sequence + 1);
      setTitleEditPath(undefined);
      return stack.slice(1);
    });
  }, [activeNotePath, updateActiveTabPath]);

  useEffect(() => {
    if (!pendingNoteOpen) return;
    openNote(pendingNoteOpen.path);
    clearPendingNoteOpen(pendingNoteOpen.id);
  }, [clearPendingNoteOpen, openNote, pendingNoteOpen]);

  useEffect(() => {
    if (!pendingLinkOpen) return;
    void (pendingLinkOpen.kind === 'external'
      ? openExternalUrl(pendingLinkOpen.path)
      : openMedia(pendingLinkOpen.notePath, pendingLinkOpen.path));
    clearPendingLinkOpen(pendingLinkOpen.id);
  }, [clearPendingLinkOpen, pendingLinkOpen]);

  useEffect(() => {
    const onNavigationInput = (event: KeyboardEvent | MouseEvent) => {
      if (event instanceof KeyboardEvent && event.metaKey && !event.ctrlKey && !event.altKey) {
        if (event.key === '=' || event.key === '+') {
          event.preventDefault();
          setZoomLevel((level) => Math.min(MAX_ZOOM, Math.round((level + ZOOM_STEP) * 100) / 100));
        }
        if (event.key === '-') {
          event.preventDefault();
          setZoomLevel((level) => Math.max(MIN_ZOOM, Math.round((level - ZOOM_STEP) * 100) / 100));
        }
        if (event.key === '0') {
          event.preventDefault();
          setZoomLevel(DEFAULT_ZOOM);
        }
        if (event.key.toLowerCase() === 'n') {
          event.preventDefault();
          openNewWindow();
        }
        if (event.key === ',') {
          event.preventDefault();
          if (canUseVaultIpc()) void openVaultSettings();
        }
        if (event.key === '[') { event.preventDefault(); goBack(); }
        if (event.key === ']') { event.preventDefault(); goForward(); }
        if (event.key.toLowerCase() === 'p') { event.preventDefault(); setSearchOpen(true); }
        if (event.key === '/') { event.preventDefault(); setKeyboardHelpOpen(true); }
        if (event.shiftKey && event.key.toLowerCase() === 'o') {
          event.preventDefault();
          setHeadingSearchOpen(true);
        }
        if (event.key.toLowerCase() === 'w') { event.preventDefault(); closeActiveTab(); }
      }
      if (
        event instanceof KeyboardEvent &&
        event.key === '?' &&
        !event.isComposing &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        useCursorStore.getState().mode === 'normal'
      ) {
        event.preventDefault();
        setKeyboardHelpOpen(true);
      }
      if (event instanceof MouseEvent && (event.button === 3 || event.button === 4)) {
        event.preventDefault();
        if (event.button === 3) goBack(); else goForward();
      }
    };
    window.addEventListener('keydown', onNavigationInput, { capture: true });
    window.addEventListener('mousedown', onNavigationInput, { capture: true });
    return () => {
      window.removeEventListener('keydown', onNavigationInput, { capture: true });
      window.removeEventListener('mousedown', onNavigationInput, { capture: true });
    };
  }, [closeActiveTab, goBack, goForward, openNewWindow]);

  const position = target.kind === 'tableCell'
    ? target.row === -2
      ? `table header:${target.column + 1}`
      : target.row === -1
        ? `table align:${target.column + 1}`
      : `table ${target.row + 1}:${target.column + 1}`
    : `${target.blockId}:${(cursor.characterOffset ?? 0) + 1}`;
  const pending = `${keymapState.countBuffer}${keymapState.pendingKey ?? ''}`;

  return (
    <div className={`app-shell${sidebarOpen ? '' : ' is-sidebar-collapsed'}`}>
      <VaultSidebar
        activeNotePath={activeNotePath}
        isHidden={!sidebarOpen}
        onOpenNote={(path, startInTitleEdit) => {
          if (startInTitleEdit) {
            openNote(path);
            setTitleEditPath(path);
          } else openNote(path);
        }}
      />

      <main className="workspace">
        <header className="topbar" data-tauri-drag-region>
          <div className="topbar-navigation">
            <button
              type="button"
              tabIndex={-1}
              onClick={() => setSidebarOpen((open) => !open)}
              aria-label={sidebarOpen ? '左ペインを隠す' : '左ペインを表示'}
              title={sidebarOpen ? '左ペインを隠す' : '左ペインを表示'}
            >☰</button>
            <button type="button" tabIndex={-1} onClick={() => setSearchOpen(true)} aria-label="検索">⌕</button>
            <button type="button" tabIndex={-1} onClick={() => setKeyboardHelpOpen(true)} aria-label="操作ヘルプ" title="操作ヘルプ（? または ⌘/）">?</button>
            <button type="button" tabIndex={-1} onClick={goBack} disabled={backStack.length === 0} aria-label="戻る">←</button>
            <button type="button" tabIndex={-1} onClick={goForward} disabled={forwardStack.length === 0} aria-label="進む">→</button>
          </div>
          <div className="breadcrumb" data-tauri-drag-region><span data-tauri-drag-region>Obsidian Vault</span><i data-tauri-drag-region>/</i><strong data-tauri-drag-region>{notePath}</strong></div>
          <div className="topbar-meta" data-tauri-drag-region><span className="sync-dot" data-tauri-drag-region /> LOCAL</div>
        </header>
        <div className="note-tabs" role="tablist" aria-label="開いているノート">
          {tabs.map((tab) => (
            <div key={tab.id} className={`note-tab${tab.id === activeTabId ? ' is-active' : ''}`}>
              <button
                type="button"
                role="tab"
                aria-selected={tab.id === activeTabId}
                className="note-tab-select"
                title={tab.path}
                onClick={() => selectTab(tab)}
              >{tabLabel(tab.path)}</button>
              <button
                type="button"
                className="note-tab-close"
                aria-label={tabs.length === 1 ? 'ウインドウを閉じる' : `${tabLabel(tab.path)}を閉じる`}
                title={tabs.length === 1 ? 'ウインドウを閉じる' : 'タブを閉じる'}
                onClick={() => tabs.length === 1 ? closeActiveTab() : closeTab(tab.id)}
              >×</button>
            </div>
          ))}
          <button type="button" className="note-tab-add" aria-label="新しいタブを開く" title="新しいタブ" onClick={addTab}>＋</button>
        </div>
        <div className="workspace-scroll" data-testid="workspace-scroll">
          {activeTab?.path && isMarkdownFile(activeNotePath) ? <InitialDocument
            key={navigationSequence}
            notePath={activeNotePath}
            navigationCursor={navigationCursor}
            startInTitleEdit={titleEditPath === activeNotePath}
            onNotePathChange={(path) => {
              setBackStack((stack) => stack.map((entry) => (
                entry.path === activeNotePath ? { ...entry, path } : entry
              )));
              setForwardStack((stack) => stack.map((entry) => (
                entry.path === activeNotePath ? { ...entry, path } : entry
              )));
              setActiveNotePath(path);
              setOpenNoteHistory((history) => {
                const next = [path, ...history.filter((entry) => entry !== activeNotePath && entry !== path)]
                  .slice(0, MAX_OPEN_NOTE_HISTORY);
                localStorage.setItem(OPEN_NOTE_HISTORY_STORAGE_KEY, JSON.stringify(next));
                return next;
              });
              updateActiveTabPath(path);
              setTitleEditPath(undefined);
            }}
            onOpenNote={openNote}
          /> : activeTab?.path ? <FilePreview path={activeNotePath} /> : <div className="empty-tab" role="status">
            <div>
              <p>左のファイル一覧からノートを選択してください</p>
              <button type="button" className="empty-tab-create" onClick={() => { void createNewFile(); }} disabled={creatingNewFile}>
                {creatingNewFile ? '作成中…' : '新規ファイルを作成'}
              </button>
              {newFileError && <p className="empty-tab-error" role="alert">{newFileError}</p>}
            </div>
          </div>}
        </div>
        <footer className="statusbar">
          <div><ModeBadge /><span className="position">{position}</span></div>
          <div className="status-message">{announcement}</div>
          <div className="pending-keys">{pending || '—'}</div>
        </footer>
      </main>

      <div className="sr-only" aria-live="polite">{announcement}</div>
      {searchOpen && <VaultSearchModal onClose={() => setSearchOpen(false)} onOpenNote={openNote} recentPaths={recentNotePaths} />}
      {headingSearchOpen && <HeadingSymbolModal onClose={() => setHeadingSearchOpen(false)} />}
      {keyboardHelpOpen && <KeyboardHelpModal onClose={() => setKeyboardHelpOpen(false)} />}
    </div>
  );
}

export default App;
