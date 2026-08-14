import type { CursorCommand, VimMode } from './cursor';

type FindMotion = {
  character: string;
  direction: 'forward' | 'backward';
  till: boolean;
};

export type KeymapState = {
  pendingKey?: 'g' | 'f' | 'F' | 't' | 'T' | 'd' | 'y' | 'c' | 'r';
  countBuffer: string;
  lastFind?: FindMotion;
};

export type KeymapResult = {
  command?: CursorCommand;
  nextState: KeymapState;
  handled: boolean;
};

export const emptyKeymapState: KeymapState = { countBuffer: '' };

function countFrom(state: KeymapState) {
  const parsed = Number.parseInt(state.countBuffer, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function normalState(state: KeymapState): KeymapState {
  return state.lastFind
    ? { countBuffer: '', lastFind: state.lastFind }
    : emptyKeymapState;
}

function commandResult(command: CursorCommand, state: KeymapState): KeymapResult {
  return { command, nextState: normalState(state), handled: true };
}

function findMotionFor(key: 'f' | 'F' | 't' | 'T', character: string): FindMotion {
  return {
    character,
    direction: key === 'f' || key === 't' ? 'forward' : 'backward',
    till: key === 't' || key === 'T',
  };
}

export function resolveKey(
  key: string,
  mode: VimMode,
  state: KeymapState,
): KeymapResult {
  if (key === 'Escape') {
    return commandResult({ type: 'escape' }, state);
  }

  if (mode === 'insert') {
    return { nextState: state, handled: false };
  }

  if (mode === 'visual') {
    const visualEdit = {
      y: 'yankSelection',
      d: 'deleteSelection',
      x: 'deleteSelection',
      c: 'changeSelection',
      s: 'changeSelection',
      J: 'joinNextLine',
      p: 'pasteAfter',
      P: 'pasteBefore',
    } as const;
    if (key in visualEdit) {
      return commandResult({ type: 'edit', action: visualEdit[key as keyof typeof visualEdit] }, state);
    }
  }

  const pageMovement = {
    PageDown: ['down', 20],
    'Control+f': ['down', 20],
    PageUp: ['up', 20],
    'Control+b': ['up', 20],
    'Control+d': ['down', 10],
    'Control+u': ['up', 10],
  } as const;
  if (key in pageMovement) {
    const [direction, multiplier] = pageMovement[key as keyof typeof pageMovement];
    return commandResult({
      type: 'move', direction, count: countFrom(state) * multiplier,
    }, state);
  }

  if (state.pendingKey === 'g') {
    if (key === 'g') {
      return commandResult({ type: 'moveDocument', edge: 'start' }, state);
    }
    if (key === 'e' || key === 'E') {
      return commandResult({
        type: 'moveWord',
        direction: 'previousEnd',
        style: key === 'E' ? 'WORD' : 'word',
        count: countFrom(state),
      }, state);
    }
    return { nextState: normalState(state), handled: true };
  }

  if (state.pendingKey === 'd') {
    if (key === 'd') return commandResult({ type: 'edit', action: 'deleteLine' }, state);
    if (key === 'w') return commandResult({ type: 'edit', action: 'deleteWord' }, state);
    if (key === '$') return commandResult({ type: 'edit', action: 'deleteToEnd' }, state);
    return { nextState: normalState(state), handled: true };
  }

  if (state.pendingKey === 'y') {
    if (key === 'y') return commandResult({ type: 'edit', action: 'yankLine' }, state);
    if (key === 'w') return commandResult({ type: 'edit', action: 'yankWord' }, state);
    if (key === '$') return commandResult({ type: 'edit', action: 'yankToEnd' }, state);
    return { nextState: normalState(state), handled: true };
  }

  if (state.pendingKey === 'c') {
    if (key === 'c') return commandResult({ type: 'edit', action: 'changeLine' }, state);
    if (key === 'w') return commandResult({ type: 'edit', action: 'changeWord' }, state);
    if (key === '$') return commandResult({ type: 'edit', action: 'changeToEnd' }, state);
    return { nextState: normalState(state), handled: true };
  }

  if (state.pendingKey === 'r') {
    return commandResult({ type: 'edit', action: 'replaceCharacter', text: key }, state);
  }

  if (state.pendingKey) {
    const find = findMotionFor(state.pendingKey, key);
    return {
      command: { type: 'findCharacter', ...find, count: countFrom(state) },
      nextState: { countBuffer: '', lastFind: find },
      handled: true,
    };
  }

  if (/^[1-9]$/.test(key) || (/^\d$/.test(key) && state.countBuffer !== '')) {
    return {
      nextState: { ...state, countBuffer: `${state.countBuffer}${key}` },
      handled: true,
    };
  }

  const movement = {
    h: 'left',
    ArrowLeft: 'left',
    j: 'down',
    ArrowDown: 'down',
    k: 'up',
    ArrowUp: 'up',
    l: 'right',
    ArrowRight: 'right',
  } as const;
  if (key in movement) {
    return commandResult({
      type: 'move',
      direction: movement[key as keyof typeof movement],
      count: countFrom(state),
    }, state);
  }

  const wordMotion = {
    w: ['nextStart', 'word'],
    W: ['nextStart', 'WORD'],
    b: ['previousStart', 'word'],
    B: ['previousStart', 'WORD'],
    e: ['nextEnd', 'word'],
    E: ['nextEnd', 'WORD'],
  } as const;
  if (key in wordMotion) {
    const [direction, style] = wordMotion[key as keyof typeof wordMotion];
    return commandResult({
      type: 'moveWord', direction, style, count: countFrom(state),
    }, state);
  }

  if (key === '0' || key === 'Home') {
    return commandResult({ type: 'moveLineEdge', edge: 'start', count: 1 }, state);
  }
  if (key === '^') {
    return commandResult({ type: 'moveLineEdge', edge: 'firstNonBlank', count: 1 }, state);
  }
  if (key === '$' || key === 'End') {
    return commandResult({ type: 'moveLineEdge', edge: 'end', count: countFrom(state) }, state);
  }
  if (key === '|') {
    return commandResult({ type: 'moveLineEdge', edge: 'column', count: countFrom(state) }, state);
  }
  if (key === '_') {
    return commandResult({ type: 'moveLineEdge', edge: 'firstNonBlank', count: countFrom(state) }, state);
  }
  if (key === '+') {
    return commandResult({ type: 'moveLineEdge', edge: 'nextFirstNonBlank', count: countFrom(state) }, state);
  }
  if (key === '-') {
    return commandResult({ type: 'moveLineEdge', edge: 'previousFirstNonBlank', count: countFrom(state) }, state);
  }
  if (key === '}') {
    return commandResult({ type: 'moveParagraph', direction: 'next', count: countFrom(state) }, state);
  }
  if (key === '{') {
    return commandResult({ type: 'moveParagraph', direction: 'previous', count: countFrom(state) }, state);
  }
  if (key === '%') {
    return commandResult({ type: 'matchBracket' }, state);
  }

  if (key === 'g') {
    return { nextState: { ...state, pendingKey: 'g' }, handled: true };
  }
  if (key === 'G') {
    return commandResult({ type: 'moveDocument', edge: 'end' }, state);
  }

  if (key === 'f' || key === 'F' || key === 't' || key === 'T') {
    return { nextState: { ...state, pendingKey: key }, handled: true };
  }
  if ((key === ';' || key === ',') && state.lastFind) {
    const direction = key === ','
      ? state.lastFind.direction === 'forward' ? 'backward' : 'forward'
      : state.lastFind.direction;
    return commandResult({
      type: 'findCharacter',
      ...state.lastFind,
      direction,
      count: countFrom(state),
    }, state);
  }

  if (key === 'Enter') {
    return commandResult({ type: 'activate' }, state);
  }
  if (key === 'o') return commandResult({ type: 'edit', action: 'openBelow' }, state);
  if (key === 'O') return commandResult({ type: 'edit', action: 'openAbove' }, state);
  if (key === 'i') {
    return commandResult({ type: 'enterInsert', placement: 'beforeCursor' }, state);
  }
  if (key === 'a') {
    return commandResult({ type: 'enterInsert', placement: 'afterCursor' }, state);
  }
  if (key === 'I') {
    return commandResult({ type: 'enterInsert', placement: 'blockStart' }, state);
  }
  if (key === 'A') {
    return commandResult({ type: 'enterInsert', placement: 'blockEnd' }, state);
  }
  if (key === 'v') {
    return commandResult({ type: 'enterVisual', shape: 'character' }, state);
  }
  if (key === 'V') {
    return commandResult({ type: 'enterVisual', shape: 'line' }, state);
  }
  if (key === 'd' || key === 'y' || key === 'c' || key === 'r') {
    return { nextState: { ...state, pendingKey: key }, handled: true };
  }
  const directEdit = {
    x: 'deleteCharacter',
    X: 'deleteCharacterBefore',
    s: 'substituteCharacter',
    D: 'deleteToEnd',
    C: 'changeToEnd',
    S: 'changeLine',
    J: 'joinNextLine',
    '~': 'toggleCase',
    p: 'pasteAfter',
    P: 'pasteBefore',
    u: 'undo',
    'Control+r': 'redo',
  } as const;
  if (key in directEdit) {
    return commandResult({ type: 'edit', action: directEdit[key as keyof typeof directEdit] }, state);
  }
  if (key === ' ') {
    return commandResult({ type: 'toggleTask' }, state);
  }

  return {
    nextState: normalState(state),
    handled: state.pendingKey !== undefined || state.countBuffer !== '',
  };
}
