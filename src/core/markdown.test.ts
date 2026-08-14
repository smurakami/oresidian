import { describe, expect, it } from 'vitest';
import {
  applyFrontmatterStructureOperation,
  applyTableStructureOperation,
  composeLineEditableText,
  displayWikiLinks,
  frontmatterProperties,
  lineCursorText,
  lineWikiLinks,
  lineCursorOffsetFromSource,
  lineEditablePrefix,
  lineEditableText,
  lineInsertionOffset,
  listChildIndentWidth,
  nextLinePrefix,
  parseInlineMarkdown,
  parseMarkdown,
  replaceMarkdownLines,
  replaceFrontmatterCellSource,
  replaceTableCellSource,
  splitTableRow,
  tableCellSource,
} from './markdown';

const sample = `---
tags: [test]
---

# Test note

Paragraph with **bold** text.

---

- [ ] task

![image](../Extra/test.png)

| A | B |
|---|---|
| 1 | 2 |
`;

describe('wiki link display', () => {
  it('hides wiki-link brackets and prefers an explicit label', () => {
    expect(displayWikiLinks('[[Project]], [[Inbox/Note|Read this]]')).toBe('Project, Read this');
  });

  it('maps Wiki links to logical cursor ranges', () => {
    const block = parseMarkdown('before [[Projects/Note|read this]] after').lineBlocks[0];
    expect(lineWikiLinks(block)).toEqual([
      { start: 7, end: 16, path: 'Projects/Note', kind: 'note' },
    ]);
  });

  it('classifies Markdown links for keyboard activation', () => {
    const block = parseMarkdown('[site](https://example.com) [image](../cover.png)').lineBlocks[0];
    expect(lineWikiLinks(block)).toEqual([
      { start: 0, end: 4, path: 'https://example.com', kind: 'external' },
      { start: 5, end: 10, path: '../cover.png', kind: 'media' },
    ]);
  });
});

describe('Markdown parser', () => {
  it('keeps incomplete markers as text and supports multi-level indentation jumps', () => {
    const parsed = parseMarkdown('#\n# Heading\n-\n- item\n  - nested\n      - deeply nested');
    expect(parsed.lineBlocks.map((block) => block.kind)).toEqual([
      'paragraph', 'heading', 'paragraph', 'list', 'list', 'list',
    ]);
    expect(parsed.lineBlocks[1]).toMatchObject({ indentLevel: 0 });
    expect(lineEditablePrefix(parsed.lineBlocks[1])).toBe('# ');
    expect(lineEditableText(parsed.lineBlocks[1])).toBe('Heading');
    expect(nextLinePrefix(parsed.lineBlocks[1])).toBe('');
    expect(parsed.lineBlocks[5]).toMatchObject({ indentLevel: 3 });
  });

  it('keeps ordinary source lines separate while grouping structured Markdown', () => {
    const parsed = parseMarkdown(sample);
    expect(parsed.title).toBe('Test note');
    expect(parsed.lineBlocks).toHaveLength(17);
    expect(parsed.displayBlocks).toHaveLength(13);
    expect(parsed.navigableNodes).toHaveLength(14);
    expect(parsed.navigableNodes[0]).toMatchObject({ id: 'page-title', kind: 'pageTitle' });
    expect(parsed.navigableNodes.some((node) => node.id === 'line-5')).toBe(true);
    expect(parsed.lineBlocks.filter((block) => block.kind === 'blank')).toHaveLength(6);
    expect(parsed.lineBlocks[4]).toMatchObject({ id: 'line-5', kind: 'heading', lineNumber: 5 });
    expect(parsed.displayBlocks[0]).toMatchObject({
      type: 'structured', startLine: 1, endLine: 3,
    });
  });

  it('treats a complete table as one navigation scope', () => {
    const parsed = parseMarkdown(sample);
    expect(parsed.displayBlocks.at(-1)).toMatchObject({
      type: 'structured', startLine: 15, endLine: 17,
    });
    expect(parsed.navigableNodes.at(-1)).toMatchObject({
      kind: 'table', tableDimensions: { rows: 1, columns: 2 },
    });
  });

  it('does not let an unfinished code fence consume the rest of the note', () => {
    const incomplete = parseMarkdown('```ts\nconst draft = true;\nA following paragraph');
    expect(incomplete.lineBlocks.map((block) => block.kind)).toEqual([
      'codeFence', 'paragraph', 'paragraph',
    ]);
    expect(incomplete.displayBlocks.every((block) => block.type === 'line')).toBe(true);

    const complete = parseMarkdown('```ts\nconst draft = true;\n```\nA following paragraph');
    expect(complete.displayBlocks[0]).toMatchObject({
      type: 'structured', startLine: 1, endLine: 3,
    });
    expect(complete.displayBlocks[1]).toMatchObject({ type: 'line', startLine: 4 });
  });

  it('does not let an unfinished frontmatter boundary consume the note', () => {
    const parsed = parseMarkdown('---\ntitle: Draft\nAn ordinary paragraph');
    expect(parsed.lineBlocks.map((block) => block.kind)).toEqual([
      'frontmatterBoundary', 'paragraph', 'paragraph',
    ]);
    expect(parsed.displayBlocks.every((block) => block.type === 'line')).toBe(true);
  });

  it('edits one table cell without turning the table into a text editor', () => {
    const source = '| A | B |\n|---|:---:|\n| one | two |';
    expect(tableCellSource(source, -2, 1)).toBe('B');
    expect(replaceTableCellSource(source, -2, 1, 'Changed')).toBe(
      '| A | Changed |\n|---|:---:|\n| one | two |',
    );
    expect(tableCellSource(source, -1, 1)).toBe(':---:');
    expect(replaceTableCellSource(source, -1, 1, '---:')).toBe(
      '| A | B |\n| --- | ---: |\n| one | two |',
    );
    expect(replaceTableCellSource(source, -1, 1, 'invalid')).toBe(source);
    expect(tableCellSource(source, 0, 1)).toBe('two');
    expect(replaceTableCellSource(source, 0, 1, 'changed | value')).toBe(
      '| A | B |\n|---|:---:|\n| one | changed \\| value |',
    );
    expect(splitTableRow('| `a|b` | escaped \\| pipe |')).toEqual([
      '`a|b`', 'escaped \\| pipe',
    ]);
  });

  it('adds and deletes table rows and columns while returning a valid target', () => {
    const source = '| A | B |\n|---|:---:|\n| one | two |\n| three | four |';
    const columnBefore = applyTableStructureOperation(source, 'insertColumnBefore', 0, 1);
    expect(columnBefore.target).toEqual({ kind: 'cell', row: 0, column: 1 });
    expect(splitTableRow(columnBefore.source.split('\n')[2])).toEqual(['one', '', 'two']);

    const columnAfter = applyTableStructureOperation(source, 'insertColumnAfter', 1, 0);
    expect(columnAfter.target).toEqual({ kind: 'cell', row: 1, column: 1 });
    expect(splitTableRow(columnAfter.source.split('\n')[3])).toEqual(['three', '', 'four']);

    const headerColumn = applyTableStructureOperation(source, 'insertColumnAfter', -2, 0);
    expect(headerColumn.target).toEqual({ kind: 'cell', row: -2, column: 1 });

    const firstColumn = applyTableStructureOperation(source, 'insertColumnStart', 0, 1);
    expect(firstColumn.target).toEqual({ kind: 'cell', row: 0, column: 0 });
    expect(splitTableRow(firstColumn.source.split('\n')[0])).toHaveLength(3);

    const lastColumn = applyTableStructureOperation(source, 'insertColumnEnd', 1, 0);
    expect(lastColumn.target).toEqual({ kind: 'cell', row: 1, column: 2 });

    const rowAbove = applyTableStructureOperation(source, 'insertRowAbove', 1, 1);
    expect(rowAbove.target).toEqual({ kind: 'cell', row: 1, column: 1 });
    expect(rowAbove.source.split('\n')).toHaveLength(5);

    const rowBelow = applyTableStructureOperation(source, 'insertRowBelow', 0, 1);
    expect(rowBelow.target).toEqual({ kind: 'cell', row: 1, column: 1 });

    const deletedRow = applyTableStructureOperation(source, 'deleteRow', 0, 1);
    expect(deletedRow.source.split('\n')).toHaveLength(3);
    expect(deletedRow.target).toEqual({ kind: 'cell', row: 0, column: 1 });

    const deletedColumn = applyTableStructureOperation(source, 'deleteColumn', 0, 1);
    expect(splitTableRow(deletedColumn.source.split('\n')[0])).toHaveLength(1);
    expect(deletedColumn.target).toEqual({ kind: 'cell', row: 0, column: 0 });
  });

  it('keeps a table together when one layout blank separates its delimiter and body', () => {
    const source = '| A | B |\n|---|:---:|\n\n| one | two |\n| three | four |';
    const parsed = parseMarkdown(source);
    expect(parsed.displayBlocks).toHaveLength(1);
    expect(parsed.displayBlocks[0]).toMatchObject({
      type: 'structured', startLine: 1, endLine: 5,
    });
    expect(parsed.navigableNodes[1]).toMatchObject({
      kind: 'table', tableDimensions: { rows: 2, columns: 2 },
    });
    expect(tableCellSource(source, 0, 1)).toBe('two');
    expect(replaceTableCellSource(source, 1, 0, 'changed')).toContain(
      '\n\n| one | two |\n| changed | four |',
    );
    const insertedColumn = applyTableStructureOperation(source, 'insertColumnAfter', 0, 0);
    expect(insertedColumn.source).toContain('| --- | --- | :---: |\n\n');
    const deletedRow = applyTableStructureOperation(source, 'deleteRow', 0, 0);
    expect(deletedRow.source).toContain('|---|:---:|\n\n| three | four |');
  });

  it('edits frontmatter as key/value cells and adds or removes property rows', () => {
    const source = [
      '---',
      'aliases:',
      '  - First alias',
      'tags:',
      '  - test',
      'status: testing',
      '---',
    ].join('\n');
    expect(frontmatterProperties(source).map(({ key, displayValue }) => [key, displayValue])).toEqual([
      ['aliases', 'First alias'],
      ['tags', 'test'],
      ['status', 'testing'],
    ]);
    expect(replaceFrontmatterCellSource(source, 1, 1, '[test, edited]')).toContain(
      'tags:\n  - test\n  - edited',
    );
    expect(replaceFrontmatterCellSource(source, 2, 0, 'state')).toContain('state: testing');

    const inserted = applyFrontmatterStructureOperation(source, 'insertRowBelow', 1, 1);
    expect(inserted.target).toEqual({ kind: 'cell', row: 2, column: 1 });
    expect(frontmatterProperties(inserted.source)).toHaveLength(4);
    const deleted = applyFrontmatterStructureOperation(inserted.source, 'deleteRow', 2, 1);
    expect(frontmatterProperties(deleted.source)).toHaveLength(3);
    expect(deleted.source).toBe(source);
    const insertedAbove = applyFrontmatterStructureOperation(source, 'insertRowAbove', 1, 1);
    const deletedAbove = applyFrontmatterStructureOperation(insertedAbove.source, 'deleteRow', 1, 1);
    expect(deletedAbove.source).toBe(source);
  });

  it('keeps adjacent hard-break lines and list lines as separate blocks', () => {
    const parsed = parseMarkdown('first line  \nsecond line\n- item A\n- item B\n\nlast');
    expect(parsed.lineBlocks.map((block) => block.kind)).toEqual([
      'paragraph', 'paragraph', 'list', 'list', 'blank', 'paragraph',
    ]);
    expect(parsed.lineBlocks[0].raw).toBe('first line  ');
    expect(parsed.displayBlocks).toHaveLength(6);
  });

  it('distinguishes a paragraph gap from additional layout blank lines', () => {
    const parsed = parseMarkdown('first\n\n\n\nsecond');
    expect(parsed.lineBlocks.slice(1, 4).map((block) => block.blankRole)).toEqual([
      'paragraphGap', 'layout', 'layout',
    ]);
    expect(parsed.displayBlocks).toHaveLength(5);
  });

  it('replaces an editable source range without changing surrounding lines or EOL style', () => {
    expect(replaceMarkdownLines('one\r\ntwo\r\nthree\r\n', 2, 2, 'changed\ninserted')).toBe(
      'one\r\nchanged\r\ninserted\r\nthree\r\n',
    );
  });

  it('keeps an empty note editable as one blank block', () => {
    const parsed = parseMarkdown('');
    expect(parsed.lineBlocks).toHaveLength(1);
    expect(parsed.navigableNodes[0]).toMatchObject({ kind: 'pageTitle', editable: true });
    expect(parsed.navigableNodes[1]).toMatchObject({ kind: 'blank', editable: true });
  });

  it('maps the visible character cursor back into Markdown source', () => {
    const paragraph = parseMarkdown('**bold** text').lineBlocks[0];
    expect(lineCursorText(paragraph)).toBe('bold text');
    expect(lineInsertionOffset(paragraph, 1, 'beforeCursor')).toBe(3);
    expect(lineInsertionOffset(paragraph, 1, 'afterCursor')).toBe(4);

    const list = parseMarkdown('- item').lineBlocks[0];
    expect(lineCursorText(list)).toBe('item');
    expect(lineInsertionOffset(list, 0, 'blockStart')).toBe(2);
    expect(lineInsertionOffset(list, 0, 'blockEnd')).toBe(6);
  });

  it('preserves list indentation and markers while editing list text', () => {
    const parsed = parseMarkdown('\t- item');
    const list = parsed.lineBlocks[0];
    expect(list.indent).toBe(4);
    expect(lineEditablePrefix(list)).toBe('\t- ');
    expect(lineEditableText(list)).toBe('item');
    expect(composeLineEditableText(list, 'edited')).toBe('\t- edited');

    const ordered = parseMarkdown('   1. nested').lineBlocks[0];
    expect(ordered.indent).toBe(3);
    expect(lineEditablePrefix(ordered)).toBe('   1. ');
    expect(lineEditableText(ordered)).toBe('nested');
  });

  it('treats leading whitespace on ordinary source lines as an editable visual indent', () => {
    const paragraph = parseMarkdown('    indented text');
    expect(paragraph.displayBlocks[0]).toMatchObject({ type: 'line', startLine: 1 });
    expect(paragraph.lineBlocks[0]).toMatchObject({ kind: 'paragraph', indent: 4 });
    expect(lineEditablePrefix(paragraph.lineBlocks[0])).toBe('    ');
    expect(lineEditableText(paragraph.lineBlocks[0])).toBe('indented text');
    expect(lineCursorText(paragraph.lineBlocks[0])).toBe('indented text');
  });

  it('keeps a single leading paragraph space editable rather than treating it as an indent', () => {
    const paragraph = parseMarkdown(' one-space text').lineBlocks[0];
    expect(paragraph.indentLevel).toBe(0);
    expect(lineEditablePrefix(paragraph)).toBe('');
    expect(lineEditableText(paragraph)).toBe(' one-space text');
  });

  it('renders a visual nesting level for each complete two-space indent', () => {
    const parsed = parseMarkdown('- parent\n  - child\n1. parent\n   1. child\n one-space text\n  two-space text');
    expect(parsed.lineBlocks.map((block) => [block.indent, block.indentLevel])).toEqual([
      [0, 0], [2, 1], [0, 0], [3, 1], [1, 0], [2, 1],
    ]);
    expect(parsed.lineBlocks.map((block) => block.indentStep)).toEqual([0, 2, 0, 2, 2, 2]);
    expect(listChildIndentWidth(parsed.lineBlocks[0])).toBe(2);
    expect(listChildIndentWidth(parsed.lineBlocks[2])).toBe(3);
  });

  it('creates below-lines with the same structure and advances ordered markers', () => {
    const parsed = parseMarkdown('- bullet\n  7. ordered\n  text');
    expect(nextLinePrefix(parsed.lineBlocks[0])).toBe('- ');
    expect(nextLinePrefix(parsed.lineBlocks[1])).toBe('  8. ');
    expect(nextLinePrefix(parsed.lineBlocks[2])).toBe('  ');
  });

  it('keeps empty inserted list and indented-text lines as their original block kinds', () => {
    const parsed = parseMarkdown('- \n2. \n  ');
    expect(parsed.lineBlocks.map((block) => block.kind)).toEqual([
      'list', 'list', 'paragraph',
    ]);
    expect(lineEditableText(parsed.lineBlocks[0])).toBe('');
    expect(lineEditableText(parsed.lineBlocks[1])).toBe('');
    expect(lineEditablePrefix(parsed.lineBlocks[2])).toBe('  ');
  });

  it('maps an Insert caret to the character on its right, except at line end', () => {
    const paragraph = parseMarkdown('**bold** text🌱').lineBlocks[0];
    expect(lineCursorOffsetFromSource(paragraph, 2)).toBe(0);
    expect(lineCursorOffsetFromSource(paragraph, 3)).toBe(1);
    expect(lineCursorOffsetFromSource(paragraph, 4)).toBe(2);
    expect(lineCursorOffsetFromSource(paragraph, paragraph.raw.length)).toBe(9);

    const list = parseMarkdown('- item').lineBlocks[0];
    expect(lineCursorOffsetFromSource(list, 2)).toBe(0);
    expect(lineCursorOffsetFromSource(list, 4)).toBe(2);
  });

  it('groups other multi-line structures like code, quotes, and math', () => {
    const parsed = parseMarkdown([
      'before',
      '```ts',
      'const a = 1;',
      'const b = 2;',
      '```',
      '> first',
      '>',
      '> second',
      '$$',
      'x + y',
      '$$',
      'after',
    ].join('\n'));

    expect(parsed.displayBlocks.map((block) => [block.type, block.startLine, block.endLine])).toEqual([
      ['line', 1, 1],
      ['structured', 2, 5],
      ['structured', 6, 8],
      ['structured', 9, 11],
      ['line', 12, 12],
    ]);
    expect(parsed.navigableNodes.map((node) => node.kind)).toEqual([
      'pageTitle', 'paragraph', 'code', 'blockquote', 'math', 'paragraph',
    ]);
  });

  it('ends a bare URL at Japanese punctuation and links the email separately', () => {
    const nodes = parseInlineMarkdown(
      'URL https://example.com/path?q=markdown、メール test@example.com、末尾',
    );
    const links = nodes.filter((node) => node.type === 'link');
    expect(links.map((link) => link.url)).toEqual([
      'https://example.com/path?q=markdown',
      'mailto:test@example.com',
    ]);
  });

  it('keeps block-like list and indented lines visible in the source view', () => {
    expect(parseInlineMarkdown('## 4/22')).toMatchObject([
      { type: 'text', value: '## 4/22' },
    ]);
    expect(parseInlineMarkdown('\t本文の続き')).toMatchObject([
      { type: 'text', value: '\t本文の続き' },
    ]);
  });
});
