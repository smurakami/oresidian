import { describe, expect, it } from 'vitest';
import { emptyKeymapState, resolveKey } from './keymap';

describe('Vim keymap resolver', () => {
  it('resolves counts into movement commands', () => {
    const first = resolveKey('2', 'normal', emptyKeymapState);
    const second = resolveKey('3', 'normal', first.nextState);
    const result = resolveKey('j', 'normal', second.nextState);

    expect(result.command).toEqual({ type: 'move', direction: 'down', count: 23 });
    expect(result.nextState).toEqual(emptyKeymapState);
  });

  it('resolves gg and G document movements', () => {
    const pending = resolveKey('g', 'normal', emptyKeymapState);
    expect(pending.command).toBeUndefined();
    expect(pending.handled).toBe(true);
    expect(resolveKey('g', 'normal', pending.nextState).command).toEqual({
      type: 'moveDocument', edge: 'start',
    });
    expect(resolveKey('G', 'normal', emptyKeymapState).command).toEqual({
      type: 'moveDocument', edge: 'end',
    });
  });

  it('delegates text keys in Insert mode but always handles Escape', () => {
    expect(resolveKey('j', 'insert', emptyKeymapState).handled).toBe(false);
    expect(resolveKey('Escape', 'insert', emptyKeymapState).command).toEqual({ type: 'escape' });
  });

  it('maps lowercase and uppercase insert commands to cursor and block edges', () => {
    expect(resolveKey('i', 'normal', emptyKeymapState).command).toEqual({
      type: 'enterInsert', placement: 'beforeCursor',
    });
    expect(resolveKey('a', 'normal', emptyKeymapState).command).toEqual({
      type: 'enterInsert', placement: 'afterCursor',
    });
    expect(resolveKey('I', 'normal', emptyKeymapState).command).toEqual({
      type: 'enterInsert', placement: 'blockStart',
    });
    expect(resolveKey('A', 'normal', emptyKeymapState).command).toEqual({
      type: 'enterInsert', placement: 'blockEnd',
    });
  });

  it('maps counted w/b commands to word movement', () => {
    const count = resolveKey('2', 'normal', emptyKeymapState);
    expect(resolveKey('w', 'normal', count.nextState).command).toEqual({
      type: 'moveWord', direction: 'nextStart', style: 'word', count: 2,
    });
    expect(resolveKey('b', 'normal', emptyKeymapState).command).toEqual({
      type: 'moveWord', direction: 'previousStart', style: 'word', count: 1,
    });
  });

  it('maps word ends, line edges, WORDs, and paragraph motions', () => {
    expect(resolveKey('e', 'normal', emptyKeymapState).command).toEqual({
      type: 'moveWord', direction: 'nextEnd', style: 'word', count: 1,
    });
    expect(resolveKey('0', 'normal', emptyKeymapState).command).toEqual({
      type: 'moveLineEdge', edge: 'start', count: 1,
    });
    expect(resolveKey('$', 'normal', emptyKeymapState).command).toEqual({
      type: 'moveLineEdge', edge: 'end', count: 1,
    });
    expect(resolveKey('W', 'normal', emptyKeymapState).command).toMatchObject({
      type: 'moveWord', direction: 'nextStart', style: 'WORD',
    });
    expect(resolveKey('}', 'normal', emptyKeymapState).command).toEqual({
      type: 'moveParagraph', direction: 'next', count: 1,
    });

    const pendingG = resolveKey('g', 'normal', emptyKeymapState);
    expect(resolveKey('e', 'normal', pendingG.nextState).command).toEqual({
      type: 'moveWord', direction: 'previousEnd', style: 'word', count: 1,
    });
  });

  it('supports f/F/t/T and repeats the last character search', () => {
    const pending = resolveKey('f', 'normal', emptyKeymapState);
    const found = resolveKey('x', 'normal', pending.nextState);
    expect(found.command).toEqual({
      type: 'findCharacter', character: 'x', direction: 'forward', till: false, count: 1,
    });
    expect(resolveKey(';', 'normal', found.nextState).command).toEqual(found.command);
    expect(resolveKey(',', 'normal', found.nextState).command).toMatchObject({
      type: 'findCharacter', character: 'x', direction: 'backward',
    });
  });

  it('maps line opening and visual modes', () => {
    expect(resolveKey('o', 'normal', emptyKeymapState).command).toEqual({
      type: 'edit', action: 'openBelow',
    });
    expect(resolveKey('O', 'normal', emptyKeymapState).command).toEqual({
      type: 'edit', action: 'openAbove',
    });
    expect(resolveKey('v', 'normal', emptyKeymapState).command).toEqual({
      type: 'enterVisual', shape: 'character',
    });
    expect(resolveKey('V', 'normal', emptyKeymapState).command).toEqual({
      type: 'enterVisual', shape: 'line',
    });
  });

  it.each([
    ['d', 'd', 'deleteLine'],
    ['d', 'w', 'deleteWord'],
    ['y', 'y', 'yankLine'],
    ['y', '$', 'yankToEnd'],
    ['c', 'c', 'changeLine'],
    ['c', 'w', 'changeWord'],
  ] as const)('maps %s%s operators', (operator, motion, action) => {
    const pending = resolveKey(operator, 'normal', emptyKeymapState);
    expect(pending.command).toBeUndefined();
    expect(resolveKey(motion, 'normal', pending.nextState).command).toEqual({
      type: 'edit', action,
    });
  });

  it('maps direct editing, paste, undo, redo, and replacement commands', () => {
    const expected = {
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
    for (const [key, action] of Object.entries(expected)) {
      expect(resolveKey(key, 'normal', emptyKeymapState).command).toEqual({
        type: 'edit', action,
      });
    }
    const replace = resolveKey('r', 'normal', emptyKeymapState);
    expect(resolveKey('字', 'normal', replace.nextState).command).toEqual({
      type: 'edit', action: 'replaceCharacter', text: '字',
    });
  });

  it('uses visual-mode operators for a selection', () => {
    expect(resolveKey('y', 'visual', emptyKeymapState).command).toEqual({
      type: 'edit', action: 'yankSelection',
    });
    expect(resolveKey('d', 'visual', emptyKeymapState).command).toEqual({
      type: 'edit', action: 'deleteSelection',
    });
    expect(resolveKey('c', 'visual', emptyKeymapState).command).toEqual({
      type: 'edit', action: 'changeSelection',
    });
    expect(resolveKey('J', 'visual', emptyKeymapState).command).toEqual({
      type: 'edit', action: 'joinNextLine',
    });
  });
});
