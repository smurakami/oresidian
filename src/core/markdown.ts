import type { PhrasingContent, Root, RootContent } from 'mdast';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import YAML from 'yaml';
import {
  bigWordBoundaries,
  simpleWordBoundaries,
  type NavigableNode,
  type TableStructureOperation,
} from './cursor';

export type MarkdownBlock = {
  id: string;
  node: RootContent;
};

export type ParsedMarkdown = {
  root: Root;
  blocks: MarkdownBlock[];
  lineBlocks: MarkdownLineBlock[];
  displayBlocks: MarkdownDisplayBlock[];
  navigableNodes: NavigableNode[];
  title: string;
  titleLine: number;
  titleDepth: number;
};

export const PAGE_TITLE_BLOCK_ID = 'page-title';

/** Readable form for a wiki link while source editing keeps the original text. */
export function displayWikiLinks(value: string) {
  return value.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_match, target: string, label?: string) => label ?? target);
}

export type MarkdownDisplayBlock =
  | { type: 'line'; id: string; startLine: number; endLine: number; line: MarkdownLineBlock }
  | { type: 'structured'; id: string; startLine: number; endLine: number; block: MarkdownBlock };

export type MarkdownLineKind =
  | 'blank'
  | 'frontmatterBoundary'
  | 'frontmatterProperty'
  | 'heading'
  | 'line'
  | 'list'
  | 'task'
  | 'blockquote'
  | 'tableRow'
  | 'tableDelimiter'
  | 'codeFence'
  | 'code'
  | 'mathFence'
  | 'math'
  | 'footnote'
  | 'image'
  | 'paragraph';

export type MarkdownLineBlock = {
  id: string;
  lineNumber: number;
  raw: string;
  kind: MarkdownLineKind;
  indent: number;
  /** Logical nesting level, independent of the raw Markdown column width. */
  indentLevel: number;
  /** Raw columns added to reach this level from its parent. */
  indentStep: number;
  blankRole?: 'paragraphGap' | 'layout';
  tableHeader?: boolean;
  tableColumns?: number;
};

const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter, ['yaml'])
  .use(remarkMath);

function isHorizontalRule(line: string) {
  return /^\s{0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line);
}

function isTableDelimiter(line: string) {
  const cells = line.trim().replace(/^\||\|$/g, '').split('|');
  return cells.length > 0 && cells.every((cell) => /^\s*:?-{3,}:?\s*$/.test(cell));
}

function fencedRangeStarts(lines: string[], fence: RegExp) {
  const starts = new Set<number>();
  let opening: number | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    if (!fence.test(lines[index].trim())) continue;
    if (opening === undefined) {
      opening = index;
    } else {
      starts.add(opening);
      opening = undefined;
    }
  }
  return starts;
}

/** Measure leading indentation using CommonMark's four-column tab stops. */
function indentationColumns(line: string) {
  let columns = 0;
  for (const character of line) {
    if (character === ' ') {
      columns += 1;
    } else if (character === '\t') {
      columns += 4 - (columns % 4);
    } else {
      break;
    }
  }
  return columns;
}

function listMarkerIndentWidth(block: MarkdownLineBlock) {
  const marker = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)/.exec(block.raw);
  if (!marker) return 2;
  const start = indentationColumns(marker[1]);
  let end = start + Array.from(marker[2]).length;
  for (const character of marker[3]) {
    end += character === '\t' ? 4 - (end % 4) : 1;
  }
  return Math.max(end - start, 1);
}

/** The Markdown column width required to nest below this list item. */
export function listChildIndentWidth(block: MarkdownLineBlock) {
  return block.kind === 'list' || block.kind === 'task'
    ? listMarkerIndentWidth(block)
    : 2;
}

export function splitTableRow(line: string) {
  const source = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let value = '';
  let escaped = false;
  let inCode = false;
  for (const character of source) {
    if (escaped) {
      value += character;
      escaped = false;
    } else if (character === '\\') {
      value += character;
      escaped = true;
    } else if (character === '`') {
      value += character;
      inCode = !inCode;
    } else if (character === '|' && !inCode) {
      cells.push(value.trim());
      value = '';
    } else {
      value += character;
    }
  }
  cells.push(value.trim());
  return cells;
}

function serializeTableRow(cells: string[]) {
  return `| ${cells.join(' | ')} |`;
}

function safeTableCellValue(value: string) {
  return value
    .replace(/\r?\n/g, '<br>')
    .replace(/(^|[^\\])\|/g, '$1\\|');
}

function tableLineIndices(lines: string[]) {
  return lines
    .map((line, index) => (/^\s*\|.*\|\s*$/.test(line) ? index : -1))
    .filter((index) => index >= 0);
}

function tableLineIndexForRow(lines: string[], row: number) {
  const indices = tableLineIndices(lines);
  return row === -2 ? indices[0] : row === -1 ? indices[1] : indices[row + 2];
}

export function tableCellSource(source: string, row: number, column: number) {
  const lines = source.split(/\r?\n/);
  const lineIndex = tableLineIndexForRow(lines, row);
  return splitTableRow(lines[lineIndex] ?? '')[column] ?? '';
}

export function replaceTableCellSource(
  source: string,
  row: number,
  column: number,
  value: string,
) {
  const lines = source.split(/\r?\n/);
  const lineIndex = tableLineIndexForRow(lines, row);
  if (lineIndex === undefined || !lines[lineIndex]) return source;
  const cells = splitTableRow(lines[lineIndex]);
  if (column < 0 || column >= cells.length) return source;
  const nextValue = value.trim();
  if (row === -1 && !/^:?-{3,}:?$/.test(nextValue)) return source;
  cells[column] = safeTableCellValue(row === -1 ? nextValue : value);
  lines[lineIndex] = serializeTableRow(cells);
  return lines.join('\n');
}

export type TableStructureResult = {
  source: string;
  target: { kind: 'block' } | { kind: 'cell'; row: number; column: number };
};

type FrontmatterRange = {
  key: string;
  start: number;
  end: number;
};

function frontmatterRanges(source: string) {
  const lines = source.split(/\r?\n/);
  const starts: Array<{ key: string; start: number }> = [];
  lines.forEach((line, index) => {
    if (index === 0 || index === lines.length - 1) return;
    const match = line.match(/^([^\s:#][^:]*):(?:\s|$)/);
    if (match) starts.push({ key: match[1], start: index });
  });
  return starts.map((entry, index): FrontmatterRange => ({
    ...entry,
    end: (starts[index + 1]?.start ?? lines.length - 1) - 1,
  }));
}

function parsedFrontmatter(source: string) {
  const lines = source.split(/\r?\n/);
  const yamlSource = lines[0]?.trim() === '---'
    ? lines.slice(1, lines.at(-1)?.trim() === '---' ? -1 : undefined).join('\n')
    : source;
  try {
    const parsed = YAML.parse(yamlSource);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

export type FrontmatterProperty = {
  key: string;
  value: unknown;
  displayValue: string;
  editValue: string;
};

export function frontmatterProperties(source: string): FrontmatterProperty[] {
  const parsed = parsedFrontmatter(source);
  return frontmatterRanges(source).map(({ key }) => {
    const value = parsed[key];
    return {
      key,
      value,
      displayValue: Array.isArray(value) ? value.join(', ') : String(value ?? ''),
      editValue: YAML.stringify(value, { collectionStyle: 'flow' }).trim(),
    };
  });
}

export function replaceFrontmatterCellSource(
  source: string,
  row: number,
  column: number,
  value: string,
) {
  const lines = source.split(/\r?\n/);
  const range = frontmatterRanges(source)[row];
  if (!range || (column !== 0 && column !== 1)) return source;
  if (column === 0) {
    const key = value.trim();
    if (!key || /[:\r\n]/.test(key)) return source;
    lines[range.start] = lines[range.start].replace(/^([^\s:#][^:]*):/, `${key}:`);
    return lines.join('\n');
  }

  const currentValue = parsedFrontmatter(source)[range.key];
  let parsedValue: unknown;
  try {
    parsedValue = YAML.parse(value);
  } catch {
    parsedValue = value;
  }
  if (parsedValue === undefined && value.trim()) parsedValue = value;
  if (Array.isArray(currentValue) && !Array.isArray(parsedValue)) {
    try {
      parsedValue = YAML.parse(`[${value}]`);
    } catch {
      parsedValue = value.split(',').map((part) => part.trim()).filter(Boolean);
    }
  }
  const replacement = YAML.stringify({ [range.key]: parsedValue }, { lineWidth: 0 })
    .trimEnd()
    .split(/\r?\n/);
  lines.splice(range.start, range.end - range.start + 1, ...replacement);
  return lines.join('\n');
}

export function applyFrontmatterStructureOperation(
  source: string,
  operation: TableStructureOperation,
  selectedRow: number,
  selectedColumn: number,
): TableStructureResult {
  const ranges = frontmatterRanges(source);
  const selected = Math.min(Math.max(selectedRow, 0), Math.max(ranges.length - 1, 0));
  if (operation === 'insertRowAbove' || operation === 'insertRowBelow') {
    const lines = source.split(/\r?\n/);
    const usedKeys = new Set(ranges.map(({ key }) => key));
    let suffix = 1;
    let key = 'property';
    while (usedKeys.has(key)) {
      suffix += 1;
      key = `property${suffix}`;
    }
    const insertAt = ranges.length === 0
      ? Math.max(lines.length - 1, 1)
      : operation === 'insertRowAbove'
        ? ranges[selected].start
        : ranges[selected].end + 1;
    lines.splice(insertAt, 0, `${key}:`);
    return {
      source: lines.join('\n'),
      target: {
        kind: 'cell',
        row: ranges.length === 0 || operation === 'insertRowAbove' ? selected : selected + 1,
        column: Math.min(Math.max(selectedColumn, 0), 1),
      },
    };
  }
  if (operation === 'deleteRow' && ranges.length > 0) {
    const lines = source.split(/\r?\n/);
    const range = ranges[selected];
    lines.splice(range.start, range.end - range.start + 1);
    const remaining = ranges.length - 1;
    return {
      source: lines.join('\n'),
      target: remaining === 0
        ? { kind: 'block' }
        : {
          kind: 'cell',
          row: Math.min(selected, remaining - 1),
          column: Math.min(Math.max(selectedColumn, 0), 1),
        },
    };
  }
  return {
    source,
    target: ranges.length === 0
      ? { kind: 'block' }
      : { kind: 'cell', row: selected, column: Math.min(Math.max(selectedColumn, 0), 1) },
  };
}

export function applyTableStructureOperation(
  source: string,
  operation: TableStructureOperation,
  selectedRow: number,
  selectedColumn: number,
): TableStructureResult {
  const sourceLines = source.split(/\r?\n/);
  const lineIndices = tableLineIndices(sourceLines);
  if (lineIndices.length < 2) return { source, target: { kind: 'block' } };
  const rows = lineIndices.map((index) => splitTableRow(sourceLines[index]));
  const columnCount = Math.max(rows[0]?.length ?? 0, 1);
  rows.forEach((row) => {
    while (row.length < columnCount) row.push('');
  });
  const serializeExistingRows = () => {
    const lines = [...sourceLines];
    rows.forEach((row, index) => {
      lines[lineIndices[index]] = serializeTableRow(row);
    });
    return lines.join('\n');
  };

  if (
    operation === 'insertColumnBefore' ||
    operation === 'insertColumnAfter' ||
    operation === 'insertColumnStart' ||
    operation === 'insertColumnEnd'
  ) {
    const selectedInsertAt = Math.min(Math.max(selectedColumn, 0), columnCount - 1);
    const insertAt = operation === 'insertColumnStart'
      ? 0
      : operation === 'insertColumnEnd'
        ? columnCount
        : selectedInsertAt + (operation === 'insertColumnAfter' ? 1 : 0);
    rows.forEach((row, index) => row.splice(insertAt, 0, index === 1 ? '---' : ''));
    return {
      source: serializeExistingRows(),
      target: { kind: 'cell', row: selectedRow, column: insertAt },
    };
  }

  if (operation === 'insertRowAbove' || operation === 'insertRowBelow') {
    const bodyLineIndices = lineIndices.slice(2);
    const selected = Math.min(Math.max(selectedRow, 0), Math.max(bodyLineIndices.length - 1, 0));
    const insertAt = selectedRow < 0 || bodyLineIndices.length === 0
      ? bodyLineIndices[0] ?? sourceLines.length
      : operation === 'insertRowAbove'
        ? bodyLineIndices[selected]
        : bodyLineIndices[selected] + 1;
    sourceLines.splice(
      insertAt,
      0,
      serializeTableRow(Array.from({ length: columnCount }, () => '')),
    );
    const targetRow = selectedRow < 0 || bodyLineIndices.length === 0
      ? 0
      : selected + (operation === 'insertRowBelow' ? 1 : 0);
    return {
      source: sourceLines.join('\n'),
      target: {
        kind: 'cell',
        row: targetRow,
        column: Math.min(selectedColumn, columnCount - 1),
      },
    };
  }

  if (operation === 'deleteRow') {
    if (selectedRow < 0) {
      return {
        source,
        target: {
          kind: 'cell',
          row: selectedRow,
          column: Math.min(Math.max(selectedColumn, 0), columnCount - 1),
        },
      };
    }
    const bodyLineIndices = lineIndices.slice(2);
    const deleteRow = Math.min(Math.max(selectedRow, 0), Math.max(bodyLineIndices.length - 1, 0));
    const deleteAt = bodyLineIndices[deleteRow];
    if (deleteAt !== undefined) sourceLines.splice(deleteAt, 1);
    const bodyRows = Math.max(bodyLineIndices.length - (deleteAt === undefined ? 0 : 1), 0);
    return {
      source: sourceLines.join('\n'),
      target: bodyRows === 0
        ? { kind: 'block' }
        : {
          kind: 'cell',
          row: Math.min(selectedRow, bodyRows - 1),
          column: Math.min(selectedColumn, columnCount - 1),
        },
    };
  }

  if (columnCount <= 1) {
    return {
      source,
      target: { kind: 'cell', row: selectedRow, column: 0 },
    };
  }
  rows.forEach((row) => row.splice(Math.min(selectedColumn, columnCount - 1), 1));
  return {
    source: serializeExistingRows(),
    target: {
      kind: 'cell',
      row: selectedRow,
      column: Math.min(selectedColumn, columnCount - 2),
    },
  };
}

/**
 * Classify already-split source rows.  Keeping this separate from the full
 * Markdown parser lets the editor update its Draft rows without first joining
 * the whole document back into a Markdown string.
 */
export function classifyMarkdownLines(
  sourceLines: Array<{ id: string; raw: string }>,
  options?: { preserveTrailingBlank?: boolean },
): MarkdownLineBlock[] {
  const lines = sourceLines.map((line) => line.raw);
  // Parsed Markdown historically omits a final empty source row. Draft
  // editing must retain it: Enter at the end of a line creates precisely that
  // row, and it needs a block for the insert cursor to enter.
  if (!options?.preserveTrailingBlank && lines.length > 1 && lines.at(-1) === '') lines.pop();
  // An unfinished fence is common while typing.  It must not claim every
  // following Draft row: that would turn the rest of the note into code until
  // the author eventually types its closing fence.  Only paired fences create
  // a multi-line region; an unmatched opener remains a visible fence row.
  const closedCodeFenceStarts = fencedRangeStarts(lines, /^```/);
  const closedMathFenceStarts = fencedRangeStarts(lines, /^\$\$$/);
  const startsFrontmatter = lines[0]?.trim() === '---';
  const hasClosedFrontmatter = startsFrontmatter && lines.slice(1).some((line) => line.trim() === '---');
  let inFrontmatter = hasClosedFrontmatter;
  let frontmatterClosed = false;
  let inCode = false;
  let inMath = false;

  const blocks = lines.map((raw, index): MarkdownLineBlock => {
    const trimmed = raw.trim();
    const leadingTrimmed = raw.trimStart();
    const indent = indentationColumns(raw);
    let kind: MarkdownLineKind;

    if (index === 0 && startsFrontmatter) {
      kind = 'frontmatterBoundary';
    } else if (inFrontmatter && !frontmatterClosed) {
      if (trimmed === '---') {
        kind = 'frontmatterBoundary';
        frontmatterClosed = true;
        inFrontmatter = false;
      } else {
        kind = trimmed === '' ? 'blank' : 'frontmatterProperty';
      }
    } else if (/^```/.test(trimmed)) {
      kind = 'codeFence';
      if (closedCodeFenceStarts.has(index)) inCode = true;
      else if (inCode) inCode = false;
    } else if (inCode) {
      kind = 'code';
    } else if (trimmed === '$$') {
      kind = 'mathFence';
      if (closedMathFenceStarts.has(index)) inMath = true;
      else if (inMath) inMath = false;
    } else if (inMath) {
      kind = 'math';
    } else if (raw === '') {
      kind = 'blank';
    } else if (trimmed === '') {
      // Spaces-only lines created by indenting are editable indented text,
      // while a truly empty source line remains the document's blank block.
      kind = 'paragraph';
    } else if (/^#{1,6}\s+/.test(leadingTrimmed)) {
      kind = 'heading';
    } else if (isHorizontalRule(trimmed)) {
      kind = 'line';
    } else if (/^[-*+]\s+\[[ xX]\]\s+/.test(leadingTrimmed)) {
      kind = 'task';
    } else if (/^([-*+]\s+|\d+[.)]\s+)/.test(leadingTrimmed)) {
      kind = 'list';
    } else if (/^>/.test(trimmed)) {
      kind = 'blockquote';
    } else if (isTableDelimiter(trimmed)) {
      kind = 'tableDelimiter';
    } else if (/^\|.*\|$/.test(trimmed)) {
      kind = 'tableRow';
    } else if (/^\[\^[^\]]+\]:/.test(trimmed)) {
      kind = 'footnote';
    } else if (/^!?\[\[.*\]\]$/.test(trimmed) || /^!\[[^\]]*\]\([^)]*\)$/.test(trimmed)) {
      kind = 'image';
    } else {
      kind = 'paragraph';
    }

    return {
      id: sourceLines[index]?.id ?? `line-${index + 1}`,
      lineNumber: index + 1,
      raw,
      kind,
      indent,
      indentLevel: 0,
      indentStep: 0,
    };
  });

  const classified = blocks.map((block, index) => {
    if (block.kind === 'blank') {
      return {
        ...block,
        blankRole: blocks[index - 1]?.kind === 'blank' ? 'layout' as const : 'paragraphGap' as const,
      };
    }
    if (block.kind !== 'tableRow') return block;
    const next = blocks[index + 1];
    return {
      ...block,
      tableHeader: next?.kind === 'tableDelimiter',
      tableColumns: splitTableRow(block.raw).length,
    };
  });

  return classified.map((block) => {
    if (block.kind === 'list' || block.kind === 'task') {
      // Visual nesting intentionally follows the stored indentation directly.
      // Markdown's exact continuation-column rules remain the author's choice.
      return {
        ...block,
        // A visual nesting level begins with a full two-space indent.  A
        // single leading space remains ordinary source whitespace.
        indentLevel: Math.floor(block.indent / 2),
        indentStep: block.indent > 0 ? 2 : 0,
      };
    }
    if (block.kind === 'paragraph') {
      return {
        ...block,
        // A visual nesting level begins with a full two-space indent.  A
        // single leading space remains ordinary source whitespace.
        indentLevel: Math.floor(block.indent / 2),
        indentStep: block.indent > 0 ? 2 : 0,
      };
    }
    return block;
  });
}

function classifyLines(content: string): MarkdownLineBlock[] {
  return classifyMarkdownLines(
    content.split(/\r?\n/).map((raw, index) => ({ id: `line-${index + 1}`, raw })),
  );
}

function normalizeBareAutolinks(value: string) {
  return value
    .split(/(`[^`]*`)/g)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment
        .replace(
          /(^|[^\]>(<])(https?:\/\/[^\s、。）」』】>]+)/g,
          (_match, prefix: string, url: string) => `${prefix}<${url}>`,
        )
        .replace(
          /(^|[^\w@>])(\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b)/gi,
          (_match, prefix: string, email: string) => `${prefix}<${email}>`,
        );
    })
    .join('');
}

function isStructuredNode(node: RootContent) {
  return [
    'yaml',
    'table',
    'code',
    'math',
    'blockquote',
    'footnoteDefinition',
    'html',
    'definition',
  ].includes(node.type);
}

function structuredKind(node: RootContent) {
  if (node.type === 'yaml') return 'frontmatter';
  if (node.type === 'footnoteDefinition') return 'footnote';
  return node.type;
}

function buildDisplayBlocks(
  blocks: MarkdownBlock[],
  lineBlocks: MarkdownLineBlock[],
): MarkdownDisplayBlock[] {
  const structuredByStart = new Map<number, MarkdownBlock>();
  for (const block of blocks) {
    if (isStructuredNode(block.node) && block.node.position) {
      // Oresidian treats leading whitespace on ordinary source lines as a
      // visual indent. Fenced blocks remain the unambiguous code syntax.
      if (
        (block.node.type === 'code' || block.node.type === 'math' || block.node.type === 'yaml') &&
        (
          lineBlocks[block.node.position.start.line - 1]?.kind !== (block.node.type === 'code'
            ? 'codeFence'
            : block.node.type === 'math' ? 'mathFence' : 'frontmatterBoundary') ||
          lineBlocks[block.node.position.end.line - 1]?.kind !== (block.node.type === 'code'
            ? 'codeFence'
            : block.node.type === 'math' ? 'mathFence' : 'frontmatterBoundary')
        )
      ) continue;
      structuredByStart.set(block.node.position.start.line, block);
    }
  }

  const display: MarkdownDisplayBlock[] = [];
  let lineNumber = 1;
  while (lineNumber <= lineBlocks.length) {
    const structured = structuredByStart.get(lineNumber);
    if (structured?.node.position) {
      let endLine = structured.node.position.end.line;
      let displayBlock = structured;
      // remark may include whitespace immediately following the closing YAML
      // fence in the node range. That whitespace is an ordinary source row in
      // Oresidian: title Enter must be able to create and edit it directly
      // after the properties block.
      if (structured.node.type === 'yaml') {
        const closingBoundary = lineBlocks.findIndex((line, index) => (
          index >= lineNumber && line.kind === 'frontmatterBoundary'
        ));
        if (closingBoundary >= 0) endLine = closingBoundary + 1;
      }
      if (structured.node.type === 'table') {
        let probeIndex = endLine;
        while (lineBlocks[probeIndex]?.kind === 'blank') probeIndex += 1;
        if (probeIndex > endLine && lineBlocks[probeIndex]?.kind === 'tableRow') {
          while (lineBlocks[probeIndex]?.kind === 'tableRow') probeIndex += 1;
          endLine = probeIndex;
          const normalizedSource = lineBlocks
            .slice(lineNumber - 1, endLine)
            .filter((line) => line.kind !== 'blank')
            .map((line) => line.raw)
            .join('\n');
          const extendedTable = parser.parse(normalizedSource).children.find(
            (node) => node.type === 'table',
          );
          if (extendedTable?.type === 'table') {
            displayBlock = { ...structured, node: extendedTable };
          }
        }
      }
      display.push({
        type: 'structured',
        id: `lines-${lineNumber}-${structured.node.type}`,
        startLine: lineNumber,
        endLine,
        block: displayBlock,
      });
      lineNumber = endLine + 1;
      continue;
    }

    const line = lineBlocks[lineNumber - 1];
    display.push({
      type: 'line',
      id: line.id,
      startLine: lineNumber,
      endLine: lineNumber,
      line,
    });
    lineNumber += 1;
  }
  return display;
}

export function parseInlineMarkdown(value: string): PhrasingContent[] {
  const inlineRoot = parser.parse(normalizeBareAutolinks(value));
  const paragraph = inlineRoot.children.find((node) => node.type === 'paragraph');
  // Some valid Markdown constructs (for example a heading nested in a list,
  // or an indented continuation line) parse as a block rather than a
  // paragraph. They still need to remain visible in our source-line view.
  return paragraph?.type === 'paragraph'
    ? paragraph.children
    : value.length > 0
      ? [{ type: 'text', value }]
      : [];
}

function wikiTextValue(value: string) {
  return value
    .replace(/%%.*?%%/g, '')
    .replace(/!\[\[[^\]]+\]\]/g, '')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_match, target: string, label?: string) =>
      label ?? target);
}

function phrasingText(nodes: PhrasingContent[]): string {
  return nodes.map((node) => {
    switch (node.type) {
      case 'text':
        return wikiTextValue(node.value);
      case 'inlineCode':
      case 'inlineMath':
      case 'html':
        return node.value;
      case 'strong':
      case 'emphasis':
      case 'delete':
      case 'link':
        return phrasingText(node.children);
      case 'footnoteReference':
        return `[${node.label ?? node.identifier}]`;
      case 'break':
      case 'image':
        return '';
      default:
        return '';
    }
  }).join('');
}

function visualParagraphIndentPrefixLength(block: MarkdownLineBlock) {
  const targetColumns = block.indentLevel * 2;
  let columns = 0;
  let index = 0;
  while (index < block.raw.length && columns < targetColumns) {
    const character = block.raw[index];
    if (character !== ' ' && character !== '\t') break;
    const width = character === '\t' ? 4 - (columns % 4) : 1;
    if (columns + width > targetColumns) break;
    columns += width;
    index += 1;
  }
  return index;
}

function editableContentBounds(block: MarkdownLineBlock) {
  const patterns = block.kind === 'heading'
    ? [/^(\s*#{1,6}\s+)/]
    : block.kind === 'task'
      ? [/^(\s*[-*+]\s+\[[ xX]\]\s+)/]
      : block.kind === 'list'
        ? [/^(\s*(?:[-*+]|\d+[.)])\s+)/]
        : block.kind === 'blockquote'
          ? [/^(\s*>+\s?)/]
        : block.kind === 'footnote'
          ? [/^(\s*\[\^[^\]]+\]:\s*)/]
          : [];
  const prefix = block.kind === 'paragraph'
    ? visualParagraphIndentPrefixLength(block)
    : patterns[0]?.exec(block.raw)?.[0].length ?? 0;
  return { start: prefix, end: block.raw.length };
}

/**
 * Returns the structural prefix which must not be modified while editing a
 * list/task line (indentation, marker and the separating whitespace).
 */
export function lineEditablePrefix(block: MarkdownLineBlock) {
  const bounds = editableContentBounds(block);
  return block.kind === 'heading' || block.kind === 'list' || block.kind === 'task' || block.kind === 'paragraph'
    ? block.raw.slice(0, bounds.start)
    : '';
}

/** Text presented to the insert editor for a line block. */
export function lineEditableText(block: MarkdownLineBlock) {
  const prefix = lineEditablePrefix(block);
  return prefix ? block.raw.slice(prefix.length) : block.raw;
}

/** Reattach a preserved list/task prefix after editing its text. */
export function composeLineEditableText(block: MarkdownLineBlock, value: string) {
  return `${lineEditablePrefix(block)}${value}`;
}

/**
 * Source prefix for a new line inserted below this block. Ordered-list markers
 * advance while every other structural prefix is preserved verbatim.
 */
export function nextLinePrefix(block: MarkdownLineBlock) {
  // A heading is a one-line structural marker. Enter below it begins an
  // ordinary paragraph, while list/task prefixes deliberately continue.
  if (block.kind === 'heading') return '';
  if (block.kind === 'list') {
    const ordered = /^([ \t]*)(\d+)([.)])([ \t]+)/.exec(block.raw);
    if (ordered) {
      return `${ordered[1]}${Number(ordered[2]) + 1}${ordered[3]}${ordered[4]}`;
    }
  }
  return lineEditablePrefix(block);
}

export function lineCursorText(block: MarkdownLineBlock) {
  if (block.kind === 'blank') return '';
  if (
    block.kind === 'image' ||
    block.kind === 'line' ||
    block.kind === 'tableDelimiter' ||
    block.kind === 'codeFence' ||
    block.kind === 'mathFence'
  ) return '';
  const bounds = editableContentBounds(block);
  return phrasingText(parseInlineMarkdown(block.raw.slice(bounds.start, bounds.end)));
}

/** Wiki-link destinations and their ranges in the text used by the logical cursor. */
export function lineWikiLinks(block: MarkdownLineBlock) {
  const bounds = editableContentBounds(block);
  const source = block.raw.slice(bounds.start, bounds.end);
  const links: Array<{ start: number; end: number; path: string; kind: 'note' | 'external' | 'media' }> = [];
  const pattern = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|(?<!!)(?:\[([^\]]+)\])\(([^\s)]+)(?:\s+[^)]*)?\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    // Markdown parsing trims trailing whitespace from an isolated fragment.
    // A sentinel keeps it in the inline text, so this range stays aligned with
    // the cursor text of the complete line.
    const before = Array.from(
      phrasingText(parseInlineMarkdown(`${source.slice(0, match.index)}\uFFFC`)),
    ).length - 1;
    const wiki = match[1] !== undefined;
    const label = wiki ? (match[2] ?? match[1]) : match[3];
    const path = wiki ? match[1] : match[4];
    if (!label || !path) continue;
    links.push({
      start: before,
      end: before + Array.from(label).length,
      path,
      kind: wiki ? 'note' : /^https?:\/\//i.test(path) ? 'external' : 'media',
    });
  }
  return links;
}

export function lineCursorOffsetFromSource(
  block: MarkdownLineBlock,
  sourceOffset: number,
) {
  const visibleCharacters = Array.from(lineCursorText(block));
  if (visibleCharacters.length === 0) return 0;
  const bounds = editableContentBounds(block);
  const caret = Math.min(Math.max(sourceOffset, bounds.start), block.raw.length);
  let searchFrom = bounds.start;
  let lastMatchedCharacter = 0;

  for (let index = 0; index < visibleCharacters.length; index += 1) {
    const character = visibleCharacters[index];
    const sourceIndex = block.raw.indexOf(character, searchFrom);
    if (sourceIndex === -1) continue;
    const characterEnd = sourceIndex + character.length;
    if (caret <= sourceIndex || caret < characterEnd) return index;
    lastMatchedCharacter = index;
    searchFrom = characterEnd;
  }

  return lastMatchedCharacter;
}

export function lineInsertionOffset(
  block: MarkdownLineBlock,
  characterOffset: number,
  placement: 'beforeCursor' | 'afterCursor' | 'blockStart' | 'blockEnd',
) {
  const bounds = editableContentBounds(block);
  if (placement === 'blockStart') return bounds.start;
  if (placement === 'blockEnd') return bounds.end;

  const visibleCharacters = Array.from(lineCursorText(block));
  if (visibleCharacters.length === 0) return bounds.start;
  const selectedIndex = Math.min(Math.max(characterOffset, 0), visibleCharacters.length - 1);
  const source = block.raw.slice(bounds.start, bounds.end);
  const sourceCharacters = Array.from(source);
  let sourceIndex = 0;
  let matchedSourceIndex = 0;
  for (let visibleIndex = 0; visibleIndex <= selectedIndex; visibleIndex += 1) {
    const match = sourceCharacters.indexOf(visibleCharacters[visibleIndex], sourceIndex);
    if (match === -1) {
      matchedSourceIndex = Math.min(selectedIndex, sourceCharacters.length);
      break;
    }
    matchedSourceIndex = match;
    sourceIndex = match + 1;
  }
  const before = sourceCharacters.slice(0, matchedSourceIndex).join('').length;
  const selectedLength = sourceCharacters[matchedSourceIndex]?.length ?? 0;
  return bounds.start + before + (placement === 'afterCursor' ? selectedLength : 0);
}

export function replaceMarkdownLines(
  content: string,
  startLine: number,
  endLine: number,
  replacement: string,
) {
  if (startLine < 1 || endLine < startLine) {
    throw new Error('Invalid Markdown line range.');
  }
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  const replacementLines = replacement.split(/\r?\n/);
  lines.splice(startLine - 1, endLine - startLine + 1, ...replacementLines);
  return lines.join(eol);
}

export function parseMarkdown(content: string, titleOverride?: string): ParsedMarkdown {
  const root = parser.parse(content);
  const allBlocks = root.children.map((node, index) => ({
    id: `${node.type}-${node.position?.start.line ?? index + 1}-${index}`,
    node,
  }));
  const blocks = allBlocks.filter((block) => block.node.type !== 'yaml');
  const lineBlocks = classifyLines(content);
  const displayBlocks = buildDisplayBlocks(allBlocks, lineBlocks);
  const firstHeading = root.children.find((node) => node.type === 'heading');
  const titleLine = firstHeading?.position?.start.line ?? 1;
  const lineNavigableNodes = displayBlocks.map((display) => {
    if (display.type === 'line') {
      const supportsCursor = ![
        'image', 'line', 'tableRow', 'tableDelimiter', 'codeFence', 'code',
        'mathFence', 'math', 'frontmatterBoundary', 'frontmatterProperty',
      ].includes(display.line.kind);
      const cursorText = supportsCursor ? lineCursorText(display.line) : undefined;
      const linkTargets = supportsCursor ? lineWikiLinks(display.line) : undefined;
      const words = cursorText === undefined ? undefined : simpleWordBoundaries(cursorText);
      const WORDS = cursorText === undefined ? undefined : bigWordBoundaries(cursorText);
      return {
        id: display.id,
        kind: display.line.kind,
        startLine: display.startLine,
        endLine: display.endLine,
        editable: true,
        cursorLength: cursorText === undefined ? undefined : Array.from(cursorText).length,
        cursorText,
        linkTargets: linkTargets?.length ? linkTargets : undefined,
        wordStarts: words?.starts,
        wordEnds: words?.ends,
        bigWordStarts: WORDS?.starts,
        bigWordEnds: WORDS?.ends,
      };
    }
    const node = display.block.node;
    const table = node.type === 'table' ? node : null;
    const frontmatter = node.type === 'yaml' ? node : null;
    const codeLanguage = node.type === 'code' ? node.lang?.toLowerCase() : undefined;
    const dataview = codeLanguage === 'dataview';
    const dataviewjs = codeLanguage === 'dataviewjs';
    return {
      id: display.id,
      kind: dataview ? 'dataview' : dataviewjs ? 'dataviewjs' : structuredKind(node),
      startLine: display.startLine,
      endLine: display.endLine,
      editable: true,
      tableDimensions: table
        ? {
          rows: Math.max(0, table.children.length - 1),
          columns: table.children[0]?.children.length ?? 0,
        }
        : frontmatter
          ? {
            rows: Object.keys(parsedFrontmatter(`---\n${frontmatter.value}\n---`)).length,
            columns: 2,
          }
        : undefined,
      tableHeader: table ? true : frontmatter ? false : undefined,
      cellEditable: dataview ? false : undefined,
    };
  });
  const headingTitle = firstHeading?.type === 'heading'
    ? firstHeading.children
      .filter((child) => child.type === 'text' || child.type === 'inlineCode')
      .map((child) => child.value)
      .join('')
    : 'Untitled';
  const title = titleOverride ?? headingTitle;
  const titleDepth = 1;
  const titleWords = simpleWordBoundaries(title);
  const titleWORDS = bigWordBoundaries(title);
  const titleNode: NavigableNode = {
    id: PAGE_TITLE_BLOCK_ID,
    kind: 'pageTitle',
    editable: true,
    cursorLength: Array.from(title).length,
    cursorText: title,
    wordStarts: titleWords.starts,
    wordEnds: titleWords.ends,
    bigWordStarts: titleWORDS.starts,
    bigWordEnds: titleWORDS.ends,
  };

  return {
    root,
    blocks,
    lineBlocks,
    displayBlocks,
    navigableNodes: [titleNode, ...lineNavigableNodes],
    title,
    titleLine,
    titleDepth,
  };
}
