import { create } from 'zustand';
import {
  applyCursorCommand,
  createInitialSession,
  type CursorCommand,
  type CursorSession,
  type LogicalCursor,
  type NavigableNode,
  type TableStructureOperation,
  type VimEditAction,
} from '../core/cursor';
import { fixtureDocument, fixtureNavigableNodes } from '../core/document';
import {
  emptyKeymapState,
  resolveKey,
  type KeymapState,
} from '../core/keymap';

type EditableValues = Record<string, string>;

type PendingTableCommand = {
  id: number;
  operation: TableStructureOperation;
  blockId: string;
  row: number;
  column: number;
};

type TableCommandTarget =
  | { kind: 'block' }
  | { kind: 'cell'; row: number; column: number };

let tableCommandSequence = 0;
let documentCommandSequence = 0;
let noteOpenSequence = 0;
let documentSearchSequence = 0;

export type VimRegister = { text: string; linewise: boolean };

export type PendingDocumentEdit = {
  id: number;
  action: VimEditAction;
  cursor: CursorSession['cursor'];
  selection?: CursorSession['selection'];
  text?: string;
};

type PendingCursorRestore = {
  lineNumber: number;
  mode: 'normal' | 'insert';
  characterOffset?: number;
};

type BoundaryInsert = {
  blockId: string;
  sourceOffset: number;
};

type PendingNoteOpen = { id: number; path: string };
type PendingLinkOpen = { id: number; kind: 'external' | 'media'; path: string; notePath: string };
type PendingDocumentSearch = { id: number; action: 'open' | 'next' | 'previous' };

type CursorStore = CursorSession & {
  navigableNodes: NavigableNode[];
  keymapState: KeymapState;
  taskChecked: Record<string, boolean>;
  editableValues: EditableValues;
  announcement: string;
  pendingTableCommand?: PendingTableCommand;
  pendingDocumentEdit?: PendingDocumentEdit;
  register?: VimRegister;
  pendingCursorRestore?: PendingCursorRestore;
  boundaryInsert?: BoundaryInsert;
  pendingNoteOpen?: PendingNoteOpen;
  pendingLinkOpen?: PendingLinkOpen;
  pendingDocumentSearch?: PendingDocumentSearch;
  runCommand: (command: CursorCommand) => void;
  handleKey: (key: string) => boolean;
  selectBlock: (blockId: string, characterOffset?: number) => void;
  moveCursorWithinBlock: (blockId: string, characterOffset: number) => boolean;
  selectTableCell: (blockId: string, row: number, column: number) => void;
  setTableDimensions: (blockId: string, dimensions?: { rows: number; columns: number }, cellLinks?: Record<string, string>) => void;
  setTableCellLinks: (blockId: string, cellLinks?: Record<string, string>) => void;
  clearPendingNoteOpen: (id: number) => void;
  clearPendingLinkOpen: (id: number) => void;
  requestDocumentSearch: (action: PendingDocumentSearch['action']) => void;
  completeDocumentSearch: (id: number) => void;
  restoreCursor: (cursor: LogicalCursor) => void;
  openNote: (path: string) => void;
  exitInsertAt: (blockId: string, characterOffset?: number) => void;
  moveInsertToAdjacentBlock: (
    direction: 'previous' | 'next',
    preferredColumn: number,
  ) => boolean;
  continueInsertAtLine: (
    lineNumber: number,
    placement: 'beforeCursor' | 'blockStart' | 'blockEnd',
    characterOffset?: number,
    sourceOffset?: number,
  ) => boolean;
  requestTableStructure: (operation: TableStructureOperation) => void;
  requestDocumentEdit: (action: VimEditAction, text?: string) => void;
  completeDocumentEdit: (
    requestId: number,
    result?: {
      register?: VimRegister;
      restore?: PendingCursorRestore;
      announcement?: string;
    },
  ) => void;
  prepareCursorRestore: (
    restore?: { lineNumber: number; mode: 'normal' | 'insert'; characterOffset?: number },
  ) => void;
  completeTableStructure: (
    requestId: number,
    target?: TableCommandTarget,
  ) => void;
  updateEditableValue: (key: string, value: string) => void;
  setDocument: (notePath: string, nodes: NavigableNode[]) => void;
  reset: () => void;
};

const initialSession = createInitialSession(fixtureNavigableNodes);

function initialTaskState() {
  return Object.fromEntries(
    fixtureDocument
      .filter((node) => node.kind === 'task')
      .map((node) => [node.id, node.checked]),
  );
}

function editableKey(session: CursorSession) {
  const target = session.cursor.target;
  return target.kind === 'tableCell'
    ? `${target.blockId}:${target.row}:${target.column}`
    : target.blockId;
}

function announcementFor(session: CursorSession, nodes: NavigableNode[]) {
  const target = session.cursor.target;
  if (target.kind === 'tableCell') {
    return target.row === -2
      ? `表、ヘッダ、${target.column + 1}列`
      : target.row === -1
        ? `表、配置指定、${target.column + 1}列`
      : `表、${target.row + 1}行、${target.column + 1}列`;
  }
  const node = nodes.find((candidate) => candidate.id === target.blockId);
  return node
    ? `${node.kind}を選択${node.cursorLength !== undefined ? `、${(session.cursor.characterOffset ?? 0) + 1}文字目` : ''}`
    : '';
}

export const useCursorStore = create<CursorStore>((set, get) => ({
  ...initialSession,
  navigableNodes: fixtureNavigableNodes,
  keymapState: emptyKeymapState,
  taskChecked: initialTaskState(),
  editableValues: {},
  announcement: announcementFor(initialSession, fixtureNavigableNodes),
  pendingTableCommand: undefined,
  pendingDocumentEdit: undefined,
  pendingCursorRestore: undefined,
  boundaryInsert: undefined,
  pendingNoteOpen: undefined,
  pendingLinkOpen: undefined,
  pendingDocumentSearch: undefined,

  runCommand: (command) => {
    const current = get();
    if (command.type === 'edit') {
      current.requestDocumentEdit(command.action, command.text);
      return;
    }
    if (command.type === 'toggleTask') {
      const node = current.navigableNodes.find(
        (candidate) => candidate.id === current.cursor.target.blockId,
      );
      if (node?.kind === 'task') {
        const checked = !current.taskChecked[node.id];
        set({
          taskChecked: { ...current.taskChecked, [node.id]: checked },
          announcement: checked ? 'タスクを完了にしました' : 'タスクを未完了にしました',
        });
      }
      return;
    }

    const currentNode = current.cursor.target.kind === 'block'
      ? current.navigableNodes.find((candidate) => candidate.id === current.cursor.target.blockId)
      : undefined;
    const cursorOffset = current.cursor.characterOffset ?? 0;
    const inlineLink = command.type === 'activate'
      ? currentNode?.linkTargets?.find((link) => cursorOffset >= link.start && cursorOffset < link.end)
      : undefined;
    const linkTarget = inlineLink?.path ?? (command.type === 'activate' ? currentNode?.linkTarget : undefined);
    const next = linkTarget ? current : applyCursorCommand(current, command, current.navigableNodes);
    const tableCellLink = command.type === 'activate' && current.cursor.target.kind === 'tableCell'
      ? current.navigableNodes.find((node) => node.id === current.cursor.target.blockId)
        ?.tableCellLinks?.[`${current.cursor.target.row}:${current.cursor.target.column}`]
      : undefined;
    const announcement =
      linkTarget
        ? 'リンクを開きます'
        : announcementFor(next, current.navigableNodes);
    set({
      ...next,
      boundaryInsert: next.mode === 'insert' && current.mode === 'insert'
        ? current.boundaryInsert
        : undefined,
      announcement,
      pendingNoteOpen: (linkTarget ?? tableCellLink)
        && (!inlineLink || inlineLink.kind === 'note')
        ? { id: ++noteOpenSequence, path: linkTarget ?? tableCellLink! }
        : current.pendingNoteOpen,
      pendingLinkOpen: inlineLink && inlineLink.kind !== 'note'
        ? {
          id: ++noteOpenSequence,
          kind: inlineLink.kind,
          path: inlineLink.path,
          notePath: current.cursor.notePath,
        }
        : current.pendingLinkOpen,
    });
  },

  handleKey: (key) => {
    const current = get();
    const selectedNode = current.navigableNodes.find(
      (node) => node.id === current.cursor.target.blockId,
    );

    if (current.mode === 'normal' && selectedNode) {
      if (key === 'e' && ['table', 'frontmatter', 'dataview', 'dataviewjs', 'code', 'image'].includes(selectedNode.kind)) {
        current.runCommand({ type: 'editSource' });
        return true;
      }
      // Table-like rendered blocks have an explicit source-edit command now.
      // Keep i/a for image links, where cursor-relative source insertion is
      // still useful, but do not let it accidentally edit a whole table.
      // Once Enter has selected a table cell, i/a are handled below as column
      // insertion commands instead.
      if (
        current.cursor.target.kind === 'block' &&
        (key === 'i' || key === 'a') &&
        ['table', 'frontmatter', 'dataview', 'dataviewjs'].includes(selectedNode.kind)
      ) {
        set({
          keymapState: emptyKeymapState,
          announcement: 'Enterでセル選択、eでMarkdownソースを編集',
        });
        return true;
      }
    }

    if (current.mode === 'normal' && current.cursor.target.kind === 'tableCell') {
      if (current.keymapState.pendingKey === 'd') {
        if (key === 'd' || key === 'c') {
          current.requestTableStructure(key === 'd' ? 'deleteRow' : 'deleteColumn');
          return true;
        }
        set({ keymapState: emptyKeymapState });
        return true;
      }
      if (key === 'd') {
        set({
          keymapState: { countBuffer: '', pendingKey: 'd' },
          announcement: 'd: dで行削除、cで列削除',
        });
        return true;
      }
      const operation = {
        i: 'insertColumnBefore',
        a: 'insertColumnAfter',
        I: 'insertColumnBefore',
        A: 'insertColumnAfter',
        O: 'insertRowAbove',
        o: 'insertRowBelow',
      }[key] as TableStructureOperation | undefined;
      if (operation) {
        current.requestTableStructure(operation);
        return true;
      }
    }
    const result = resolveKey(key, current.mode, current.keymapState);
    set({ keymapState: result.nextState });
    if (result.command) current.runCommand(result.command);
    return result.handled;
  },

  selectBlock: (blockId, requestedOffset) => {
    const current = get();
    const node = current.navigableNodes.find((candidate) => candidate.id === blockId);
    if (!node) return;
    const characterOffset = node.cursorLength === undefined
      ? undefined
      : Math.min(
        Math.max(requestedOffset ?? 0, 0),
        Math.max(node.cursorLength - 1, 0),
      );
    const cursor = {
      notePath: current.cursor.notePath,
      target: { kind: 'block' as const, blockId },
      characterOffset,
      preferredColumn: characterOffset,
    };
    const next = { ...current, mode: 'normal' as const, cursor };
    set({
      mode: 'normal',
      cursor,
      selection: undefined,
      expandedBlockId: undefined,
      insertPlacement: undefined,
      boundaryInsert: undefined,
      keymapState: emptyKeymapState,
      announcement: announcementFor(next, current.navigableNodes),
    });
  },

  moveCursorWithinBlock: (blockId, requestedOffset) => {
    const current = get();
    if (current.mode !== 'normal' || current.cursor.target.kind !== 'block') return false;
    const node = current.navigableNodes.find((candidate) => candidate.id === blockId);
    if (!node || node.cursorLength === undefined) return false;
    const characterOffset = Math.min(
      Math.max(requestedOffset, 0),
      Math.max(node.cursorLength - 1, 0),
    );
    const cursor = {
      ...current.cursor,
      characterOffset,
      preferredColumn: characterOffset,
    };
    set({
      cursor,
      keymapState: emptyKeymapState,
      announcement: announcementFor({ ...current, cursor }, current.navigableNodes),
    });
    return true;
  },

  selectTableCell: (blockId, requestedRow, requestedColumn) => {
    const current = get();
    const node = current.navigableNodes.find((candidate) => candidate.id === blockId);
    const dimensions = node?.tableDimensions;
    if (!dimensions || dimensions.columns < 1) return;
    const minimumRow = node?.tableHeader ? -2 : 0;
    const row = Math.min(Math.max(requestedRow, minimumRow), dimensions.rows - 1);
    const column = Math.min(Math.max(requestedColumn, 0), dimensions.columns - 1);
    const cursor = {
      notePath: current.cursor.notePath,
      target: { kind: 'tableCell' as const, blockId, row, column },
      preferredColumn: column,
    };
    const next = { ...current, mode: 'normal' as const, cursor };
    set({
      mode: 'normal',
      cursor,
      selection: undefined,
      expandedBlockId: undefined,
      insertPlacement: undefined,
      boundaryInsert: undefined,
      keymapState: emptyKeymapState,
      announcement: announcementFor(next, current.navigableNodes),
    });
  },

  setTableDimensions: (blockId, dimensions, cellLinks) => {
    const current = get();
    set({
      navigableNodes: current.navigableNodes.map((node) => node.id === blockId
        ? {
          ...node,
          tableDimensions: dimensions,
          tableHeader: dimensions ? true : undefined,
          cellEditable: dimensions ? false : undefined,
          tableCellLinks: cellLinks,
        }
        : node),
    });
  },

  setTableCellLinks: (blockId, cellLinks) => {
    const current = get();
    set({
      navigableNodes: current.navigableNodes.map((node) => node.id === blockId
        ? { ...node, tableCellLinks: cellLinks }
        : node),
    });
  },

  clearPendingNoteOpen: (id) => {
    if (get().pendingNoteOpen?.id === id) set({ pendingNoteOpen: undefined });
  },

  clearPendingLinkOpen: (id) => {
    if (get().pendingLinkOpen?.id === id) set({ pendingLinkOpen: undefined });
  },

  requestDocumentSearch: (action) => {
    if (get().mode !== 'normal') return;
    set({ pendingDocumentSearch: { id: ++documentSearchSequence, action } });
  },

  completeDocumentSearch: (id) => {
    if (get().pendingDocumentSearch?.id === id) {
      set({ pendingDocumentSearch: undefined });
    }
  },

  restoreCursor: (savedCursor) => {
    const current = get();
    const node = current.navigableNodes.find((candidate) => candidate.id === savedCursor.target.blockId);
    if (!node) return;
    const characterOffset = node.cursorLength === undefined
      ? undefined
      : Math.min(
        Math.max(savedCursor.characterOffset ?? 0, 0),
        Math.max(node.cursorLength - 1, 0),
      );
    const target = savedCursor.target.kind === 'tableCell' && node.tableDimensions
      ? {
        kind: 'tableCell' as const,
        blockId: node.id,
        row: Math.min(
          Math.max(savedCursor.target.row, node.tableHeader ? -2 : 0),
          node.tableDimensions.rows - 1,
        ),
        column: Math.min(
          Math.max(savedCursor.target.column, 0),
          node.tableDimensions.columns - 1,
        ),
      }
      : { kind: 'block' as const, blockId: node.id };
    const cursor = {
      notePath: current.cursor.notePath,
      target,
      characterOffset: target.kind === 'block' ? characterOffset : undefined,
      preferredColumn: target.kind === 'block' ? characterOffset : target.column,
    };
    const next = { ...current, mode: 'normal' as const, cursor };
    set({
      mode: 'normal',
      cursor,
      selection: undefined,
      expandedBlockId: undefined,
      insertPlacement: undefined,
      boundaryInsert: undefined,
      keymapState: emptyKeymapState,
      announcement: announcementFor(next, current.navigableNodes),
    });
  },

  openNote: (path) => {
    set({
      pendingNoteOpen: { id: ++noteOpenSequence, path },
      announcement: 'リンクを開きます',
    });
  },

  exitInsertAt: (blockId, requestedOffset) => {
    const current = get();
    const node = current.navigableNodes.find((candidate) => candidate.id === blockId);
    if (!node) return;
    const characterOffset = node.cursorLength === undefined
      ? undefined
      : Math.max(requestedOffset ?? 0, 0);
    const cursor = {
      notePath: current.cursor.notePath,
      target: { kind: 'block' as const, blockId },
      characterOffset,
      preferredColumn: characterOffset,
    };
    const next = { ...current, mode: 'normal' as const, cursor };
    set({
      mode: 'normal',
      cursor,
      selection: undefined,
      insertPlacement: undefined,
      boundaryInsert: undefined,
      keymapState: emptyKeymapState,
      announcement: announcementFor(next, current.navigableNodes),
    });
  },

  moveInsertToAdjacentBlock: (direction, requestedColumn) => {
    const current = get();
    const currentIndex = current.navigableNodes.findIndex(
      (candidate) => candidate.id === current.cursor.target.blockId,
    );
    const node = current.navigableNodes[
      currentIndex + (direction === 'next' ? 1 : -1)
    ];
    if (!node) return false;
    const preferredColumn = Math.max(requestedColumn, 0);
    const characterOffset = node.cursorLength === undefined
      ? undefined
      : Math.min(preferredColumn, Math.max(node.cursorLength - 1, 0));
    const cursor = {
      notePath: current.cursor.notePath,
      target: { kind: 'block' as const, blockId: node.id },
      characterOffset,
      preferredColumn,
    };
    const next = { ...current, mode: 'insert' as const, cursor };
    set({
      mode: 'insert',
      cursor,
      selection: undefined,
      insertPlacement: preferredColumn >= (node.cursorLength ?? Number.POSITIVE_INFINITY)
        ? 'blockEnd'
        : 'beforeCursor',
      boundaryInsert: undefined,
      keymapState: emptyKeymapState,
      announcement: announcementFor(next, current.navigableNodes),
    });
    return true;
  },

  continueInsertAtLine: (
    lineNumber,
    placement,
    requestedCharacterOffset,
    sourceOffset,
  ) => {
    const current = get();
    const node = current.navigableNodes.find((candidate) =>
      candidate.startLine !== undefined &&
      candidate.endLine !== undefined &&
      candidate.startLine <= lineNumber &&
      candidate.endLine >= lineNumber,
    );
    if (!node?.editable) return false;
    const characterOffset = node.cursorLength === undefined
      ? undefined
      : sourceOffset !== undefined && requestedCharacterOffset !== undefined
        ? Math.max(requestedCharacterOffset, 0)
      : placement === 'blockEnd'
        ? Math.max(node.cursorLength - 1, 0)
        : Math.min(
          Math.max(requestedCharacterOffset ?? 0, 0),
          Math.max(node.cursorLength - 1, 0),
        );
    const cursor = {
      notePath: current.cursor.notePath,
      target: { kind: 'block' as const, blockId: node.id },
      characterOffset,
      preferredColumn: characterOffset,
    };
    const next = { ...current, mode: 'insert' as const, cursor };
    set({
      mode: 'insert',
      cursor,
      selection: undefined,
      insertPlacement: placement,
      boundaryInsert: sourceOffset === undefined
        ? undefined
        : { blockId: node.id, sourceOffset },
      keymapState: emptyKeymapState,
      announcement: announcementFor(next, current.navigableNodes),
    });
    return true;
  },

  requestTableStructure: (operation) => {
    const current = get();
    const target = current.cursor.target;
    if (current.mode !== 'normal' || target.kind !== 'tableCell') return;
    tableCommandSequence += 1;
    set({
      pendingTableCommand: {
        id: tableCommandSequence,
        operation,
        blockId: target.blockId,
        row: target.row,
        column: target.column,
      },
      keymapState: emptyKeymapState,
      announcement: '表を更新しています…',
    });
  },

  requestDocumentEdit: (action, text) => {
    const current = get();
    documentCommandSequence += 1;
    set({
      pendingDocumentEdit: {
        id: documentCommandSequence,
        action,
        cursor: current.cursor,
        selection: current.selection,
        text,
      },
      keymapState: emptyKeymapState,
      announcement: '編集しています…',
    });
  },

  completeDocumentEdit: (requestId, result) => {
    const current = get();
    if (!current.pendingDocumentEdit || current.pendingDocumentEdit.id !== requestId) return;
    const restoreNode = result?.restore
      ? current.navigableNodes.find((candidate) =>
        candidate.startLine !== undefined &&
        candidate.endLine !== undefined &&
        candidate.startLine <= result.restore!.lineNumber &&
        candidate.endLine >= result.restore!.lineNumber,
      )
      : undefined;
    const restoredCharacterOffset = restoreNode?.cursorLength === undefined
      ? undefined
      : Math.min(
        Math.max(result?.restore?.characterOffset ?? 0, 0),
        Math.max(restoreNode.cursorLength - 1, 0),
      );
    const restoredCursor = restoreNode
      ? {
        notePath: current.cursor.notePath,
        target: { kind: 'block' as const, blockId: restoreNode.id },
        characterOffset: restoredCharacterOffset,
        preferredColumn: restoredCharacterOffset,
      }
      : current.cursor;
    const restoredMode = restoreNode && result?.restore
      ? result.restore.mode
      : 'normal';
    set({
      pendingDocumentEdit: undefined,
      pendingCursorRestore: restoreNode ? undefined : result?.restore,
      register: result?.register ?? current.register,
      cursor: restoredCursor,
      mode: restoredMode,
      selection: undefined,
      insertPlacement: restoredMode === 'insert' ? 'beforeCursor' : undefined,
      keymapState: emptyKeymapState,
      announcement: result?.announcement ?? (result ? '編集しました' : '編集できませんでした'),
    });
  },

  prepareCursorRestore: (restore) => {
    set({ pendingCursorRestore: restore });
  },

  completeTableStructure: (requestId, target) => {
    const current = get();
    const request = current.pendingTableCommand;
    if (!request || request.id !== requestId) return;
    if (!target) {
      set({ pendingTableCommand: undefined, announcement: '表を更新できませんでした' });
      return;
    }
    const cursorTarget = target.kind === 'cell'
      ? {
        kind: 'tableCell' as const,
        blockId: request.blockId,
        row: target.row,
        column: target.column,
      }
      : { kind: 'block' as const, blockId: request.blockId };
    const cursor = {
      notePath: current.cursor.notePath,
      target: cursorTarget,
      preferredColumn: target.kind === 'cell' ? target.column : undefined,
    };
    const next = { ...current, mode: 'normal' as const, cursor };
    set({
      mode: 'normal',
      cursor,
      pendingTableCommand: undefined,
      selection: undefined,
      insertPlacement: undefined,
      keymapState: emptyKeymapState,
      announcement: announcementFor(next, current.navigableNodes),
    });
  },

  updateEditableValue: (key, value) => {
    set((state) => ({ editableValues: { ...state.editableValues, [key]: value } }));
  },

  setDocument: (notePath, nodes) => {
    if (nodes.length === 0) return;
    const current = get();
    if (current.pendingCursorRestore) {
      const restore = current.pendingCursorRestore;
      const node = nodes.find((candidate) =>
        candidate.startLine !== undefined &&
        candidate.endLine !== undefined &&
        candidate.startLine <= restore.lineNumber &&
        candidate.endLine >= restore.lineNumber,
      ) ?? nodes[0];
      const characterOffset = node.cursorLength === undefined
        ? undefined
        : Math.min(
          Math.max(restore.characterOffset ?? 0, 0),
          Math.max(node.cursorLength - 1, 0),
        );
      const cursor = {
        notePath,
        target: { kind: 'block' as const, blockId: node.id },
        characterOffset,
        preferredColumn: characterOffset,
      };
      set({
        navigableNodes: nodes,
        cursor,
        mode: restore.mode,
        insertPlacement: restore.mode === 'insert' ? 'beforeCursor' : undefined,
        pendingCursorRestore: undefined,
        announcement: announcementFor({ ...current, cursor, mode: restore.mode }, nodes),
      });
      return;
    }
    const targetStillExists = nodes.some(
      (node) => node.id === current.cursor.target.blockId,
    );
    if (current.cursor.notePath === notePath && targetStillExists) {
      const selected = nodes.find((node) => node.id === current.cursor.target.blockId);
      if (current.cursor.target.kind === 'tableCell') {
        const dimensions = selected?.tableDimensions;
        const minimumRow = selected?.tableHeader ? -2 : 0;
        const target = dimensions && dimensions.columns > 0
          ? {
            ...current.cursor.target,
            row: Math.min(
              Math.max(current.cursor.target.row, minimumRow),
              dimensions.rows - 1,
            ),
            column: Math.min(current.cursor.target.column, dimensions.columns - 1),
          }
          : { kind: 'block' as const, blockId: current.cursor.target.blockId };
        const cursor = {
          ...current.cursor,
          target,
          preferredColumn: target.kind === 'tableCell' ? target.column : undefined,
        };
        set({
          navigableNodes: nodes,
          cursor,
          announcement: announcementFor({ ...current, cursor }, nodes),
        });
        return;
      }
      const characterOffset = selected?.cursorLength === undefined
        ? undefined
        : Math.min(
          current.cursor.characterOffset ?? 0,
          Math.max(selected.cursorLength - 1, 0),
        );
      const cursor = { ...current.cursor, characterOffset };
      set({
        navigableNodes: nodes,
        cursor,
        announcement: announcementFor({ ...current, cursor }, nodes),
      });
      return;
    }
    // A Draft source row can become a structured block (or the reverse) when
    // a closing fence or table delimiter is added or removed. Its block ID is
    // intentionally different after that transition, but its source line is
    // still the same location. Restore by that location instead of treating
    // the vanished ID as a reason to reset to the title at the top.
    const previousNode = current.navigableNodes.find(
      (node) => node.id === current.cursor.target.blockId,
    );
    const replacementNode = previousNode?.startLine === undefined
      ? undefined
      : nodes.find((node) =>
        node.startLine !== undefined &&
        node.endLine !== undefined &&
        node.startLine <= previousNode.startLine! &&
        node.endLine >= previousNode.startLine!,
      );
    if (current.cursor.notePath === notePath && replacementNode) {
      const characterOffset = replacementNode.cursorLength === undefined
        ? undefined
        : Math.min(
          current.cursor.characterOffset ?? 0,
          Math.max(replacementNode.cursorLength - 1, 0),
        );
      const cursor = {
        notePath,
        target: { kind: 'block' as const, blockId: replacementNode.id },
        characterOffset,
        preferredColumn: characterOffset,
      };
      set({
        navigableNodes: nodes,
        cursor,
        selection: undefined,
        announcement: announcementFor({ ...current, cursor }, nodes),
      });
      return;
    }
    const session = createInitialSession(nodes, notePath);
    set({
      ...session,
      navigableNodes: nodes,
      keymapState: emptyKeymapState,
      announcement: announcementFor(session, nodes),
    });
  },

  reset: () => {
    const session = createInitialSession(fixtureNavigableNodes);
    set({
      ...session,
      navigableNodes: fixtureNavigableNodes,
      keymapState: emptyKeymapState,
      taskChecked: initialTaskState(),
      editableValues: {},
      pendingTableCommand: undefined,
      pendingDocumentEdit: undefined,
      pendingCursorRestore: undefined,
      boundaryInsert: undefined,
      pendingDocumentSearch: undefined,
      register: undefined,
      announcement: announcementFor(session, fixtureNavigableNodes),
    });
  },
}));

export function getEditableKey(session: CursorSession) {
  return editableKey(session);
}
