import { beforeEach, describe, expect, it } from 'vitest';
import type { NavigableNode } from '../core/cursor';
import { useCursorStore } from './cursorStore';

const title: NavigableNode = { id: 'page-title', kind: 'pageTitle', editable: true, cursorLength: 4 };
const sourceLine: NavigableNode = {
  id: 'draft-line-4', kind: 'paragraph', editable: true, startLine: 4, endLine: 4, cursorLength: 5,
};
const codeBlock: NavigableNode = {
  id: 'lines-4-code', kind: 'code', editable: true, startLine: 4, endLine: 6,
};

describe('cursorStore document updates', () => {
  beforeEach(() => useCursorStore.getState().reset());

  it('keeps the cursor at the same source line across structured block transitions', () => {
    const store = useCursorStore.getState();
    store.setDocument('Inbox/note.md', [title, sourceLine]);
    store.selectBlock(sourceLine.id, 2);

    useCursorStore.getState().setDocument('Inbox/note.md', [title, codeBlock]);
    expect(useCursorStore.getState().cursor.target).toEqual({ kind: 'block', blockId: codeBlock.id });

    useCursorStore.getState().setDocument('Inbox/note.md', [title, sourceLine]);
    expect(useCursorStore.getState().cursor.target).toEqual({ kind: 'block', blockId: sourceLine.id });
  });
});
