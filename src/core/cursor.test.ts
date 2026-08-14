import { describe, expect, it } from 'vitest';
import { fixtureNavigableNodes } from './document';
import {
  applyCursorCommand,
  createInitialSession,
  simpleWordStarts,
  type NavigableNode,
  type CursorSession,
} from './cursor';

function command(
  session: CursorSession,
  input: Parameters<typeof applyCursorCommand>[1],
) {
  return applyCursorCommand(session, input, fixtureNavigableNodes);
}

describe('logical cursor navigation', () => {
  it('moves continuously across heterogeneous document blocks', () => {
    let session = createInitialSession(fixtureNavigableNodes);
    expect(session.cursor.target).toEqual({ kind: 'block', blockId: 'intro' });

    session = command(session, { type: 'move', direction: 'down', count: 4 });
    expect(session.cursor.target).toEqual({ kind: 'block', blockId: 'project-table' });

    session = command(session, { type: 'move', direction: 'down', count: 1 });
    expect(session.cursor.target).toEqual({ kind: 'block', blockId: 'outro' });

    session = command(session, { type: 'move', direction: 'up', count: 6 });
    expect(session.cursor.target).toEqual({ kind: 'block', blockId: 'intro' });
  });

  it('enters a table, moves cells with hjkl, and exits at its edges', () => {
    let session = createInitialSession(fixtureNavigableNodes);
    session = command(session, { type: 'move', direction: 'down', count: 4 });
    session = command(session, { type: 'activate' });
    expect(session.cursor.target).toEqual({
      kind: 'tableCell', blockId: 'project-table', row: 0, column: 0,
    });

    session = command(session, { type: 'move', direction: 'right', count: 2 });
    expect(session.cursor.target).toMatchObject({ row: 0, column: 2 });
    session = command(session, { type: 'move', direction: 'down', count: 1 });
    expect(session.cursor.target).toMatchObject({ row: 1, column: 2 });

    session = command(session, { type: 'move', direction: 'right', count: 1 });
    expect(session.cursor.target).toEqual({ kind: 'block', blockId: 'outro' });
  });

  it('navigates Dataview result cells but only edits its source block', () => {
    const nodes: NavigableNode[] = [
      {
        id: 'dataview', kind: 'dataview', editable: true, cellEditable: false,
        tableDimensions: { rows: 1, columns: 2 }, tableHeader: true,
      },
      { id: 'next', kind: 'paragraph', editable: true, cursorLength: 4 },
    ];
    let session = createInitialSession(nodes);
    session = applyCursorCommand(session, { type: 'activate' }, nodes);
    expect(session.cursor.target).toEqual({ kind: 'tableCell', blockId: 'dataview', row: 0, column: 0 });
    session = applyCursorCommand(session, { type: 'activate' }, nodes);
    expect(session.mode).toBe('normal');
    session = applyCursorCommand(session, { type: 'escape' }, nodes);
    session = applyCursorCommand(session, { type: 'editSource' }, nodes);
    expect(session).toMatchObject({ mode: 'insert', insertPlacement: 'blockStart' });
  });

  it('does not open Dataview source with Enter while its result is loading', () => {
    const nodes: NavigableNode[] = [{
      id: 'dataview', kind: 'dataview', editable: true, cellEditable: false,
    }];
    const session = applyCursorCommand(createInitialSession(nodes), { type: 'activate' }, nodes);
    expect(session).toMatchObject({
      mode: 'normal',
      cursor: { target: { kind: 'block', blockId: 'dataview' } },
    });
  });

  it.each(['table', 'frontmatter', 'dataview', 'dataviewjs', 'code', 'image'])(
    'uses the source editor for a selected %s block',
    (kind) => {
      const nodes: NavigableNode[] = [{ id: 'source', kind, editable: true }];
      const session = applyCursorCommand(
        createInitialSession(nodes),
        { type: 'editSource' },
        nodes,
      );
      expect(session).toMatchObject({ mode: 'insert', insertPlacement: 'blockStart' });
    },
  );

  it('enters a table header when the table has no data rows yet', () => {
    const nodes: NavigableNode[] = [{
      id: 'empty-table',
      kind: 'table',
      editable: true,
      tableDimensions: { rows: 0, columns: 2 },
      tableHeader: true,
    }];
    const session = applyCursorCommand(
      createInitialSession(nodes),
      { type: 'activate' },
      nodes,
    );
    expect(session.cursor.target).toEqual({
      kind: 'tableCell', blockId: 'empty-table', row: -2, column: 0,
    });
  });

  it('opens a table source editor from a selected cell with e', () => {
    const nodes: NavigableNode[] = [{
      id: 'table',
      kind: 'table',
      editable: true,
      tableDimensions: { rows: 1, columns: 1 },
      tableHeader: true,
    }];
    let session = applyCursorCommand(createInitialSession(nodes), { type: 'activate' }, nodes);
    session = applyCursorCommand(session, { type: 'editSource' }, nodes);
    expect(session).toMatchObject({
      mode: 'insert',
      insertPlacement: 'blockStart',
      cursor: { target: { kind: 'block', blockId: 'table' } },
    });
  });

  it('escapes one hierarchy level at a time from cell editing', () => {
    let session = createInitialSession(fixtureNavigableNodes);
    session = command(session, { type: 'move', direction: 'down', count: 4 });
    session = command(session, { type: 'activate' });
    session = command(session, { type: 'activate' });
    expect(session.mode).toBe('insert');

    session = command(session, { type: 'escape' });
    expect(session.mode).toBe('normal');
    expect(session.cursor.target.kind).toBe('tableCell');

    session = command(session, { type: 'escape' });
    expect(session.cursor.target).toEqual({ kind: 'block', blockId: 'project-table' });
  });

  it('uses gg and G inside a table without leaving it', () => {
    let session = createInitialSession(fixtureNavigableNodes);
    session = command(session, { type: 'move', direction: 'down', count: 4 });
    session = command(session, { type: 'activate' });
    session = command(session, { type: 'moveDocument', edge: 'end' });
    expect(session.cursor.target).toMatchObject({ row: 1, column: 0 });
    session = command(session, { type: 'moveDocument', edge: 'start' });
    expect(session.cursor.target).toMatchObject({ row: -2, column: 0 });
    session = command(session, { type: 'move', direction: 'down', count: 1 });
    expect(session.cursor.target).toMatchObject({ row: -1, column: 0 });
    session = command(session, { type: 'move', direction: 'down', count: 1 });
    expect(session.cursor.target).toMatchObject({ row: 0, column: 0 });
  });

  it('remembers append placement only for the Insert session', () => {
    let session = createInitialSession(fixtureNavigableNodes);
    session = command(session, { type: 'enterInsert', placement: 'afterCursor' });
    expect(session).toMatchObject({ mode: 'insert', insertPlacement: 'afterCursor' });
    session = command(session, { type: 'escape' });
    expect(session.mode).toBe('normal');
    expect(session.insertPlacement).toBeUndefined();
  });

  it('enters Insert mode with Enter on an editable text block', () => {
    const session = command(createInitialSession(fixtureNavigableNodes), { type: 'activate' });
    expect(session).toMatchObject({ mode: 'insert', insertPlacement: 'beforeCursor' });
  });

  it('moves by character with h/l and preserves the preferred column with j/k', () => {
    const nodes: NavigableNode[] = [
      { id: 'one', kind: 'paragraph', cursorLength: 8 },
      { id: 'two', kind: 'paragraph', cursorLength: 3 },
      { id: 'three', kind: 'paragraph', cursorLength: 10 },
    ];
    let session = createInitialSession(nodes);
    session = applyCursorCommand(
      session,
      { type: 'move', direction: 'right', count: 5 },
      nodes,
    );
    expect(session.cursor).toMatchObject({ characterOffset: 5, preferredColumn: 5 });

    session = applyCursorCommand(
      session,
      { type: 'move', direction: 'down', count: 1 },
      nodes,
    );
    expect(session.cursor).toMatchObject({ characterOffset: 2, preferredColumn: 5 });

    session = applyCursorCommand(
      session,
      { type: 'move', direction: 'down', count: 1 },
      nodes,
    );
    expect(session.cursor).toMatchObject({ characterOffset: 5, preferredColumn: 5 });
  });

  it('moves across simple Japanese word boundaries and skips blank lines with w/b', () => {
    expect(simpleWordStarts('普通のテキストです。English words')).toEqual([
      0, 2, 3, 7, 9, 10, 18,
    ]);
    const nodes: NavigableNode[] = [
      {
        id: 'japanese', kind: 'paragraph', cursorLength: 9,
        wordStarts: simpleWordStarts('普通のテキストです'),
      },
      { id: 'blank', kind: 'blank', cursorLength: 0, wordStarts: [] },
      {
        id: 'english', kind: 'paragraph', cursorLength: 11,
        wordStarts: simpleWordStarts('hello world'),
      },
    ];
    let session = createInitialSession(nodes);
    session = applyCursorCommand(
      session,
      { type: 'moveWord', direction: 'nextStart', style: 'word', count: 4 },
      nodes,
    );
    expect(session.cursor).toMatchObject({
      target: { blockId: 'english' }, characterOffset: 0,
    });
    session = applyCursorCommand(
      session,
      { type: 'moveWord', direction: 'previousStart', style: 'word', count: 1 },
      nodes,
    );
    expect(session.cursor).toMatchObject({
      target: { blockId: 'japanese' }, characterOffset: 7,
    });
  });

  it('treats ASCII and Japanese punctuation as individual w stops', () => {
    expect(simpleWordStarts('word()[]「日本」。『語』.')).toEqual([
      0, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16,
    ]);
    const text = 'word()[]「日本」。『語』.';
    const nodes: NavigableNode[] = [{
      id: 'punctuation', kind: 'paragraph', cursorLength: Array.from(text).length,
      wordStarts: simpleWordStarts(text),
    }];
    let session = createInitialSession(nodes);
    session = applyCursorCommand(
      session,
      { type: 'moveWord', direction: 'nextStart', style: 'word', count: 5 },
      nodes,
    );
    expect(session.cursor.characterOffset).toBe(8);
  });

  it('moves to word ends and line positions with e, 0, ^, $, and | commands', () => {
    const nodes: NavigableNode[] = [
      {
        id: 'line', kind: 'paragraph', cursorLength: 9, cursorText: '  one two',
        wordStarts: [2, 6], wordEnds: [4, 8], bigWordStarts: [2, 6], bigWordEnds: [4, 8],
      },
      {
        id: 'next', kind: 'paragraph', cursorLength: 5, cursorText: 'short',
        wordStarts: [0], wordEnds: [4], bigWordStarts: [0], bigWordEnds: [4],
      },
    ];
    let session = createInitialSession(nodes);
    session = applyCursorCommand(
      session,
      { type: 'moveLineEdge', edge: 'firstNonBlank', count: 1 },
      nodes,
    );
    expect(session.cursor.characterOffset).toBe(2);
    session = applyCursorCommand(
      session,
      { type: 'moveWord', direction: 'nextEnd', style: 'word', count: 1 },
      nodes,
    );
    expect(session.cursor.characterOffset).toBe(4);
    session = applyCursorCommand(
      session,
      { type: 'moveLineEdge', edge: 'end', count: 1 },
      nodes,
    );
    expect(session.cursor.characterOffset).toBe(8);
    session = applyCursorCommand(
      session,
      { type: 'moveLineEdge', edge: 'start', count: 1 },
      nodes,
    );
    expect(session.cursor.characterOffset).toBe(0);
    session = applyCursorCommand(
      session,
      { type: 'moveLineEdge', edge: 'column', count: 4 },
      nodes,
    );
    expect(session.cursor.characterOffset).toBe(3);
    session = applyCursorCommand(
      session,
      { type: 'moveLineEdge', edge: 'end', count: 2 },
      nodes,
    );
    expect(session.cursor).toMatchObject({ target: { blockId: 'next' }, characterOffset: 4 });
  });

  it('finds characters and matches nested brackets within a normal line', () => {
    const text = '(a(b)c) alpha';
    const nodes: NavigableNode[] = [{
      id: 'line', kind: 'paragraph', cursorLength: Array.from(text).length, cursorText: text,
    }];
    let session = createInitialSession(nodes);
    session = applyCursorCommand(session, { type: 'matchBracket' }, nodes);
    expect(session.cursor.characterOffset).toBe(6);
    session = applyCursorCommand(
      session,
      {
        type: 'findCharacter', character: 'a', direction: 'forward', till: false, count: 1,
      },
      nodes,
    );
    expect(session.cursor.characterOffset).toBe(8);
    session = applyCursorCommand(
      session,
      {
        type: 'findCharacter', character: '(', direction: 'backward', till: true, count: 1,
      },
      nodes,
    );
    expect(session.cursor.characterOffset).toBe(3);
  });

  it('extends visual selections and toggles character/line visual modes', () => {
    const nodes: NavigableNode[] = [
      { id: 'one', kind: 'paragraph', cursorLength: 5 },
      { id: 'two', kind: 'paragraph', cursorLength: 5 },
    ];
    let session = createInitialSession(nodes);
    session = applyCursorCommand(session, { type: 'enterVisual', shape: 'character' }, nodes);
    session = applyCursorCommand(session, { type: 'move', direction: 'right', count: 2 }, nodes);
    expect(session.selection).toMatchObject({
      shape: 'character',
      anchor: { target: { blockId: 'one' }, characterOffset: 0 },
      head: { target: { blockId: 'one' }, characterOffset: 2 },
    });

    session = applyCursorCommand(session, { type: 'enterVisual', shape: 'line' }, nodes);
    session = applyCursorCommand(session, { type: 'move', direction: 'down', count: 1 }, nodes);
    expect(session.selection).toMatchObject({
      shape: 'line',
      anchor: { target: { blockId: 'one' } },
      head: { target: { blockId: 'two' } },
    });

    session = applyCursorCommand(session, { type: 'enterVisual', shape: 'line' }, nodes);
    expect(session.mode).toBe('normal');
    expect(session.selection).toBeUndefined();
  });
});
