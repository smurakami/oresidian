import {
  PAGE_TITLE_BLOCK_ID,
  classifyMarkdownLines,
  lineCursorText,
  lineWikiLinks,
  parseMarkdown,
  type MarkdownDisplayBlock,
  type MarkdownLineBlock,
  type ParsedMarkdown,
} from './markdown';
import { bigWordBoundaries, simpleWordBoundaries, type NavigableNode } from './cursor';

export type DraftBlock = {
  /** Stable across edits to preceding and following lines. */
  id: string;
  source: string;
};

/** The editable, in-memory source of truth for an open note. */
export type DraftDocument = {
  notePath: string;
  blocks: DraftBlock[];
  /**
   * UI data derived directly from blocks. It is built once on load and then
   * patched locally, rather than reparsing a serialized Markdown document for
   * every keystroke or line split.
   */
  document: ParsedMarkdown;
  eol: '\n' | '\r\n';
  baseRevision: string;
  version: number;
  savedVersion: number;
};

let nextDraftBlockId = 0;
function newBlock(source: string): DraftBlock {
  nextDraftBlockId += 1;
  return { id: `draft-line-${nextDraftBlockId}`, source };
}

export function draftMarkdown(draft: DraftDocument) {
  return draft.blocks.map((block) => block.source).join(draft.eol);
}

function withDraftLineIds(parsed: ParsedMarkdown, blocks: DraftBlock[]): ParsedMarkdown {
  const lineBlocks = parsed.lineBlocks.map((line, index) => ({
    ...line,
    id: blocks[index]?.id ?? line.id,
  }));
  const byLine = new Map(lineBlocks.map((line) => [line.lineNumber, line]));
  const structuredIds = new Set(
    parsed.displayBlocks
      .filter((display) => display.type === 'structured')
      .map((display) => display.id),
  );
  const displayBlocks = parsed.displayBlocks.map((display): MarkdownDisplayBlock => display.type === 'line'
    ? { ...display, id: byLine.get(display.startLine)?.id ?? display.id, line: byLine.get(display.startLine) ?? display.line }
    : display);
  const navigableNodes = parsed.navigableNodes.map((node) => {
    // Structured displays own a multi-line boundary ID. Replacing it with
    // the first Draft line's ID disconnects the rendered table/property/code
    // block from its navigable node, so Enter and cell highlighting can no
    // longer find their target. Only ordinary line nodes receive Draft IDs.
    if (structuredIds.has(node.id)) return node;
    const line = node.startLine === undefined ? undefined : byLine.get(node.startLine);
    return line ? { ...node, id: line.id } : node;
  });
  return { ...parsed, lineBlocks, displayBlocks, navigableNodes };
}

function isStructured(display: MarkdownDisplayBlock) {
  return display.type === 'structured';
}

function lineNode(line: MarkdownLineBlock): NavigableNode {
  const supportsCursor = ![
    'image', 'line', 'tableRow', 'tableDelimiter', 'codeFence', 'code',
    'mathFence', 'math', 'frontmatterBoundary', 'frontmatterProperty',
  ].includes(line.kind);
  const cursorText = supportsCursor ? lineCursorText(line) : undefined;
  const linkTargets = supportsCursor ? lineWikiLinks(line) : undefined;
  const words = cursorText === undefined ? undefined : simpleWordBoundaries(cursorText);
  const WORDS = cursorText === undefined ? undefined : bigWordBoundaries(cursorText);
  return {
    id: line.id,
    kind: line.kind,
    startLine: line.lineNumber,
    endLine: line.lineNumber,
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

function titleNode(title: string): NavigableNode {
  const words = simpleWordBoundaries(title);
  const WORDS = bigWordBoundaries(title);
  return {
    id: PAGE_TITLE_BLOCK_ID,
    kind: 'pageTitle',
    editable: true,
    cursorLength: Array.from(title).length,
    cursorText: title,
    wordStarts: words.starts,
    wordEnds: words.ends,
    bigWordStarts: WORDS.starts,
    bigWordEnds: WORDS.ends,
  };
}

function pairedFenceStartIds(lines: MarkdownLineBlock[], fence: RegExp) {
  const starts = new Set<string>();
  let opening: MarkdownLineBlock | undefined;
  for (const line of lines) {
    if (!fence.test(line.raw.trim())) continue;
    if (!opening) {
      opening = line;
    } else {
      starts.add(opening.id);
      opening = undefined;
    }
  }
  return starts;
}

function tableStartIds(lines: MarkdownLineBlock[]) {
  const starts = new Set<string>();
  for (let index = 0; index < lines.length - 1; index += 1) {
    if (lines[index].kind === 'tableRow' && lines[index + 1].kind === 'tableDelimiter') {
      starts.add(lines[index].id);
    }
  }
  return starts;
}

function hasNewStructure(previous: MarkdownLineBlock[], next: MarkdownLineBlock[]) {
  const comparisons: Array<[Set<string>, Set<string>]> = [
    [pairedFenceStartIds(previous, /^```/), pairedFenceStartIds(next, /^```/)],
    [pairedFenceStartIds(previous, /^\$\$$/), pairedFenceStartIds(next, /^\$\$$/)],
    [tableStartIds(previous), tableStartIds(next)],
  ];
  const hasClosedFrontmatter = (lines: MarkdownLineBlock[]) =>
    lines[0]?.kind === 'frontmatterBoundary' &&
    lines.slice(1).some((line) => line.kind === 'frontmatterBoundary');
  if (!hasClosedFrontmatter(previous) && hasClosedFrontmatter(next)) return true;
  return comparisons.some(([before, after]) => [...after].some((id) => !before.has(id)));
}

/**
 * Rebuild the lightweight line presentation from Draft rows. Structured
 * displays are retained by their stable boundary IDs, so inserting an ordinary
 * line before an image/table/code block does not reparse or remount it.
 */
function patchDocument(
  previous: ParsedMarkdown,
  blocks: DraftBlock[],
  changedStartLine: number,
  changedEndLine: number,
): ParsedMarkdown | undefined {
  const previousLines = previous.lineBlocks;
  const changedIds = new Set(previousLines
    .slice(changedStartLine - 1, changedEndLine)
    .map((line) => line.id));
  // An edit inside a structured region changes its AST. Leave that uncommon
  // path to the full parser; ordinary typing and Enter operate entirely on the
  // Draft array path below.
  if (previous.displayBlocks.some((display) => isStructured(display) && previousLines
    .slice(display.startLine - 1, display.endLine)
    .some((line) => changedIds.has(line.id)))) return undefined;

  const lineBlocks = classifyMarkdownLines(
    blocks.map((block) => ({ id: block.id, raw: block.source })),
    { preserveTrailingBlank: true },
  );
  // Ordinary typing and Enter stay on the Draft-only path.  A newly completed
  // multi-line construct is exceptional: its AST and navigation scope must be
  // built once, after which edits inside it already take the parser fallback.
  if (hasNewStructure(previousLines, lineBlocks)) return undefined;
  const newLineById = new Map(lineBlocks.map((line) => [line.id, line]));
  const structuredByStart = new Map<number, MarkdownDisplayBlock>();
  for (const display of previous.displayBlocks) {
    if (!isStructured(display)) continue;
    const oldStart = previousLines[display.startLine - 1];
    const oldEnd = previousLines[display.endLine - 1];
    const start = oldStart && newLineById.get(oldStart.id);
    const end = oldEnd && newLineById.get(oldEnd.id);
    if (!start || !end) return undefined;
    structuredByStart.set(start.lineNumber, {
      ...display,
      startLine: start.lineNumber,
      endLine: end.lineNumber,
    });
  }

  const displayBlocks: MarkdownDisplayBlock[] = [];
  for (let lineNumber = 1; lineNumber <= lineBlocks.length;) {
    const structured = structuredByStart.get(lineNumber);
    if (structured) {
      displayBlocks.push(structured);
      lineNumber = structured.endLine + 1;
      continue;
    }
    const line = lineBlocks[lineNumber - 1];
    displayBlocks.push({ type: 'line', id: line.id, startLine: lineNumber, endLine: lineNumber, line });
    lineNumber += 1;
  }
  const structuredNodes = new Map(previous.navigableNodes.map((node) => [node.id, node]));
  const navigableNodes = displayBlocks.map((display) => display.type === 'line'
    ? lineNode(display.line)
    : {
      ...structuredNodes.get(display.id),
      id: display.id,
      startLine: display.startLine,
      endLine: display.endLine,
    } as NavigableNode);
  return {
    ...previous,
    lineBlocks,
    displayBlocks,
    navigableNodes: [titleNode(previous.title), ...navigableNodes],
  };
}

function createParsedDraft(blocks: DraftBlock[], title?: string) {
  return withDraftLineIds(parseMarkdown(blocks.map((block) => block.source).join('\n'), title), blocks);
}

export function createDraftDocument(note: { path: string; content: string; revision: string }): DraftDocument {
  const eol = note.content.includes('\r\n') ? '\r\n' : '\n';
  const blocks = note.content.split(/\r?\n/).map(newBlock);
  return {
    notePath: note.path,
    blocks,
    document: createParsedDraft(blocks),
    eol,
    baseRevision: note.revision,
    version: 0,
    savedVersion: 0,
  };
}

/** Replace a line range while retaining IDs for unchanged source lines. */
export function replaceDraftLines(
  draft: DraftDocument,
  startLine: number,
  endLine: number,
  replacement: string,
): DraftDocument {
  const replacementLines = replacement.split(/\r?\n/);
  const replaced = draft.blocks.slice(startLine - 1, endLine);
  const unused = [...replaced];
  const replacementBlocks = replacementLines.map((source) => {
    const matched = unused.findIndex((block) => block.source === source);
    if (matched < 0) return newBlock(source);
    return unused.splice(matched, 1)[0];
  });
  if (replaced[0] && replacementBlocks[0] && replacementBlocks[0].id !== replaced[0].id) {
    // The active editor belongs to the leading source row. On a split at
    // column zero the old source text is the *second* replacement row, but
    // reusing its ID there makes React move the transition placeholder onto
    // that row. Keep the original ID above the boundary and give the lower
    // row a fresh identity instead.
    const reusedLeadIndex = replacementBlocks.findIndex((block) => block.id === replaced[0].id);
    if (reusedLeadIndex >= 0) {
      replacementBlocks[reusedLeadIndex] = newBlock(replacementBlocks[reusedLeadIndex].source);
    }
    replacementBlocks[0] = { ...replaced[0], source: replacementBlocks[0].source };
  }
  const blocks = [...draft.blocks];
  blocks.splice(startLine - 1, endLine - startLine + 1, ...replacementBlocks);
  const document = patchDocument(draft.document, blocks, startLine, endLine)
    // A structural source edit is intentionally the only editing fallback.
    // It is never used for ordinary line splits or joins.
    ?? createParsedDraft(blocks);
  return { ...draft, blocks, document, version: draft.version + 1 };
}

export function replaceDraftContent(draft: DraftDocument, content: string): DraftDocument {
  if (content === draftMarkdown(draft)) return draft;
  return replaceDraftLines(draft, 1, draft.blocks.length, content);
}

export function deleteDraftLines(draft: DraftDocument, startLine: number, endLine: number): DraftDocument {
  const blocks = [...draft.blocks];
  blocks.splice(startLine - 1, endLine - startLine + 1);
  const nextBlocks = blocks.length ? blocks : [newBlock('')];
  const document = patchDocument(draft.document, nextBlocks, startLine, endLine)
    ?? createParsedDraft(nextBlocks);
  return { ...draft, blocks: nextBlocks, document, version: draft.version + 1 };
}

export function markDraftSaved(draft: DraftDocument, revision: string, savedVersion: number): DraftDocument {
  return { ...draft, baseRevision: revision, savedVersion: Math.max(draft.savedVersion, savedVersion) };
}

/** The current UI document. This does not serialize or parse Markdown. */
export function parseDraftDocument(draft: DraftDocument, titleOverride?: string): ParsedMarkdown {
  if (!titleOverride || titleOverride === draft.document.title) return draft.document;
  return {
    ...draft.document,
    title: titleOverride,
    navigableNodes: [titleNode(titleOverride), ...draft.document.navigableNodes.slice(1)],
  };
}
