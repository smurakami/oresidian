export type VimMode = 'normal' | 'insert' | 'visual';

export type NavigableNode = {
  id: string;
  kind: string;
  editable?: boolean;
  cursorLength?: number;
  cursorText?: string;
  wordStarts?: number[];
  wordEnds?: number[];
  bigWordStarts?: number[];
  bigWordEnds?: number[];
  tableDimensions?: { rows: number; columns: number };
  tableHeader?: boolean;
  cellEditable?: boolean;
  tableCellLinks?: Record<string, string>;
  /** Wiki-link ranges in the text represented by the logical cursor. */
  linkTargets?: Array<{
    start: number;
    end: number;
    path: string;
    kind: 'note' | 'external' | 'media';
  }>;
  /** Destination for a standalone link block. */
  linkTarget?: string;
  startLine?: number;
  endLine?: number;
};

export type CursorTarget =
  | { kind: 'block'; blockId: string }
  | { kind: 'tableCell'; blockId: string; row: number; column: number };

export type LogicalCursor = {
  notePath: string;
  target: CursorTarget;
  characterOffset?: number;
  preferredColumn?: number;
};

export type Selection = {
  anchor: LogicalCursor;
  head: LogicalCursor;
  shape: 'character' | 'line' | 'block' | 'cellRange';
};

export type TableStructureOperation =
  | 'insertColumnBefore'
  | 'insertColumnAfter'
  | 'insertColumnStart'
  | 'insertColumnEnd'
  | 'insertRowAbove'
  | 'insertRowBelow'
  | 'deleteRow'
  | 'deleteColumn';

export type VimEditAction =
  | 'openBelow'
  | 'openAbove'
  | 'indentLine'
  | 'outdentLine'
  | 'yankLine'
  | 'yankSelection'
  | 'deleteLine'
  | 'deleteSelection'
  | 'changeSelection'
  | 'deleteCharacter'
  | 'deleteCharacterBefore'
  | 'substituteCharacter'
  | 'deleteToEnd'
  | 'changeToEnd'
  | 'deleteWord'
  | 'changeWord'
  | 'changeLine'
  | 'yankWord'
  | 'yankToEnd'
  | 'replaceCharacter'
  | 'toggleCase'
  | 'joinNextLine'
  | 'pasteAfter'
  | 'pasteBefore'
  | 'undo'
  | 'redo';

export type CursorCommand =
  | { type: 'move'; direction: 'left' | 'down' | 'up' | 'right'; count: number }
  | {
    type: 'moveWord';
    direction: 'nextStart' | 'previousStart' | 'nextEnd' | 'previousEnd';
    style: 'word' | 'WORD';
    count: number;
  }
  | {
    type: 'moveLineEdge';
    edge: 'start' | 'firstNonBlank' | 'end' | 'column' | 'nextFirstNonBlank' | 'previousFirstNonBlank';
    count: number;
  }
  | { type: 'moveParagraph'; direction: 'next' | 'previous'; count: number }
  | {
    type: 'findCharacter';
    character: string;
    direction: 'forward' | 'backward';
    till: boolean;
    count: number;
  }
  | { type: 'matchBracket' }
  /** Edit the original Markdown source of a non-textual/structured block. */
  | { type: 'editSource' }
  | { type: 'edit'; action: VimEditAction; text?: string }
  | { type: 'moveDocument'; edge: 'start' | 'end' }
  | { type: 'activate' }
  | {
    type: 'enterInsert';
    placement: 'beforeCursor' | 'afterCursor' | 'blockStart' | 'blockEnd';
  }
  | { type: 'enterVisual'; shape: Selection['shape'] }
  | { type: 'escape' }
  | { type: 'toggleTask' };

export type CursorSession = {
  mode: VimMode;
  cursor: LogicalCursor;
  selection?: Selection;
  expandedBlockId?: string;
  insertPlacement?: 'beforeCursor' | 'afterCursor' | 'blockStart' | 'blockEnd';
};

export const fixtureNotePath = 'Phase 0/Logical Cursor Spike.md';

function simpleWordClass(character: string) {
  if (/\p{Script=Han}/u.test(character)) return 'han';
  if (/\p{Script=Hiragana}/u.test(character)) return 'hiragana';
  if (/\p{Script=Katakana}/u.test(character) || character === 'ー') return 'katakana';
  if (/[A-Za-z0-9_\u00c0-\u024f]/u.test(character)) return 'latin';
  if (/\p{L}|\p{N}/u.test(character)) return 'letter';
  // Vim's `w` treats punctuation as word boundaries. Model every symbol as
  // its own word so paired brackets and Japanese punctuation are all stops.
  if (/\p{P}|\p{S}/u.test(character)) return `symbol:${character}`;
  return 'separator';
}

export function simpleWordStarts(value: string) {
  return simpleWordBoundaries(value).starts;
}

export function simpleWordBoundaries(value: string) {
  const starts: number[] = [];
  const ends: number[] = [];
  const characters = Array.from(value);
  let previousClass = 'separator';
  characters.forEach((character, index) => {
    const currentClass = simpleWordClass(character);
    if (currentClass !== 'separator' && currentClass !== previousClass) {
      starts.push(index);
    }
    const nextClass = index + 1 < characters.length
      ? simpleWordClass(characters[index + 1])
      : 'separator';
    if (currentClass !== 'separator' && currentClass !== nextClass) {
      ends.push(index);
    }
    previousClass = currentClass;
  });
  return { starts, ends };
}

export function bigWordBoundaries(value: string) {
  const starts: number[] = [];
  const ends: number[] = [];
  const characters = Array.from(value);
  characters.forEach((character, index) => {
    const word = !/\s/u.test(character);
    const previousWord = index > 0 && !/\s/u.test(characters[index - 1]);
    const nextWord = index + 1 < characters.length && !/\s/u.test(characters[index + 1]);
    if (word && !previousWord) starts.push(index);
    if (word && !nextWord) ends.push(index);
  });
  return { starts, ends };
}

export function createInitialSession(
  nodes: NavigableNode[],
  notePath = fixtureNotePath,
): CursorSession {
  const first = nodes[0];
  if (!first) {
    throw new Error('A document must contain at least one navigable node.');
  }

  return {
    mode: 'normal',
    cursor: {
      notePath,
      target: { kind: 'block', blockId: first.id },
      characterOffset: first.cursorLength !== undefined ? 0 : undefined,
      preferredColumn: first.cursorLength !== undefined ? 0 : undefined,
    },
  };
}

function moveToBlock(
  session: CursorSession,
  nodes: NavigableNode[],
  delta: number,
): CursorSession {
  const currentIndex = nodes.findIndex(
    (node) => node.id === session.cursor.target.blockId,
  );
  const nextIndex = Math.min(Math.max(currentIndex + delta, 0), nodes.length - 1);
  const next = nodes[nextIndex];
  if (!next || nextIndex === currentIndex) return session;
  const preferredColumn = session.cursor.preferredColumn
    ?? session.cursor.characterOffset
    ?? 0;
  const characterOffset = next.cursorLength === undefined
    ? undefined
    : Math.min(preferredColumn, Math.max(next.cursorLength - 1, 0));

  return {
    ...session,
    cursor: {
      notePath: session.cursor.notePath,
      target: { kind: 'block', blockId: next.id },
      characterOffset,
      preferredColumn,
    },
  };
}

function moveCharacter(
  session: CursorSession,
  nodes: NavigableNode[],
  direction: 'left' | 'right',
  count: number,
) {
  const target = session.cursor.target;
  if (target.kind !== 'block') return session;
  const node = nodes.find((candidate) => candidate.id === target.blockId);
  if (node?.cursorLength === undefined) return session;
  const maximum = Math.max(node.cursorLength - 1, 0);
  const delta = direction === 'right' ? count : -count;
  const characterOffset = Math.min(
    Math.max((session.cursor.characterOffset ?? 0) + delta, 0),
    maximum,
  );
  return {
    ...session,
    cursor: {
      ...session.cursor,
      characterOffset,
      preferredColumn: characterOffset,
    },
  };
}

function moveWordOnce(
  session: CursorSession,
  nodes: NavigableNode[],
  direction: 'nextStart' | 'previousStart' | 'nextEnd' | 'previousEnd',
  style: 'word' | 'WORD',
): CursorSession {
  const target = session.cursor.target;
  if (target.kind !== 'block') return session;
  const currentIndex = nodes.findIndex((node) => node.id === target.blockId);
  const currentNode = nodes[currentIndex];
  if (!currentNode || currentNode.cursorLength === undefined) return session;
  const offset = session.cursor.characterOffset ?? 0;
  const starts = style === 'WORD' ? currentNode.bigWordStarts ?? [] : currentNode.wordStarts ?? [];
  const ends = style === 'WORD' ? currentNode.bigWordEnds ?? [] : currentNode.wordEnds ?? [];
  const boundaries = direction.endsWith('Start') ? starts : ends;
  const forward = direction.startsWith('next');
  const local = forward
    ? boundaries.find((boundary) => boundary > offset)
    : [...boundaries].reverse().find((boundary) => boundary < offset);
  if (local !== undefined) {
    return {
      ...session,
      cursor: { ...session.cursor, characterOffset: local, preferredColumn: local },
    };
  }

  const step = forward ? 1 : -1;
  for (
    let index = currentIndex + step;
    index >= 0 && index < nodes.length;
    index += step
  ) {
    const candidate = nodes[index];
    const candidateBoundaries = direction.endsWith('Start')
      ? style === 'WORD' ? candidate.bigWordStarts : candidate.wordStarts
      : style === 'WORD' ? candidate.bigWordEnds : candidate.wordEnds;
    if (candidate.cursorLength === undefined || !candidateBoundaries?.length) continue;
    const characterOffset = forward
      ? candidateBoundaries[0]
      : candidateBoundaries.at(-1) ?? 0;
    return {
      ...session,
      cursor: {
        ...session.cursor,
        target: { kind: 'block', blockId: candidate.id },
        characterOffset,
        preferredColumn: characterOffset,
      },
    };
  }
  return session;
}

function moveWord(
  session: CursorSession,
  nodes: NavigableNode[],
  direction: 'nextStart' | 'previousStart' | 'nextEnd' | 'previousEnd',
  style: 'word' | 'WORD',
  count: number,
) {
  let next = session;
  for (let index = 0; index < count; index += 1) {
    next = moveWordOnce(next, nodes, direction, style);
  }
  if (next.mode === 'visual' && next.selection) {
    return { ...next, selection: { ...next.selection, head: next.cursor } };
  }
  return next;
}

function moveLineEdge(
  session: CursorSession,
  nodes: NavigableNode[],
  edge: 'start' | 'firstNonBlank' | 'end' | 'column' | 'nextFirstNonBlank' | 'previousFirstNonBlank',
  count: number,
): CursorSession {
  if (session.cursor.target.kind !== 'block') return session;
  let next = session;
  if (edge !== 'column' && edge !== 'start') {
    const direction = edge === 'previousFirstNonBlank' ? -1 : 1;
    const movements = edge === 'nextFirstNonBlank' || edge === 'previousFirstNonBlank'
      ? count
      : count - 1;
    for (let index = 0; index < movements; index += 1) {
      next = moveToBlock(next, nodes, direction);
    }
  }
  const target = next.cursor.target;
  if (target.kind !== 'block') return session;
  const node = nodes.find((candidate) => candidate.id === target.blockId);
  if (node?.cursorLength === undefined) return next;
  const characters = Array.from(node.cursorText ?? '');
  const characterOffset = edge === 'end'
    ? Math.max(node.cursorLength - 1, 0)
    : edge === 'column'
      ? Math.min(Math.max(count - 1, 0), Math.max(node.cursorLength - 1, 0))
      : edge === 'firstNonBlank' || edge === 'nextFirstNonBlank' || edge === 'previousFirstNonBlank'
        ? Math.max(characters.findIndex((character) => !/\s/u.test(character)), 0)
        : 0;
  return {
    ...next,
    cursor: { ...next.cursor, characterOffset, preferredColumn: characterOffset },
  };
}

function moveParagraphOnce(
  session: CursorSession,
  nodes: NavigableNode[],
  direction: 'next' | 'previous',
): CursorSession {
  const target = session.cursor.target;
  if (target.kind !== 'block') return session;
  const currentIndex = nodes.findIndex((node) => node.id === target.blockId);
  const step = direction === 'next' ? 1 : -1;
  let leftCurrentBlankRun = nodes[currentIndex]?.kind !== 'blank';
  for (let index = currentIndex + step; index >= 0 && index < nodes.length; index += step) {
    const candidate = nodes[index];
    if (!leftCurrentBlankRun) {
      if (candidate.kind !== 'blank') leftCurrentBlankRun = true;
      continue;
    }
    if (candidate.kind === 'blank') {
      return {
        ...session,
        cursor: {
          ...session.cursor,
          target: { kind: 'block', blockId: candidate.id },
          characterOffset: 0,
          preferredColumn: 0,
        },
      };
    }
  }
  return session;
}

function moveParagraph(
  session: CursorSession,
  nodes: NavigableNode[],
  direction: 'next' | 'previous',
  count: number,
) {
  let next = session;
  for (let index = 0; index < count; index += 1) {
    next = moveParagraphOnce(next, nodes, direction);
  }
  return next;
}

function findCharacter(
  session: CursorSession,
  nodes: NavigableNode[],
  character: string,
  direction: 'forward' | 'backward',
  till: boolean,
  count: number,
) {
  const target = session.cursor.target;
  if (target.kind !== 'block') return session;
  const node = nodes.find((candidate) => candidate.id === target.blockId);
  if (!node?.cursorText || node.cursorLength === undefined) return session;
  const characters = Array.from(node.cursorText);
  const step = direction === 'forward' ? 1 : -1;
  let found = session.cursor.characterOffset ?? 0;
  for (let repetition = 0; repetition < count; repetition += 1) {
    let match = -1;
    for (let index = found + step; index >= 0 && index < characters.length; index += step) {
      if (characters[index] === character) {
        match = index;
        break;
      }
    }
    if (match === -1) return session;
    found = match;
  }
  const characterOffset = till ? found - step : found;
  return {
    ...session,
    cursor: { ...session.cursor, characterOffset, preferredColumn: characterOffset },
  };
}

function matchBracket(session: CursorSession, nodes: NavigableNode[]) {
  const target = session.cursor.target;
  if (target.kind !== 'block') return session;
  const node = nodes.find((candidate) => candidate.id === target.blockId);
  if (!node?.cursorText) return session;
  const characters = Array.from(node.cursorText);
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}', ')': '(', ']': '[', '}': '{' };
  const start = session.cursor.characterOffset ?? 0;
  let bracketIndex = start;
  while (bracketIndex < characters.length && !pairs[characters[bracketIndex]]) bracketIndex += 1;
  if (bracketIndex >= characters.length) return session;
  const bracket = characters[bracketIndex];
  const counterpart = pairs[bracket];
  const forward = '([{'.includes(bracket);
  const step = forward ? 1 : -1;
  let depth = 1;
  for (
    let index = bracketIndex + step;
    index >= 0 && index < characters.length;
    index += step
  ) {
    if (characters[index] === bracket) depth += 1;
    if (characters[index] === counterpart) depth -= 1;
    if (depth === 0) {
      return {
        ...session,
        cursor: { ...session.cursor, characterOffset: index, preferredColumn: index },
      };
    }
  }
  return session;
}

function moveTableCell(
  session: CursorSession,
  nodes: NavigableNode[],
  direction: 'left' | 'down' | 'up' | 'right',
): CursorSession {
  const target = session.cursor.target;
  if (target.kind !== 'tableCell') return session;

  const table = nodes.find((node) => node.id === target.blockId);
  const dimensions = table?.tableDimensions;
  if (!dimensions) return session;

  const rowDelta = direction === 'down' ? 1 : direction === 'up' ? -1 : 0;
  const columnDelta = direction === 'right' ? 1 : direction === 'left' ? -1 : 0;
  const nextRow = target.row + rowDelta;
  const nextColumn = target.column + columnDelta;

  const minimumRow = table?.tableHeader ? -2 : 0;
  if (nextRow < minimumRow || nextColumn < 0) {
    return moveToBlock(session, nodes, -1);
  }
  if (nextRow >= dimensions.rows || nextColumn >= dimensions.columns) {
    return moveToBlock(session, nodes, 1);
  }

  return {
    ...session,
    cursor: {
      ...session.cursor,
      target: {
        kind: 'tableCell',
        blockId: target.blockId,
        row: nextRow,
        column: nextColumn,
      },
      preferredColumn: nextColumn,
    },
  };
}

function move(
  session: CursorSession,
  nodes: NavigableNode[],
  direction: 'left' | 'down' | 'up' | 'right',
  count: number,
) {
  if (
    session.cursor.target.kind === 'block' &&
    (direction === 'left' || direction === 'right')
  ) {
    return moveCharacter(session, nodes, direction, count);
  }
  let next = session;

  for (let index = 0; index < count; index += 1) {
    const target = next.cursor.target;
    if (target.kind === 'tableCell') {
      next = moveTableCell(next, nodes, direction);
      continue;
    }

    if (direction === 'down') next = moveToBlock(next, nodes, 1);
    if (direction === 'up') next = moveToBlock(next, nodes, -1);
  }

  if (next.mode === 'visual' && next.selection) {
    return {
      ...next,
      selection: { ...next.selection, head: next.cursor },
    };
  }

  return next;
}

function moveDocument(
  session: CursorSession,
  nodes: NavigableNode[],
  edge: 'start' | 'end',
): CursorSession {
  const target = session.cursor.target;
  if (target.kind === 'tableCell') {
    const table = nodes.find((node) => node.id === target.blockId);
    const dimensions = table?.tableDimensions;
    if (!dimensions) return session;
    const minimumRow = table?.tableHeader ? -2 : 0;
    const row = edge === 'start' ? minimumRow : Math.max(dimensions.rows - 1, minimumRow);
    return {
      ...session,
      cursor: {
        ...session.cursor,
        target: { kind: 'tableCell', blockId: target.blockId, row, column: target.column },
      },
    };
  }

  const node = edge === 'start' ? nodes[0] : nodes.at(-1);
  if (!node) return session;
  return {
    ...session,
    cursor: {
      ...session.cursor,
      target: { kind: 'block', blockId: node.id },
      characterOffset: node.cursorLength === undefined
        ? undefined
        : Math.min(
          session.cursor.preferredColumn ?? session.cursor.characterOffset ?? 0,
          Math.max(node.cursorLength - 1, 0),
        ),
    },
  };
}

function activate(session: CursorSession, nodes: NavigableNode[]): CursorSession {
  const target = session.cursor.target;
  if (target.kind === 'tableCell') {
    const table = nodes.find((node) => node.id === target.blockId);
    return (table?.cellEditable ?? table?.editable)
      ? { ...session, mode: 'insert', insertPlacement: 'beforeCursor' }
      : session;
  }

  const node = nodes.find((candidate) => candidate.id === target.blockId);
  // Dataview is a rendered result, never an Enter-to-source-editor target.
  // While its query is still loading there are no cells to select, so keep
  // normal mode; once dimensions arrive, Enter selects the first result cell.
  if (node?.kind === 'dataview' && !node.tableDimensions) return session;
  if ((node?.kind === 'table' || node?.kind === 'frontmatter' || node?.kind === 'dataview') && node.tableDimensions) {
    // A Markdown table always has a header, even before its first data row is
    // added.  Enter must therefore enter the header in an otherwise empty
    // table rather than falling through to the whole-block source editor.
    const row = node.tableDimensions.rows > 0
      ? 0
      : node.tableHeader
        ? -2
        : 0;
    return {
      ...session,
      cursor: {
        ...session.cursor,
        target: { kind: 'tableCell', blockId: node.id, row, column: 0 },
        preferredColumn: 0,
      },
    };
  }

  if (node?.kind === 'image') {
    return { ...session, expandedBlockId: node.id };
  }

  return node?.editable
    ? { ...session, mode: 'insert', insertPlacement: 'beforeCursor' }
    : session;
}

function enterInsert(
  session: CursorSession,
  nodes: NavigableNode[],
  placement: 'beforeCursor' | 'afterCursor' | 'blockStart' | 'blockEnd',
): CursorSession {
  const target = session.cursor.target;
  if (target.kind === 'tableCell') {
    const table = nodes.find((node) => node.id === target.blockId);
    return (table?.cellEditable ?? table?.editable)
      ? { ...session, mode: 'insert', insertPlacement: placement }
      : session;
  }
  const node = nodes.find((candidate) => candidate.id === target.blockId);
  if (!node?.editable) return session;
  return { ...session, mode: 'insert', insertPlacement: placement };
}

function editSource(session: CursorSession, nodes: NavigableNode[]): CursorSession {
  const target = session.cursor.target;
  const node = nodes.find((candidate) => candidate.id === target.blockId);
  // `e` is deliberately contextual.  In prose it remains Vim's word-end
  // motion; on these rendered elements it opens the original Markdown.
  if (!node || !['table', 'frontmatter', 'dataview', 'dataviewjs', 'code', 'image'].includes(node.kind)) {
    return session;
  }
  // `e` is also available after Enter has moved the logical cursor into a
  // table/property cell.  Source editing belongs to the enclosing block, so
  // promote that cell target back to its block before mounting the editor.
  return {
    ...session,
    mode: 'insert',
    insertPlacement: 'blockStart',
    cursor: target.kind === 'tableCell'
      ? { ...session.cursor, target: { kind: 'block', blockId: target.blockId } }
      : session.cursor,
  };
}

function escape(session: CursorSession): CursorSession {
  if (session.expandedBlockId) {
    return { ...session, expandedBlockId: undefined };
  }
  if (session.mode === 'insert' || session.mode === 'visual') {
    return { ...session, mode: 'normal', selection: undefined, insertPlacement: undefined };
  }
  if (session.cursor.target.kind === 'tableCell') {
    return {
      ...session,
      cursor: {
        ...session.cursor,
        target: { kind: 'block', blockId: session.cursor.target.blockId },
      },
    };
  }
  return session;
}

function syncVisualHead(previous: CursorSession, next: CursorSession): CursorSession {
  if (previous.mode !== 'visual' || next.mode !== 'visual' || !next.selection) return next;
  return { ...next, selection: { ...next.selection, head: next.cursor } };
}

export function applyCursorCommand(
  session: CursorSession,
  command: CursorCommand,
  nodes: NavigableNode[],
): CursorSession {
  switch (command.type) {
    case 'move':
      return syncVisualHead(session, move(session, nodes, command.direction, command.count));
    case 'moveWord':
      return syncVisualHead(
        session,
        moveWord(session, nodes, command.direction, command.style, command.count),
      );
    case 'moveLineEdge':
      return syncVisualHead(session, moveLineEdge(session, nodes, command.edge, command.count));
    case 'moveParagraph':
      return syncVisualHead(
        session,
        moveParagraph(session, nodes, command.direction, command.count),
      );
    case 'findCharacter':
      return syncVisualHead(
        session,
        findCharacter(
          session,
          nodes,
          command.character,
          command.direction,
          command.till,
          command.count,
        ),
      );
    case 'matchBracket':
      return syncVisualHead(session, matchBracket(session, nodes));
    case 'editSource':
      return editSource(session, nodes);
    case 'edit':
      return session;
    case 'moveDocument':
      return syncVisualHead(session, moveDocument(session, nodes, command.edge));
    case 'activate':
      return activate(session, nodes);
    case 'enterInsert':
      return enterInsert(session, nodes, command.placement);
    case 'enterVisual':
      if (session.mode === 'visual' && session.selection) {
        if (session.selection.shape === command.shape) {
          return { ...session, mode: 'normal', selection: undefined };
        }
        return {
          ...session,
          selection: { ...session.selection, shape: command.shape },
        };
      }
      return {
        ...session,
        mode: 'visual',
        selection: {
          anchor: session.cursor,
          head: session.cursor,
          shape: command.shape,
        },
      };
    case 'escape':
      return escape(session);
    case 'toggleTask':
      return session;
  }
}
