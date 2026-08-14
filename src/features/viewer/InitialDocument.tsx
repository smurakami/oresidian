import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { LogicalCursor } from '../../core/cursor';
import { parseMarkdown } from '../../core/markdown';
import { PAGE_TITLE_BLOCK_ID } from '../../core/markdown';
import {
  createDraftDocument,
  deleteDraftLines,
  draftMarkdown,
  markDraftSaved,
  parseDraftDocument,
  replaceDraftContent,
  replaceDraftLines,
  type DraftDocument,
} from '../../core/draftDocument';
import {
  canUseVaultIpc,
  errorMessage,
  INITIAL_NOTE_PATH,
  readNote,
  renameNote,
  writeNote,
  type NoteDto,
} from '../../ipc/vault';
import { useCursorStore } from '../../stores/cursorStore';
import { DocumentView } from './DocumentView';
import { LineSourceDocumentView } from './LineSourceDocumentView';

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; note: NoteDto }
  | { status: 'error'; message: string };

export type SaveState =
  | { status: 'idle' }
  | { status: 'saving' }
  | { status: 'saved' }
  | { status: 'error'; message: string };

type VaultNoteChange = {
  path: string;
  kind: 'changed' | 'removed';
};
type RenameLinkUpdate = { oldPath: string; newPath: string; status: 'completed' | 'rolledBack'; message?: string };

function noteTitle(path: string) {
  const name = path.split('/').at(-1) ?? path;
  return name.toLowerCase().endsWith('.md') ? name.slice(0, -3) : name;
}

function isRevisionConflict(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error
    && error.code === 'revision_conflict';
}

export function InitialDocument({
  notePath = INITIAL_NOTE_PATH,
  onNotePathChange,
  onOpenNote,
  startInTitleEdit = false,
  navigationCursor,
}: {
  notePath?: string;
  onNotePathChange?: (path: string) => void;
  onOpenNote?: (path: string) => void;
  startInTitleEdit?: boolean;
  navigationCursor?: { id: number; cursor: LogicalCursor };
}) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [draft, setDraft] = useState<DraftDocument>();
  const [saveState, setSaveState] = useState<SaveState>({ status: 'idle' });
  const [externalChange, setExternalChange] = useState<VaultNoteChange>();
  const undoStackRef = useRef<string[]>([]);
  const redoStackRef = useRef<string[]>([]);
  const draftRef = useRef<DraftDocument | undefined>(undefined);
  const draftSaveTimerRef = useRef<number | undefined>(undefined);
  const draftSavingRef = useRef(false);
  const setDocument = useCursorStore((store) => store.setDocument);
  const selectBlock = useCursorStore((store) => store.selectBlock);
  const prepareCursorRestore = useCursorStore((store) => store.prepareCursorRestore);
  const runCommand = useCursorStore((store) => store.runCommand);
  const startedTitleEditRef = useRef<string | undefined>(undefined);
  const renamedPathRef = useRef<string | undefined>(undefined);
  const resolvedAnchorRef = useRef<string | undefined>(undefined);
  const restoredNavigationRef = useRef<number | undefined>(undefined);
  const restoreCursor = useCursorStore((store) => store.restoreCursor);
  const tauriAvailable = canUseVaultIpc();
  const linkAnchor = notePath.includes('#') ? notePath.slice(notePath.indexOf('#') + 1) : undefined;

  const updateDraft = useCallback((next: DraftDocument) => {
    draftRef.current = next;
    setDraft(next);
  }, []);

  useEffect(() => {
    if (!tauriAvailable) return;
    // A title confirmation has already received the renamed note from IPC.
    // Do not immediately replace its in-memory draft by re-reading the old
    // on-disk body through the path-prop effect; title Enter appends a source
    // row immediately after this rename.
    if (renamedPathRef.current === notePath) {
      renamedPathRef.current = undefined;
      return;
    }
    let cancelled = false;
    setState({ status: 'loading' });
    readNote(notePath)
      .then((note) => {
        if (!cancelled) {
          updateDraft(createDraftDocument(note));
          setState({ status: 'ready', note });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ status: 'error', message: errorMessage(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [notePath, tauriAvailable, updateDraft]);

  useEffect(() => {
    if (!draft || draft.version <= draft.savedVersion || draftSavingRef.current) return undefined;
    draftSaveTimerRef.current = window.setTimeout(() => {
      draftSaveTimerRef.current = undefined;
      const pending = draftRef.current;
      if (!pending || pending.version <= pending.savedVersion || draftSavingRef.current) return;
      draftSavingRef.current = true;
      setSaveState({ status: 'saving' });
      const savedVersion = pending.version;
      void writeNote(pending.notePath, draftMarkdown(pending), pending.baseRevision)
        .then((note) => {
          const current = draftRef.current;
          if (!current || current.notePath !== note.path) return;
          updateDraft(markDraftSaved(current, note.revision, savedVersion));
          setState({ status: 'ready', note });
          setSaveState({ status: 'saved' });
        })
        .catch((error: unknown) => {
          setSaveState({ status: 'error', message: errorMessage(error) });
        })
        .finally(() => {
          draftSavingRef.current = false;
          // An edit may have arrived while this write was in flight. Trigger
          // the effect again so the newest Draft version gets its own write.
          setDraft((current) => current ? { ...current } : current);
        });
    }, 400);
    return () => {
      if (draftSaveTimerRef.current !== undefined) window.clearTimeout(draftSaveTimerRef.current);
    };
  }, [draft, updateDraft]);

  const reloadFromDisk = useCallback(async () => {
    if (state.status !== 'ready') return;
    try {
      const note = await readNote(state.note.path);
      setDocument(note.path, parseMarkdown(note.content, noteTitle(note.path)).navigableNodes);
      updateDraft(createDraftDocument(note));
      setState({ status: 'ready', note });
      setExternalChange(undefined);
      setSaveState({ status: 'saved' });
    } catch (error: unknown) {
      setSaveState({ status: 'error', message: errorMessage(error) });
    }
  }, [setDocument, state, updateDraft]);

  useEffect(() => {
    if (!tauriAvailable || state.status !== 'ready') return;
    let unlisten: (() => void) | undefined;
    void listen<VaultNoteChange>('vault://note-changed', (event) => {
      if (event.payload.path !== state.note.path) return;
      if (event.payload.kind === 'removed') {
        setExternalChange(event.payload);
        return;
      }
      void readNote(state.note.path)
        .then((note) => {
          if (note.revision === state.note.revision) return;
          // Creating a note and our own writes also pass through the vault
          // watcher. They are harmless when the on-disk revision matches the
          // document already shown here; only a genuinely newer file can
          // interrupt an active Insert session.
          if (useCursorStore.getState().mode === 'insert') {
            setExternalChange(event.payload);
            return;
          }
          setDocument(note.path, parseMarkdown(note.content, noteTitle(note.path)).navigableNodes);
          updateDraft(createDraftDocument(note));
          setState({ status: 'ready', note });
          setSaveState({ status: 'saved' });
        })
        .catch((error: unknown) => setSaveState({ status: 'error', message: errorMessage(error) }));
    }).then((cleanup) => { unlisten = cleanup; });
    return () => { unlisten?.(); };
  }, [setDocument, state, tauriAvailable, updateDraft]);

  useEffect(() => {
    if (!tauriAvailable) return;
    let unlisten: (() => void) | undefined;
    void listen<RenameLinkUpdate>('vault://rename-links-finished', (event) => {
      if (event.payload.status !== 'rolledBack' || state.status !== 'ready' || event.payload.newPath !== state.note.path) return;
      void readNote(event.payload.oldPath).then((note) => {
        setDocument(note.path, parseMarkdown(note.content, noteTitle(note.path)).navigableNodes);
        updateDraft(createDraftDocument(note));
        setState({ status: 'ready', note });
        onNotePathChange?.(note.path);
        setSaveState({ status: 'error', message: event.payload.message ?? 'リンク更新に失敗したためリネームを取り消しました。' });
      });
    }).then((cleanup) => { unlisten = cleanup; });
    return () => { unlisten?.(); };
  }, [onNotePathChange, setDocument, state, tauriAvailable, updateDraft]);

  const parsed = useMemo(
    () => state.status === 'ready'
      ? draft
        ? parseDraftDocument(draft, noteTitle(draft.notePath))
        : parseMarkdown(state.note.content, noteTitle(state.note.path))
      : null,
    [draft, state],
  );

  useEffect(() => {
    if (state.status === 'ready' && parsed) {
      setDocument(state.note.path, parsed.navigableNodes);
      if (navigationCursor && restoredNavigationRef.current !== navigationCursor.id) {
        restoredNavigationRef.current = navigationCursor.id;
        restoreCursor(navigationCursor.cursor);
      }
      const anchor = linkAnchor;
      const anchorKey = anchor ? `${state.note.path}#${anchor}` : undefined;
      if (anchorKey && anchor && resolvedAnchorRef.current !== anchorKey && !anchor.startsWith('^')) {
        const heading = parsed.navigableNodes.find(
          (node) => node.kind === 'heading' && node.cursorText === anchor,
        );
        if (heading) {
          resolvedAnchorRef.current = anchorKey;
          selectBlock(heading.id);
        }
      }
      if (startInTitleEdit && startedTitleEditRef.current !== state.note.path) {
        startedTitleEditRef.current = state.note.path;
        selectBlock(PAGE_TITLE_BLOCK_ID);
        runCommand({ type: 'enterInsert', placement: 'blockEnd' });
      }
    }
  }, [linkAnchor, navigationCursor, parsed, restoreCursor, runCommand, selectBlock, setDocument, startInTitleEdit, state]);

  useEffect(() => {
    if (tauriAvailable || !navigationCursor || restoredNavigationRef.current === navigationCursor.id) return;
    restoredNavigationRef.current = navigationCursor.id;
    restoreCursor(navigationCursor.cursor);
  }, [navigationCursor, restoreCursor, tauriAvailable]);

  const saveSourceRange = useCallback(async (
    startLine: number,
    endLine: number,
    replacement: string,
  ) => {
    const currentDraft = draftRef.current;
    if (!currentDraft || state.status !== 'ready') return false;
    const nextDraft = replaceDraftLines(currentDraft, startLine, endLine, replacement);
    if (nextDraft === currentDraft) {
      setSaveState({ status: 'saved' });
      return true;
    }
    undoStackRef.current.push(draftMarkdown(currentDraft));
    redoStackRef.current = [];
    // Cursor continuation after Enter/Backspace needs the new source line
    // synchronously. This is an in-memory parse only; disk I/O remains
    // outside the input path.
    setDocument(
      currentDraft.notePath,
      parseDraftDocument(nextDraft, noteTitle(currentDraft.notePath)).navigableNodes,
    );
    updateDraft(nextDraft);
    return true;
  }, [setDocument, updateDraft, state]);

  const renameTitle = useCallback(async (requestedTitle: string) => {
    if (state.status !== 'ready') return false;
    setSaveState({ status: 'saving' });
    try {
      const note = await renameNote(state.note.path, requestedTitle, state.note.revision);
      setDocument(note.path, parseMarkdown(note.content, noteTitle(note.path)).navigableNodes);
      updateDraft(createDraftDocument(note));
      setState({ status: 'ready', note });
      renamedPathRef.current = note.path;
      onNotePathChange?.(note.path);
      setSaveState({ status: 'saved' });
      return true;
    } catch (error: unknown) {
      if (isRevisionConflict(error)) setExternalChange({ path: state.note.path, kind: 'changed' });
      setSaveState({ status: 'error', message: errorMessage(error) });
      return false;
    }
  }, [onNotePathChange, setDocument, state, updateDraft]);

  const deleteSourceRange = useCallback(async (startLine: number, endLine: number) => {
    const currentDraft = draftRef.current;
    if (!currentDraft || state.status !== 'ready') return false;
    const nextDraft = deleteDraftLines(currentDraft, startLine, endLine);
    undoStackRef.current.push(draftMarkdown(currentDraft));
    redoStackRef.current = [];
    const nodes = parseDraftDocument(nextDraft, noteTitle(currentDraft.notePath)).navigableNodes;
    // Resolve the replacement against the next document, before it is
    // published. This also covers a newly-created blank row, whose ID cannot
    // exist in the old document and would otherwise briefly fall back to the
    // page title.
    const documentNodes = nodes.filter((node) => (
      node.startLine !== undefined && node.endLine !== undefined
    ));
    // A deleted final range has no node beginning at its former source line.
    // Restore to the nearest surviving document node instead of falling
    // through `setDocument`'s title-node fallback. This also handles ranges
    // ending inside a multi-line structured block.
    const replacement = documentNodes.find((node) => (
      node.startLine! <= startLine && node.endLine! >= startLine
    )) ?? documentNodes.filter((node) => node.endLine! < startLine).at(-1)
      ?? documentNodes[0];
    const replacementLine = replacement?.startLine ?? 1;
    prepareCursorRestore({ lineNumber: replacementLine, mode: 'normal' });
    setDocument(
      currentDraft.notePath,
      nodes,
    );
    updateDraft(nextDraft);
    return true;
  }, [prepareCursorRestore, setDocument, updateDraft, state]);

  const undo = useCallback(async () => {
    const currentDraft = draftRef.current;
    if (!currentDraft || state.status !== 'ready') return false;
    const previous = undoStackRef.current.pop();
    if (previous === undefined) return false;
    redoStackRef.current.push(draftMarkdown(currentDraft));
    const nextDraft = replaceDraftContent(currentDraft, previous);
    setDocument(currentDraft.notePath, parseDraftDocument(nextDraft, noteTitle(currentDraft.notePath)).navigableNodes);
    updateDraft(nextDraft);
    return true;
  }, [setDocument, updateDraft, state]);

  const redo = useCallback(async () => {
    const currentDraft = draftRef.current;
    if (!currentDraft || state.status !== 'ready') return false;
    const next = redoStackRef.current.pop();
    if (next === undefined) return false;
    undoStackRef.current.push(draftMarkdown(currentDraft));
    const nextDraft = replaceDraftContent(currentDraft, next);
    setDocument(currentDraft.notePath, parseDraftDocument(nextDraft, noteTitle(currentDraft.notePath)).navigableNodes);
    updateDraft(nextDraft);
    return true;
  }, [setDocument, updateDraft, state]);

  if (!tauriAvailable) {
    return <DocumentView />;
  }
  if (state.status === 'loading') {
    return (
      <div className="vault-loading" role="status">
        <span className="sync-dot" />
        <strong>{notePath.split('/').at(-1)}</strong>
        <small>Vaultから読み込んでいます…</small>
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="vault-error" role="alert">
        <strong>ノートを読み込めませんでした</strong>
        <p>{state.message}</p>
        <code>{notePath}</code>
      </div>
    );
  }
  if (!parsed) return null;
  return (
    <>
      {externalChange && <aside className="external-change-notice" role="alert">
        <span>{externalChange.kind === 'removed' ? 'ファイルが外部で削除されました。' : 'ファイルが外部または別ウインドウで更新されました。'}</span>
        {externalChange.kind === 'changed' && <button type="button" onClick={() => void reloadFromDisk()}>再読み込み</button>}
      </aside>}
      <LineSourceDocumentView
      document={parsed}
      notePath={state.note.path}
      revision={state.note.revision}
      saveState={saveState}
      onSaveSourceRange={saveSourceRange}
      onRenameTitle={renameTitle}
      selectTitleOnEnter={startInTitleEdit}
      onDeleteSourceRange={deleteSourceRange}
      onUndo={undo}
      onRedo={redo}
      onOpenNote={onOpenNote}
      />
    </>
  );
}
