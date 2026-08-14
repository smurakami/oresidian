import { describe, expect, it } from 'vitest';
import {
  createDraftDocument,
  draftMarkdown,
  markDraftSaved,
  parseDraftDocument,
  replaceDraftLines,
  replaceDraftContent,
} from './draftDocument';

describe('DraftDocument', () => {
  it('keeps edits in memory and records a later save separately', () => {
    const initial = createDraftDocument({
      path: 'Inbox/note.md', content: 'before', revision: 'r1',
    });
    const edited = replaceDraftContent(initial, 'after');
    const saved = markDraftSaved(edited, 'r2', edited.version);

    expect(draftMarkdown(edited)).toBe('after');
    expect(edited).toMatchObject({ version: 1, savedVersion: 0 });
    expect(saved).toMatchObject({ baseRevision: 'r2', version: 1, savedVersion: 1 });
  });

  it('preserves the leading block ID across a split and creates one for the new line', () => {
    const initial = createDraftDocument({ path: 'Inbox/note.md', content: 'abcdef', revision: 'r1' });
    const split = replaceDraftLines(initial, 1, 1, 'abc\ndef');
    expect(split.blocks.map((block) => block.source)).toEqual(['abc', 'def']);
    expect(split.blocks[0].id).toBe(initial.blocks[0].id);
    expect(split.blocks[1].id).not.toBe(initial.blocks[0].id);
  });

  it('updates the visible line and cursor model directly from Draft rows', () => {
    const initial = createDraftDocument({ path: 'Inbox/note.md', content: 'abcdef', revision: 'r1' });
    const split = replaceDraftLines(initial, 1, 1, 'abc\ndef');
    const document = parseDraftDocument(split, 'note');

    expect(document.lineBlocks.map((line) => [line.id, line.raw])).toEqual([
      [initial.blocks[0].id, 'abc'],
      [split.blocks[1].id, 'def'],
    ]);
    expect(document.displayBlocks.map((block) => block.id)).toEqual(split.blocks.map((block) => block.id));
    expect(document.navigableNodes.slice(1).map((node) => node.id)).toEqual(split.blocks.map((block) => block.id));
  });

  it('keeps the empty row created by Enter at the end of a line', () => {
    const initial = createDraftDocument({ path: 'Inbox/note.md', content: 'abc', revision: 'r1' });
    const split = replaceDraftLines(initial, 1, 1, 'abc\n');

    expect(split.document.lineBlocks.map((line) => [line.id, line.raw])).toEqual([
      [initial.blocks[0].id, 'abc'],
      [split.blocks[1].id, ''],
    ]);
    expect(split.document.navigableNodes.at(-1)).toMatchObject({
      id: split.blocks[1].id,
      startLine: 2,
      cursorText: '',
    });
  });

  it('keeps following Draft rows ordinary until a code fence is closed', () => {
    const initial = createDraftDocument({
      path: 'Inbox/note.md', content: 'before\nafter', revision: 'r1',
    });
    const opened = replaceDraftLines(initial, 1, 1, '```ts\nbefore');
    expect(opened.document.lineBlocks.map((line) => line.kind)).toEqual([
      'codeFence', 'paragraph', 'paragraph',
    ]);
    expect(opened.document.displayBlocks.every((block) => block.type === 'line')).toBe(true);

    const closed = replaceDraftLines(opened, 2, 2, 'before\n```');
    expect(closed.document.displayBlocks[0]).toMatchObject({
      type: 'structured', startLine: 1, endLine: 3,
    });
    expect(closed.document.displayBlocks[1]).toMatchObject({ type: 'line', startLine: 4 });
  });

  it('keeps the leading ID above a split made at column zero', () => {
    const initial = createDraftDocument({ path: 'Inbox/note.md', content: 'abc', revision: 'r1' });
    const split = replaceDraftLines(initial, 1, 1, '\nabc');

    expect(split.blocks.map((block) => [block.id, block.source])).toEqual([
      [initial.blocks[0].id, ''],
      [expect.any(String), 'abc'],
    ]);
    expect(split.blocks[1].id).not.toBe(initial.blocks[0].id);
  });

  it('keeps a structured block mounted when a preceding ordinary row is split', () => {
    const initial = createDraftDocument({
      path: 'Inbox/note.md',
      content: 'before\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
      revision: 'r1',
    });
    const table = initial.document.displayBlocks.find((block) => block.type === 'structured');
    const split = replaceDraftLines(initial, 1, 1, 'be\nfore');
    const nextTable = split.document.displayBlocks.find((block) => block.type === 'structured');

    expect(nextTable?.id).toBe(table?.id);
    expect(nextTable?.startLine).toBe(4);
  });

  it('keeps structured display IDs aligned with their navigable nodes', () => {
    const draft = createDraftDocument({
      path: 'Inbox/table.md',
      content: '| Name | Status |\n| --- | --- |\n| One | Open |\n\n```ts\nconst ready = true;\n```',
      revision: 'r1',
    });
    const document = parseDraftDocument(draft);
    for (const display of document.displayBlocks) {
      if (display.type !== 'structured') continue;
      expect(document.navigableNodes.some((node) => node.id === display.id)).toBe(true);
    }
  });
});
