import {
  createElement,
  memo,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { MarkdownDisplayBlock, MarkdownLineBlock, ParsedMarkdown } from '../../core/markdown';
import {
  PAGE_TITLE_BLOCK_ID,
  applyFrontmatterStructureOperation,
  applyTableStructureOperation,
  composeLineEditableText,
  displayWikiLinks,
  lineCursorText,
  lineCursorOffsetFromSource,
  lineEditablePrefix,
  lineEditableText,
  lineInsertionOffset,
  nextLinePrefix,
  parseInlineMarkdown,
  replaceFrontmatterCellSource,
  replaceTableCellSource,
  splitTableRow,
} from '../../core/markdown';
import { useCursorStore } from '../../stores/cursorStore';
import type { PendingDocumentEdit, VimRegister } from '../../stores/cursorStore';
import { useLogicalFocus } from '../cursor/useLogicalFocus';
import { EditorSurface, type EditorCursorSnapshot } from '../editor/EditorSurface';
import { canUseVaultIpc, errorMessage, importMedia, queryDataview, type TableQueryResult } from '../../ipc/vault';
import type { SaveState } from './InitialDocument';
import { BlockContentView, FrontmatterCard, InlineNodes } from './SourceDocumentView';

type SaveSourceRange = (
  startLine: number,
  endLine: number,
  replacement: string,
) => Promise<boolean>;

type DeleteSourceRange = (startLine: number, endLine: number) => Promise<boolean>;
type RenameTitle = (title: string) => Promise<boolean>;
const noPrecedingLineBlocks: MarkdownLineBlock[] = [];

function VimCharacterCursor({
  contentRef,
  characterOffset,
}: {
  contentRef: RefObject<HTMLDivElement | null>;
  characterOffset: number;
}) {
  const [geometry, setGeometry] = useState({ left: 0, top: 0, width: 7, height: 20 });

  useLayoutEffect(() => {
    const content = contentRef.current;
    const block = content?.closest('[data-cursor="true"]');
    if (!content || !block) return undefined;

    const update = () => {
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => node.parentElement?.closest('.blank-line-marker, .line-list-marker, .line-indent-marker')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
      });
      let remaining = characterOffset;
      let textNode = walker.nextNode() as Text | null;
      let characterRect: DOMRect | undefined;
      while (textNode) {
        const characters = Array.from(textNode.data);
        if (remaining < characters.length) {
          const start = characters.slice(0, remaining).join('').length;
          const range = document.createRange();
          range.setStart(textNode, start);
          range.setEnd(textNode, start + characters[remaining].length);
          characterRect = range.getBoundingClientRect();
          break;
        }
        remaining -= characters.length;
        textNode = walker.nextNode() as Text | null;
      }

      const blockRect = block.getBoundingClientRect();
      const contentRect = content.getBoundingClientRect();
      const rect = characterRect && characterRect.height > 0 ? characterRect : contentRect;
      setGeometry({
        left: rect.left - blockRect.left,
        top: rect.top - blockRect.top,
        width: characterRect && characterRect.width > 0 ? characterRect.width : 7,
        height: characterRect && characterRect.height > 0 ? characterRect.height : 20,
      });
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(content);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [characterOffset, contentRef]);

  return <span className="vim-character-cursor" style={geometry} aria-hidden="true" />;
}

function selectableTextNodes(content: HTMLElement) {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.parentElement?.closest('.blank-line-marker, .line-list-marker, .line-indent-marker')
      ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT,
  });
  let node = walker.nextNode() as Text | null;
  while (node) {
    nodes.push(node);
    node = walker.nextNode() as Text | null;
  }
  return nodes;
}

function offsetFromDomPoint(content: HTMLElement, target: Node, utf16Offset: number) {
  let offset = 0;
  for (const node of selectableTextNodes(content)) {
    if (node === target) {
      return offset + Array.from(node.data.slice(0, utf16Offset)).length;
    }
    offset += Array.from(node.data).length;
  }
  return undefined;
}

function nearestCharacterOffset(content: HTMLElement, clientX: number, clientY: number) {
  const position = document.caretPositionFromPoint?.(clientX, clientY);
  if (position && content.contains(position.offsetNode)) {
    const offset = offsetFromDomPoint(content, position.offsetNode, position.offset);
    if (offset !== undefined) return offset;
  }

  const legacyDocument = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const caretRange = legacyDocument.caretRangeFromPoint?.(clientX, clientY);
  if (caretRange && content.contains(caretRange.startContainer)) {
    const offset = offsetFromDomPoint(
      content,
      caretRange.startContainer,
      caretRange.startOffset,
    );
    if (offset !== undefined) return offset;
  }

  let closestOffset = 0;
  let closestDistance = Number.POSITIVE_INFINITY;
  let accumulatedOffset = 0;
  for (const node of selectableTextNodes(content)) {
    const characters = Array.from(node.data);
    let utf16Offset = 0;
    characters.forEach((character, index) => {
      const range = document.createRange();
      range.setStart(node, utf16Offset);
      range.setEnd(node, utf16Offset + character.length);
      const rect = range.getBoundingClientRect();
      const horizontalDistance = clientX < rect.left
        ? rect.left - clientX
        : clientX > rect.right
          ? clientX - rect.right
          : 0;
      const verticalDistance = clientY < rect.top
        ? rect.top - clientY
        : clientY > rect.bottom
          ? clientY - rect.bottom
          : 0;
      const distance = horizontalDistance ** 2 + verticalDistance ** 2;
      if (distance < closestDistance) {
        closestDistance = distance;
        closestOffset = accumulatedOffset + index;
      }
      utf16Offset += character.length;
    });
    accumulatedOffset += characters.length;
  }
  return closestOffset;
}

function VimVisualSelection({
  contentRef,
  start,
  end,
}: {
  contentRef: RefObject<HTMLDivElement | null>;
  start: number;
  end: number;
}) {
  const [geometry, setGeometry] = useState({ left: 0, top: 0, width: 0, height: 0 });
  useLayoutEffect(() => {
    const content = contentRef.current;
    const block = content?.closest<HTMLElement>('.document-block, .page-title-block');
    if (!content || !block) return undefined;
    const update = () => {
      const nodes = selectableTextNodes(content);
      const locate = (requested: number, after: boolean) => {
        let remaining = requested;
        for (const node of nodes) {
          const characters = Array.from(node.data);
          if (remaining < characters.length) {
            const utf16 = characters.slice(0, remaining + (after ? 1 : 0)).join('').length;
            return { node, offset: utf16 };
          }
          remaining -= characters.length;
        }
        const node = nodes.at(-1);
        return node ? { node, offset: node.data.length } : undefined;
      };
      const from = locate(Math.min(start, end), false);
      const to = locate(Math.max(start, end), true);
      if (!from || !to) return;
      const range = document.createRange();
      range.setStart(from.node, from.offset);
      range.setEnd(to.node, to.offset);
      const rect = range.getBoundingClientRect();
      const blockRect = block.getBoundingClientRect();
      setGeometry({
        left: rect.left - blockRect.left,
        top: rect.top - blockRect.top,
        width: rect.width,
        height: rect.height,
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(content);
    return () => observer.disconnect();
  }, [contentRef, end, start]);
  return <span className="vim-visual-selection" style={geometry} aria-hidden="true" />;
}

type VisualBlockState = {
  selected: boolean;
  characterRange?: { start: number; end: number };
};

function visualBlockState(
  blockId: string,
  mode: 'normal' | 'insert' | 'visual',
  selection: ReturnType<typeof useCursorStore.getState>['selection'],
  navigableNodes: ParsedMarkdown['navigableNodes'],
): VisualBlockState {
  if (mode !== 'visual' || !selection) {
    return { selected: false, characterRange: undefined };
  }
  const anchorId = selection.anchor.target.blockId;
  const headId = selection.head.target.blockId;
  const anchorIndex = navigableNodes.findIndex((node) => node.id === anchorId);
  const headIndex = navigableNodes.findIndex((node) => node.id === headId);
  const currentIndex = navigableNodes.findIndex((node) => node.id === blockId);
  const selected = currentIndex >= Math.min(anchorIndex, headIndex) &&
    currentIndex <= Math.max(anchorIndex, headIndex);
  const characterRange =
    selection.shape === 'character' &&
    anchorId === blockId &&
    headId === blockId &&
    selection.anchor.target.kind === 'block' &&
    selection.head.target.kind === 'block'
      ? {
        start: selection.anchor.characterOffset ?? 0,
        end: selection.head.characterOffset ?? 0,
      }
      : undefined;
  return { selected, characterRange };
}

function useVisualBlock(blockId: string) {
  const mode = useCursorStore((state) => state.mode);
  const selection = useCursorStore((state) => state.selection);
  const navigableNodes = useCursorStore((state) => state.navigableNodes);

  return useMemo(
    () => visualBlockState(blockId, mode, selection, navigableNodes),
    [blockId, mode, navigableNodes, selection],
  );
}

function useNormalContentHeight(editing: boolean) {
  const contentRef = useRef<HTMLDivElement>(null);
  const normalHeightRef = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (editing || !content) return undefined;
    const update = () => {
      normalHeightRef.current = content.getBoundingClientRect().height;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(content);
    return () => observer.disconnect();
  }, [editing]);

  return { contentRef, normalHeightRef };
}

type LineSourceDocumentViewProps = {
  document: ParsedMarkdown;
  notePath: string;
  revision: string;
  saveState: SaveState;
  onSaveSourceRange: SaveSourceRange;
  onRenameTitle: RenameTitle;
  selectTitleOnEnter?: boolean;
  onDeleteSourceRange: DeleteSourceRange;
  onUndo: () => Promise<boolean>;
  onRedo: () => Promise<boolean>;
  onOpenNote?: (path: string) => void;
};

function PageTitleBlock({
  document,
  onRename,
  onConfirmEnter,
  selectAllOnFocus = false,
}: {
  document: ParsedMarkdown;
  onRename: RenameTitle;
  onConfirmEnter: (afterLine: number) => Promise<boolean>;
  selectAllOnFocus?: boolean;
}) {
  const cursor = useCursorStore((state) => state.cursor);
  const mode = useCursorStore((state) => state.mode);
  const insertPlacement = useCursorStore((state) => state.insertPlacement);
  const selectBlock = useCursorStore((state) => state.selectBlock);
  const exitInsertAt = useCursorStore((state) => state.exitInsertAt);
  const selected = cursor.target.kind === 'block' && cursor.target.blockId === PAGE_TITLE_BLOCK_ID;
  const visual = useVisualBlock(PAGE_TITLE_BLOCK_ID);
  const editing = selected && mode === 'insert';
  const { contentRef, normalHeightRef } = useNormalContentHeight(editing);
  const valueRef = useRef(document.title);
  const savingRef = useRef(false);
  const characterOffset = cursor.characterOffset ?? 0;
  if (!editing) valueRef.current = document.title;
  const editorOffset = insertPlacement === 'blockStart'
    ? 0
    : insertPlacement === 'blockEnd'
      ? document.title.length
      : Math.min(
        characterOffset + (insertPlacement === 'afterCursor' ? 1 : 0),
        document.title.length,
      );
  const firstDisplay = document.displayBlocks[0];
  // A leading Obsidian property block is a single YAML display even though it
  // occupies several source rows.  Title Enter inserts after the complete
  // property block, never between its opening/closing boundaries.
  const lineAfterTitle = firstDisplay?.type === 'structured' && firstDisplay.block.node.type === 'yaml'
    ? firstDisplay.endLine
    : 1;
  return (
    <div
      className={`page-title-block${selected ? ' is-selected' : ''}${visual.selected ? ' is-visual-selected' : ''}`}
      data-page-title="true"
      data-block-id={PAGE_TITLE_BLOCK_ID}
      data-cursor={selected ? 'true' : 'false'}
      data-mode={selected ? mode : undefined}
      aria-current={selected ? 'true' : undefined}
      tabIndex={-1}
      onPointerDown={(event) => {
        if (event.button !== 0 || mode === 'insert' || !contentRef.current) return;
        selectBlock(
          PAGE_TITLE_BLOCK_ID,
          nearestCharacterOffset(contentRef.current, event.clientX, event.clientY),
        );
      }}
    >
      <div className="page-title-content" ref={contentRef}>
        {editing
          ? (
            <div
              className="page-title-editor"
              style={normalHeightRef.current ? { height: `${normalHeightRef.current}px` } : undefined}
            >
              <EditorSurface
                value={document.title}
                label="ページタイトルを編集"
                singleLine
                selectAllOnFocus={selectAllOnFocus}
                initialCursorOffset={editorOffset}
                onChange={(value) => {
                  valueRef.current = value;
                }}
                onEscape={(editorCursor) => {
                  if (savingRef.current) return;
                  savingRef.current = true;
                  void onRename(valueRef.current.trim())
                    .then((saved) => {
                      savingRef.current = false;
                      if (saved) {
                        exitInsertAt(
                          PAGE_TITLE_BLOCK_ID,
                          Math.max(Math.min(editorCursor.head - 1, valueRef.current.length - 1), 0),
                        );
                      }
                    });
                }}
                onSplitLine={() => {
                  if (savingRef.current) return;
                  savingRef.current = true;
                  void onRename(valueRef.current.trim()).then(async (renamed) => {
                    const saved = renamed && await onConfirmEnter(lineAfterTitle);
                    savingRef.current = false;
                    if (!saved) return;
                  });
                }}
              />
            </div>
          )
          : <h1>{document.title}</h1>}
      </div>
      {selected && !editing && document.title.length > 0 && (
        <VimCharacterCursor contentRef={contentRef} characterOffset={characterOffset} />
      )}
      {visual.characterRange && (
        <VimVisualSelection contentRef={contentRef} {...visual.characterRange} />
      )}
    </div>
  );
}

function removeLeadingIndent(source: string, columns: number) {
  let offset = 0;
  let remaining = columns;
  while (offset < source.length && remaining > 0) {
    if (source[offset] === ' ') {
      offset += 1;
      remaining -= 1;
      continue;
    }
    if (source[offset] === '\t') {
      // A stored tab is kept as a single unit; never split or rewrite it.
      offset += 1;
    }
    break;
  }
  return source.slice(offset);
}

function renumberOrderedListItem(source: string, indent: number, preceding: MarkdownLineBlock[]) {
  if (!/^\s*\d+[.)]\s+/.test(source)) return source;
  const previous = [...preceding].reverse().find((block) => (
    block.indent === indent && /^\s*\d+[.)]\s+/.test(block.raw)
  ));
  const number = previous ? Number(/^\s*(\d+)/.exec(previous.raw)?.[1] ?? 0) + 1 : 1;
  return source.replace(/^(\s*)\d+([.)])(?=\s)/, `$1${number}$2`);
}

function markdownLineKind(source: string) {
  const trimmed = source.trimStart();
  if (/^#{1,6}\s+/.test(trimmed)) return 'heading';
  if (/^[-*+]\s+\[[ xX]\]\s+/.test(trimmed)) return 'task';
  if (/^(?:[-*+]|\d+[.)])\s+/.test(trimmed)) return 'list';
  return 'paragraph';
}

function removeStructuralPrefix(source: string, kind: MarkdownLineBlock['kind']) {
  if (kind === 'heading') return source.replace(/^(\s*)#{1,6}\s+/, '$1');
  if (kind === 'task') return source.replace(/^(\s*)[-*+]\s+\[[ xX]\]\s+/, '$1');
  if (kind === 'list') return source.replace(/^(\s*)(?:[-*+]|\d+[.)])\s+/, '$1');
  return source;
}

function joinLineSources(left: string, right: string) {
  const leading = left.trimEnd();
  const trailing = right.trimStart();
  const before = Array.from(leading).at(-1);
  const after = Array.from(trailing)[0];
  // Japanese, Chinese, Korean, emoji, and other non-ASCII text normally
  // joins without a word separator. Preserve Vim's familiar space insertion
  // whenever either side is ASCII.
  const separator = before && after && before.codePointAt(0)! > 0x7f && after.codePointAt(0)! > 0x7f
    ? ''
    : ' ';
  return `${leading}${separator}${trailing}`;
}

function SourceRangeEditor({
  blockId,
  source,
  startLine,
  endLine,
  onSave,
  notePath,
  lineBlock,
  previousLineBlock,
  precedingLineBlocks = [],
  initialHeight,
  onEditingContentChange,
}: {
  blockId: string;
  source: string;
  startLine: number;
  endLine: number;
  onSave: SaveSourceRange;
  notePath?: string;
  lineBlock?: MarkdownLineBlock;
  previousLineBlock?: MarkdownLineBlock;
  precedingLineBlocks?: MarkdownLineBlock[];
  initialHeight?: number;
  onEditingContentChange?: (hasContent: boolean) => void;
}) {
  const valueRef = useRef(source);
  const savingRef = useRef(false);
  const editorShellRef = useRef<HTMLDivElement>(null);
  const boundarySourceOffset = useCursorStore((state) =>
    state.boundaryInsert?.blockId === blockId
      ? state.boundaryInsert.sourceOffset
      : undefined,
  );
  const [saving, setSaving] = useState(false);
  const [boundaryTransition, setBoundaryTransition] = useState(false);
  const [heightLocked, setHeightLocked] = useState(boundarySourceOffset === undefined);
  const [error, setError] = useState<string>();

  // The initial height lock avoids a jump when switching into Insert mode.
  // It must not survive a width change: the editor can wrap to a different
  // number of visual lines, and retaining the old height makes the line's
  // layout stale (and clips its content). CodeMirror handles its own width
  // measurement, so releasing this outer lock is enough to let the block
  // reflow naturally.
  useLayoutEffect(() => {
    const shell = editorShellRef.current;
    const container = shell?.parentElement;
    if (!container) return undefined;

    let width = container.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const nextWidth = container.getBoundingClientRect().width;
      if (Math.abs(nextWidth - width) < 0.5) return;
      width = nextWidth;
      setHeightLocked(false);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  // A line can change from ordinary text to a Markdown structure while it is
  // being edited (for example `- ` becomes a list). Reset the editor's local
  // value to the newly stripped content so the structural prefix is never
  // appended a second time on Enter.
  useEffect(() => {
    valueRef.current = source;
  }, [lineBlock?.kind, source]);
  const runCommand = useCursorStore((state) => state.runCommand);
  const exitInsertAt = useCursorStore((state) => state.exitInsertAt);
  const moveInsertToAdjacentBlock = useCursorStore(
    (state) => state.moveInsertToAdjacentBlock,
  );
  const continueInsertAtLine = useCursorStore((state) => state.continueInsertAtLine);
  const prepareCursorRestore = useCursorStore((state) => state.prepareCursorRestore);
  const hasPreviousBlock = useCursorStore((state) => {
    const index = state.navigableNodes.findIndex((node) => node.id === blockId);
    return index > 0;
  });
  const hasNextBlock = useCursorStore((state) => {
    const index = state.navigableNodes.findIndex((node) => node.id === blockId);
    return index >= 0 && index < state.navigableNodes.length - 1;
  });
  const insertPlacement = useCursorStore((state) => state.insertPlacement);
  const characterOffset = useCursorStore((state) => state.cursor.characterOffset ?? 0);
  const editorOffset = boundarySourceOffset !== undefined && lineBlock
    ? Math.max(boundarySourceOffset - lineEditablePrefix(lineBlock).length, 0)
    : boundarySourceOffset ?? (
    lineBlock
      ? lineInsertionOffset(
        lineBlock,
        characterOffset,
        insertPlacement ?? 'beforeCursor',
      ) - lineEditablePrefix(lineBlock).length
      : insertPlacement === 'afterCursor' || insertPlacement === 'blockEnd'
        ? source.length
        : 0
  );
  const initialExitOffset = lineBlock
    ? insertPlacement === 'blockStart'
      ? 0
      : insertPlacement === 'blockEnd'
        ? Math.max(Array.from(lineCursorText(lineBlock)).length - 1, 0)
        : characterOffset
    : characterOffset;

  const cursorOffset = (cursor: EditorCursorSnapshot) => {
    if (!lineBlock) return cursor.column;
    if (cursor.head === editorOffset && valueRef.current === source) {
      return initialExitOffset;
    }
    const fullValue = composeLineEditableText(lineBlock, valueRef.current);
    return lineCursorOffsetFromSource(
      { ...lineBlock, raw: fullValue },
      lineEditablePrefix(lineBlock).length + cursor.head,
    );
  };

  const commit = async (
    action: 'stay' | 'exit' | 'previous' | 'next',
    cursor?: EditorCursorSnapshot,
  ) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(undefined);
    const saved = await onSave(
      startLine,
      endLine,
      lineBlock ? composeLineEditableText(lineBlock, valueRef.current) : valueRef.current,
    );
    savingRef.current = false;
    setSaving(false);
    if (saved) {
      if (action === 'exit') {
        if (cursor && lineBlock) {
          exitInsertAt(blockId, cursorOffset(cursor));
        } else {
          runCommand({ type: 'escape' });
        }
      } else if ((action === 'previous' || action === 'next') && cursor) {
        moveInsertToAdjacentBlock(action, cursorOffset(cursor));
      }
    } else {
      setError('保存できませんでした。内容を確認して再度お試しください。');
    }
  };

  const commitLineBoundary = async (
    operation: 'split' | 'joinPrevious',
    cursor: EditorCursorSnapshot,
  ) => {
    if (savingRef.current || !lineBlock) return;
    savingRef.current = true;
    setSaving(true);
    setBoundaryTransition(true);
    setError(undefined);
    const currentValue = valueRef.current;
    const prefix = lineBlock ? lineEditablePrefix(lineBlock) : '';
    const insertedLinePrefix = lineBlock ? nextLinePrefix(lineBlock) : '';
    const fullValue = lineBlock
      ? composeLineEditableText(lineBlock, currentValue)
      : currentValue;
    // Do not temporarily select the newly inserted blank row: it would mount
    // as a full-height editor and then collapse into a paragraph gap when the
    // deferred Insert transition reaches the next row. Reserve the eventual
    // target before publishing instead. A join likewise targets its previous
    // row, which prevents a fallback to the page title.
    prepareCursorRestore({
      lineNumber: operation === 'split' ? startLine + 1 : previousLineBlock?.lineNumber ?? startLine,
      mode: 'normal',
    });
    const saved = operation === 'split'
      ? await onSave(
        startLine,
        endLine,
        `${prefix}${currentValue.slice(0, cursor.from)}\n${insertedLinePrefix}${currentValue.slice(cursor.to)}`,
      )
      : previousLineBlock
        ? await onSave(
          previousLineBlock.lineNumber,
          endLine,
          `${previousLineBlock.raw}${fullValue}`,
        )
        : false;
    savingRef.current = false;
    setSaving(false);
    if (!saved) {
      prepareCursorRestore();
      setBoundaryTransition(false);
      setError('保存できませんでした。内容を確認して再度お試しください。');
      return;
    }
    window.setTimeout(() => {
      const previousLength = previousLineBlock
        ? Array.from(lineCursorText(previousLineBlock)).length
        : 0;
      const continued = continueInsertAtLine(
        operation === 'split' ? startLine + 1 : previousLineBlock!.lineNumber,
        operation === 'split'
          ? 'blockStart'
          : currentValue.length === 0 ? 'blockEnd' : 'beforeCursor',
        operation === 'joinPrevious' ? previousLength : undefined,
        operation === 'split' ? 0 : previousLineBlock!.raw.length,
      );
      if (!continued) {
        setBoundaryTransition(false);
        setError('編集先の行へ移動できませんでした。');
      }
    }, 0);
  };

  const changeLineIndent = async (
    direction: 'indent' | 'outdent',
    cursor: EditorCursorSnapshot,
  ) => {
    if (
      savingRef.current ||
      !lineBlock ||
      !['heading', 'list', 'task', 'paragraph', 'blockquote', 'footnote'].includes(lineBlock.kind)
    ) return;
    const raw = composeLineEditableText(lineBlock, valueRef.current);
    // Visual nesting is deliberately independent of Markdown marker width.
    // A numbered marker such as "1. " is three characters, but Tab must still
    // advance exactly one visual level, just like every other block.
    const indentStep = 2;
    const nextRaw = direction === 'indent'
      ? `${' '.repeat(indentStep)}${raw}`
      : removeLeadingIndent(raw, lineBlock.indentStep || indentStep);
    const nextIndent = direction === 'indent'
      ? lineBlock.indent + indentStep
      : Math.max(0, lineBlock.indent - (lineBlock.indentStep || indentStep));
    const numberedRaw = renumberOrderedListItem(nextRaw, nextIndent, precedingLineBlocks);
    if (numberedRaw === raw) return;

    savingRef.current = true;
    setSaving(true);
    setError(undefined);
    const saved = await onSave(startLine, endLine, numberedRaw);
    savingRef.current = false;
    setSaving(false);
    if (!saved) {
      setError('保存できませんでした。内容を確認して再度お試しください。');
      return;
    }
    window.setTimeout(() => {
      const continued = continueInsertAtLine(
        startLine,
        'beforeCursor',
        cursorOffset(cursor),
      );
      if (!continued) {
        setError('インデント後のブロックへ移動できませんでした。');
      }
    }, 0);
  };

  const leaveStructureOrIndent = async (cursor: EditorCursorSnapshot) => {
    if (savingRef.current || !lineBlock) return;
    const raw = composeLineEditableText(lineBlock, valueRef.current);
    const structural = ['heading', 'list', 'task'].includes(lineBlock.kind);
    const nextRaw = structural
      ? removeStructuralPrefix(raw, lineBlock.kind)
      : lineBlock.indent > 0
        ? removeLeadingIndent(raw, lineBlock.indentStep || 2)
        : undefined;
    if (nextRaw === undefined || nextRaw === raw) {
      await commitLineBoundary('joinPrevious', cursor);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    const saved = await onSave(startLine, endLine, nextRaw);
    savingRef.current = false;
    setSaving(false);
    if (!saved) { setError('保存できませんでした。内容を確認して再度お試しください。'); return; }
    window.setTimeout(() => {
      // Both structural removal and outdenting keep the caret at the visual
      // start, so another Backspace can lower a remaining indentation level.
      continueInsertAtLine(startLine, 'blockStart');
    }, 0);
  };

  const promoteStructure = (nextValue: string) => {
    if (savingRef.current || !lineBlock) return;
    const raw = composeLineEditableText(lineBlock, nextValue);
    if (markdownLineKind(raw) === lineBlock.kind) return;
    if (!['heading', 'list', 'task'].includes(markdownLineKind(raw))) return;
    savingRef.current = true;
    setSaving(true);
    void onSave(startLine, endLine, raw).then((saved) => {
      savingRef.current = false;
      setSaving(false);
      if (!saved) { setError('保存できませんでした。内容を確認して再度お試しください。'); return; }
      window.setTimeout(() => { continueInsertAtLine(startLine, 'blockEnd'); }, 0);
    });
  };

  return (
    <div
      ref={editorShellRef}
      className="source-range-editor"
      data-saving={saving ? 'true' : 'false'}
      data-height-locked={heightLocked && initialHeight ? 'true' : 'false'}
      style={heightLocked && initialHeight ? { height: `${initialHeight}px` } : undefined}
    >
      {boundaryTransition
        // Keep the old editor unmounted while focus transfers to the next row,
        // but retain its text so the source block never flashes blank.
        ? <>
            {lineBlock && <LineContent block={lineBlock} notePath={notePath ?? ''} />}
            {lineBlock && <span className="enter-cursor-preview" aria-hidden="true" />}
          </>
        : <div className={lineBlock && ['list', 'task', 'paragraph'].includes(lineBlock.kind)
            ? 'source-editor-with-prefix'
            : undefined}>
            {lineBlock?.kind === 'list' || lineBlock?.kind === 'task'
              ? <ListEditorPrefix block={lineBlock} />
              : lineBlock?.kind === 'paragraph' && lineBlock.indent > 0
                ? <TextEditorIndent block={lineBlock} />
                : null}
            <EditorSurface
              value={source}
              valueVersion={lineBlock?.kind}
              label={`${startLine}行目から${endLine}行目のMarkdownを編集`}
              onChange={(next) => {
                valueRef.current = next;
                setHeightLocked(false);
                onEditingContentChange?.(next.length > 0);
                promoteStructure(next);
              }}
              onEscape={(cursor) => { void commit('exit', cursor); }}
              onMovePastStart={hasPreviousBlock
                ? (cursor) => { void commit('previous', cursor); }
                : undefined}
              onMovePastEnd={hasNextBlock
                ? (cursor) => { void commit('next', cursor); }
                : undefined}
              onSplitLine={lineBlock
                ? (cursor) => { void commitLineBoundary('split', cursor); }
                : undefined}
              onJoinPrevious={lineBlock
                ? (cursor) => { void leaveStructureOrIndent(cursor); }
                : undefined}
              onIndent={lineBlock && ['heading', 'list', 'task', 'paragraph', 'blockquote', 'footnote'].includes(lineBlock.kind)
                ? (cursor) => { void changeLineIndent('indent', cursor); }
                : undefined}
              onOutdent={lineBlock && ['heading', 'list', 'task', 'paragraph', 'blockquote', 'footnote'].includes(lineBlock.kind)
                ? (cursor) => { void changeLineIndent('outdent', cursor); }
                : undefined}
              onSave={() => { void commit('stay'); }}
              onMediaDrop={async (paths) => {
                try {
                  const media = await importMedia(paths);
                  return media.map((item) => `![[${item.path}]]`).join('\n');
                } catch (reason: unknown) {
                  setError(errorMessage(reason));
                  return undefined;
                }
              }}
              initialCursorOffset={editorOffset}
            />
          </div>}
      <div className="source-editor-status" aria-live="polite">
        {saving ? '保存中…' : error}
      </div>
    </div>
  );
}

function ListEditorPrefix({ block }: { block: MarkdownLineBlock }) {
  const trimmed = block.raw.trimStart();
  const task = trimmed.match(/^[-*+]\s+\[([ xX])\]\s+/);
  const item = trimmed.match(/^([-*+]|\d+[.)])\s+/);
  return (
    <span
      className="source-editor-list-prefix"
      style={{ paddingLeft: `${block.indentLevel * 20}px` }}
      aria-hidden="true"
    >
      {task
        ? <input type="checkbox" checked={task[1].toLowerCase() === 'x'} readOnly tabIndex={-1} />
        : <span className="line-list-marker">{listMarkerLabel(item?.[1] ?? '')}</span>}
    </span>
  );
}

function listMarkerLabel(marker: string) {
  return /^[-*+]$/.test(marker) ? '•' : marker;
}

function TextEditorIndent({ block }: { block: MarkdownLineBlock }) {
  return (
    <span className="source-editor-text-indent" style={{ width: `${block.indentLevel * 20}px` }} aria-hidden="true">
      <span className="line-indent-marker">›</span>
    </span>
  );
}

function InlineLine({ value, notePath }: { value: string; notePath: string }) {
  return <InlineNodes nodes={parseInlineMarkdown(value)} notePath={notePath} />;
}

function TableLine({ block, notePath }: { block: MarkdownLineBlock; notePath: string }) {
  const cursor = useCursorStore((state) => state.cursor);
  const cells = splitTableRow(block.raw);
  return (
    <div
      className={`line-table-row${block.tableHeader ? ' is-header' : ''}`}
      style={{ gridTemplateColumns: `repeat(${Math.max(cells.length, 1)}, minmax(0, 1fr))` }}
      role="row"
    >
      {cells.map((cell, column) => {
        const selected =
          cursor.target.kind === 'tableCell' &&
          cursor.target.blockId === block.id &&
          cursor.target.row === 0 &&
          cursor.target.column === column;
        return (
          <span
            key={column}
            className={selected ? 'line-table-cell is-selected' : 'line-table-cell'}
            data-cell={`0:${column}`}
            data-cursor={selected ? 'true' : 'false'}
            aria-selected={selected}
            role={block.tableHeader ? 'columnheader' : 'cell'}
            tabIndex={-1}
          >
            <InlineLine value={cell} notePath={notePath} />
          </span>
        );
      })}
    </div>
  );
}

function ListLine({ block, notePath }: { block: MarkdownLineBlock; notePath: string }) {
  const trimmed = block.raw.trimStart();
  const task = trimmed.match(/^[-*+]\s+\[([ xX])\]\s+(.*)$/);
  if (task) {
    return (
      <div className="line-list-item line-task-item" style={{ paddingLeft: `${block.indentLevel * 20}px` }}>
        <input
          type="checkbox"
          checked={task[1].toLowerCase() === 'x'}
          readOnly
          tabIndex={-1}
          aria-label={task[1].toLowerCase() === 'x' ? '完了済み' : '未完了'}
        />
        <InlineLine value={task[2]} notePath={notePath} />
      </div>
    );
  }

  const item = trimmed.match(/^([-*+]|\d+[.)])\s+(.*)$/);
  if (!item) return <InlineLine value={block.raw} notePath={notePath} />;
  const empty = item[2].length === 0;
  return (
    <div className="line-list-item" style={{ paddingLeft: `${block.indentLevel * 20}px` }}>
      <span className="line-list-marker">{listMarkerLabel(item[1])}</span>
      <span className={empty ? 'line-list-text line-list-text--empty' : 'line-list-text'}>
        {empty ? null : <InlineLine value={item[2]} notePath={notePath} />}
      </span>
    </div>
  );
}

function FrontmatterLine({ raw }: { raw: string }) {
  if (raw.trim() === '---') {
    return <div className="line-frontmatter-boundary" aria-label="frontmatter境界">PROPERTIES</div>;
  }
  const property = raw.match(/^(\s*)([^:#][^:]*):(.*)$/);
  if (!property) return <code className="line-frontmatter-raw">{raw}</code>;
  return (
    <div className="line-frontmatter-property" style={{ paddingLeft: `${property[1].length * 10}px` }}>
      <span>{property[2]}</span>
      <strong>{property[3].trim() || '—'}</strong>
    </div>
  );
}

function LineContent({ block, notePath }: { block: MarkdownLineBlock; notePath: string }): ReactNode {
  switch (block.kind) {
    case 'blank':
      return null;
    case 'frontmatterBoundary':
    case 'frontmatterProperty':
      return <FrontmatterLine raw={block.raw} />;
    case 'heading': {
      const heading = block.raw.trim().match(/^(#{1,6})\s+(.*)$/);
      if (!heading) return block.raw;
      return createElement(
        `h${heading[1].length}`,
        {},
        <InlineLine value={heading[2]} notePath={notePath} />,
      );
    }
    case 'line':
      return <hr />;
    case 'list':
    case 'task':
      return <ListLine block={block} notePath={notePath} />;
    case 'blockquote': {
      const depth = block.raw.trimStart().match(/^>+/)?.[0].length ?? 1;
      const value = block.raw.trimStart().replace(/^>+\s?/, '');
      const callout = value.match(/^\[!([^\]]+)\]\s*(.*)$/);
      return (
        <blockquote className={callout ? 'line-callout' : undefined} style={{ marginLeft: `${(depth - 1) * 16}px` }}>
          {callout && <strong className="callout-label">{callout[1].toUpperCase()}</strong>}
          <InlineLine value={callout ? callout[2] : value} notePath={notePath} />
        </blockquote>
      );
    }
    case 'tableRow':
      return <TableLine block={block} notePath={notePath} />;
    case 'tableDelimiter':
      return <div className="line-table-delimiter" aria-label="テーブル区切り" />;
    case 'codeFence':
      return <div className="line-code-fence">{block.raw.trim()}</div>;
    case 'code':
      return <pre className="line-code"><code>{block.raw}</code></pre>;
    case 'mathFence':
      return <div className="line-math-fence">$$</div>;
    case 'math':
      return <div className="math-block">{block.raw}</div>;
    case 'footnote':
      return <div className="footnote"><InlineLine value={block.raw} notePath={notePath} /></div>;
    case 'image':
      return <p><InlineLine value={block.raw} notePath={notePath} /></p>;
    case 'paragraph':
      return (
        <p
          className={`line-source-paragraph${block.indentLevel > 0 ? ' line-indented-text' : ''}`}
          style={block.indentLevel > 0 ? { paddingLeft: `${block.indentLevel * 20}px` } : undefined}
        >
          {block.indentLevel > 0 && <span className="line-indent-marker" aria-hidden="true">›</span>}
          <InlineLine value={block.raw.slice(lineEditablePrefix(block).length)} notePath={notePath} />
        </p>
      );
  }
}

function DataviewTable({
  blockId,
  source,
  notePath,
  onOpenNote,
}: {
  blockId: string;
  source: string;
  notePath: string;
  onOpenNote?: (path: string) => void;
}) {
  const [state, setState] = useState<
    { status: 'loading' } | { status: 'ready'; result: TableQueryResult } | { status: 'error'; message: string }
  >({ status: 'loading' });
  const cursor = useCursorStore((store) => store.cursor);
  const selectTableCell = useCursorStore((store) => store.selectTableCell);
  const setTableDimensions = useCursorStore((store) => store.setTableDimensions);

  useEffect(() => {
    if (!canUseVaultIpc()) return;
    let cancelled = false;
    setState({ status: 'loading' });
    setTableDimensions(blockId);
    queryDataview(source, notePath)
      .then((result) => {
        if (cancelled) return;
        const cellLinks = result.headers[0] === 'File'
          ? Object.fromEntries(result.rowPaths.map((path, row) => [`${row}:0`, path]))
          : undefined;
        setTableDimensions(blockId, { rows: result.rows.length, columns: result.headers.length }, cellLinks);
        setState({ status: 'ready', result });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ status: 'error', message: errorMessage(error) });
      });
    return () => { cancelled = true; };
  }, [blockId, notePath, setTableDimensions, source]);

  if (!canUseVaultIpc()) return <pre className="line-code"><code>{source}</code></pre>;
  if (state.status === 'loading') return <div className="dataview-result dataview-result--loading">Dataviewを評価中…</div>;
  if (state.status === 'error') return <div className="dataview-result dataview-result--error">Dataview: {state.message}</div>;
  return (
    <div className="dataview-result">
      <div className="dataview-result-label">DATAVIEW · {state.result.rows.length} ROWS</div>
      <table>
        <thead><tr>{state.result.headers.map((header, columnIndex) => {
          const selected = cursor.target.kind === 'tableCell'
            && cursor.target.blockId === blockId
            && cursor.target.row === -2
            && cursor.target.column === columnIndex;
          return <th
            key={`${header}:${columnIndex}`}
            className={selected ? 'is-selected' : undefined}
            data-cell={`-2:${columnIndex}`}
            aria-selected={selected}
            onPointerDown={(event) => { if (event.button === 0) selectTableCell(blockId, -2, columnIndex); }}
          >{header}</th>;
        })}</tr></thead>
        <tbody>{state.result.rows.map((row, rowIndex) => (
          <tr key={rowIndex}>{row.map((value, columnIndex) => {
            const selected = cursor.target.kind === 'tableCell'
              && cursor.target.blockId === blockId
              && cursor.target.row === rowIndex
              && cursor.target.column === columnIndex;
            return <td
              key={`${rowIndex}:${columnIndex}`}
              className={selected ? 'is-selected' : undefined}
              data-cell={`${rowIndex}:${columnIndex}`}
              aria-selected={selected}
              onPointerDown={(event) => { if (event.button === 0) selectTableCell(blockId, rowIndex, columnIndex); }}
            >
            {columnIndex === 0 && state.result.headers[0] === 'File' && onOpenNote
              ? <button type="button" className="dataview-file-link" onClick={() => onOpenNote(state.result.rowPaths[rowIndex])}>{displayWikiLinks(value)}</button>
              : <InlineLine value={value} notePath={notePath} />}
            </td>;
          })}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

type LineBlockProps = {
  block: MarkdownLineBlock;
  previousLineBlock?: MarkdownLineBlock;
  precedingLineBlocks: MarkdownLineBlock[];
  followsEditingBlank?: boolean;
  selected: boolean;
  editing: boolean;
  mode: 'normal' | 'insert' | 'visual';
  characterOffset?: number;
  visual: VisualBlockState;
  notePath: string;
  onSave: SaveSourceRange;
};

function sameLineBlock(left: MarkdownLineBlock | undefined, right: MarkdownLineBlock | undefined) {
  return left === right || (
    left !== undefined && right !== undefined &&
    left.id === right.id &&
    left.lineNumber === right.lineNumber &&
    left.raw === right.raw &&
    left.kind === right.kind &&
    left.indent === right.indent &&
    left.indentLevel === right.indentLevel &&
    left.indentStep === right.indentStep &&
    left.blankRole === right.blankRole &&
    left.tableHeader === right.tableHeader &&
    left.tableColumns === right.tableColumns
  );
}

const LineBlock = memo(function LineBlock({
  block,
  previousLineBlock,
  precedingLineBlocks,
  followsEditingBlank,
  selected,
  editing,
  mode,
  characterOffset,
  visual,
  notePath,
  onSave,
}: LineBlockProps) {
  const selectBlock = useCursorStore((state) => state.selectBlock);
  const [editingHasContent, setEditingHasContent] = useState(false);
  const { contentRef, normalHeightRef } = useNormalContentHeight(editing);
  const effectiveBlankRole = block.kind === 'blank'
    ? followsEditingBlank ? 'paragraphGap' : block.blankRole
    : undefined;
  const blankRoleClass = effectiveBlankRole
    ? ` line-block--blank-${effectiveBlankRole}`
    : '';
  const typedBlankClass = editing && editingHasContent
    ? ' line-block--blank-editing-has-content'
    : '';
  return (
    <section
      className={`document-block source-block line-block line-block--${block.kind}${blankRoleClass}${editing && block.kind === 'blank' ? ' line-block--blank-editing' : ''}${typedBlankClass}${selected ? ' is-selected' : ''}${visual.selected ? ' is-visual-selected' : ''}`}
      data-block-id={block.id}
      data-line-number={block.lineNumber}
      data-cursor={selected ? 'true' : 'false'}
      data-mode={selected ? mode : undefined}
      data-heading-depth={block.kind === 'heading'
        ? block.raw.trim().match(/^#{1,6}/)?.[0].length
        : undefined}
      tabIndex={-1}
      aria-current={selected ? 'true' : undefined}
      aria-label={`${block.lineNumber}行目 ${block.kind}`}
      onPointerDown={(event) => {
        if (event.button !== 0 || mode === 'insert' || !contentRef.current) return;
        selectBlock(
          block.id,
          nearestCharacterOffset(contentRef.current, event.clientX, event.clientY),
        );
      }}
    >
      <span className="block-rail" aria-hidden="true" />
      <span
        className={`source-line-number${effectiveBlankRole === 'paragraphGap' ? ' is-omitted' : ''}`}
        aria-hidden="true"
      >
        {effectiveBlankRole === 'paragraphGap' ? '·' : block.lineNumber}
      </span>
      <div className="line-block-content" ref={contentRef}>
        {editing
          ? (
            <SourceRangeEditor
              blockId={block.id}
              source={lineEditableText(block)}
              startLine={block.lineNumber}
              endLine={block.lineNumber}
              onSave={onSave}
              notePath={notePath}
              lineBlock={block}
              previousLineBlock={previousLineBlock}
              precedingLineBlocks={precedingLineBlocks}
              onEditingContentChange={setEditingHasContent}
              initialHeight={
                block.kind === 'blank'
                  ? undefined
                  : normalHeightRef.current
              }
            />
          )
          : <LineContent block={block} notePath={notePath} />}
      </div>
      {selected && !editing && characterOffset !== undefined && (
        <VimCharacterCursor contentRef={contentRef} characterOffset={characterOffset} />
      )}
      {visual.characterRange && block.kind !== 'blank' && (
        <VimVisualSelection contentRef={contentRef} {...visual.characterRange} />
      )}
    </section>
  );
}, (previous, next) => (
  sameLineBlock(previous.block, next.block) &&
  sameLineBlock(previous.previousLineBlock, next.previousLineBlock) &&
  previous.followsEditingBlank === next.followsEditingBlank &&
  previous.selected === next.selected &&
  previous.editing === next.editing &&
  previous.mode === next.mode &&
  previous.characterOffset === next.characterOffset &&
  previous.visual.selected === next.visual.selected &&
  previous.visual.characterRange?.start === next.visual.characterRange?.start &&
  previous.visual.characterRange?.end === next.visual.characterRange?.end &&
  previous.notePath === next.notePath &&
  previous.onSave === next.onSave
  // This list is only read while this row is being edited. Its current value
  // arrives with the row's own source update; comparing every normal row's
  // freshly-sliced list would recreate the document-wide work memo avoids.
));

type StructuredBlockProps = {
  display: Extract<MarkdownDisplayBlock, { type: 'structured' }>;
  document: ParsedMarkdown;
  source: string;
  selected: boolean;
  editing: boolean;
  mode: 'normal' | 'insert' | 'visual';
  visual: VisualBlockState;
  notePath: string;
  onSave: SaveSourceRange;
  onOpenNote?: (path: string) => void;
};

const StructuredBlock = memo(function StructuredBlock({
  display,
  document,
  source,
  selected,
  editing,
  mode,
  visual,
  notePath,
  onSave,
  onOpenNote,
}: StructuredBlockProps) {
  const selectBlock = useCursorStore((state) => state.selectBlock);
  const { contentRef, normalHeightRef } = useNormalContentHeight(editing);
  const nodeType = display.block.node.type;
  const isDataview = nodeType === 'code'
    && 'lang' in display.block.node
    && display.block.node.lang?.toLowerCase() === 'dataview';
  const dataviewSource = nodeType === 'code' ? display.block.node.value : '';
  const lineLabel = display.startLine === display.endLine
    ? String(display.startLine)
    : `${display.startLine}–${display.endLine}`;
  const renderedBlock = { ...display.block, id: display.id };
  return (
    <section
      className={`document-block source-block line-block structured-block structured-block--${nodeType}${selected ? ' is-selected' : ''}${visual.selected ? ' is-visual-selected' : ''}`}
      data-block-id={display.id}
      data-line-number={display.startLine}
      data-line-end={display.endLine}
      data-cursor={selected ? 'true' : 'false'}
      data-mode={selected ? mode : undefined}
      tabIndex={-1}
      aria-current={selected ? 'true' : undefined}
      aria-label={`${lineLabel}行 ${nodeType}`}
      onPointerDown={(event) => {
        if (event.button !== 0 || mode === 'insert') return;
        if (event.target instanceof Element && event.target.closest('[data-cell]')) return;
        selectBlock(display.id);
      }}
    >
      <span className="block-rail" aria-hidden="true" />
      <span className="source-line-number" aria-hidden="true">{lineLabel}</span>
      <div className="line-block-content" ref={contentRef}>
        {editing
          ? (
            <SourceRangeEditor
              blockId={display.id}
              source={source}
              startLine={display.startLine}
              endLine={display.endLine}
              onSave={onSave}
              notePath={notePath}
              initialHeight={normalHeightRef.current}
            />
          )
            : nodeType === 'yaml'
            ? (
              <FrontmatterCard
                document={document}
                notePath={notePath}
                blockId={display.id}
                source={source}
                onSaveCell={(row, column, value) => onSave(
                  display.startLine,
                  display.endLine,
                  replaceFrontmatterCellSource(source, row, column, value),
                )}
              />
            )
            : isDataview
              ? <DataviewTable blockId={display.id} source={dataviewSource} notePath={notePath} onOpenNote={onOpenNote} />
            : (
              <BlockContentView
                block={renderedBlock}
                notePath={notePath}
                tableSource={nodeType === 'table' ? source : undefined}
                onSaveTableCell={nodeType === 'table'
                  ? (row, column, value) => onSave(
                    display.startLine,
                    display.endLine,
                    replaceTableCellSource(source, row, column, value),
                  )
                  : undefined}
              />
            )}
      </div>
    </section>
  );
}, (previous, next) => (
  previous.display.id === next.display.id &&
  previous.display.startLine === next.display.startLine &&
  previous.display.endLine === next.display.endLine &&
  previous.display.block.node === next.display.block.node &&
  previous.source === next.source &&
  previous.selected === next.selected &&
  previous.editing === next.editing &&
  previous.mode === next.mode &&
  previous.visual.selected === next.visual.selected &&
  previous.visual.characterRange?.start === next.visual.characterRange?.start &&
  previous.visual.characterRange?.end === next.visual.characterRange?.end &&
  previous.notePath === next.notePath &&
  previous.onSave === next.onSave &&
  previous.onOpenNote === next.onOpenNote
));

function displayForBlock(document: ParsedMarkdown, blockId: string) {
  if (blockId === PAGE_TITLE_BLOCK_ID) {
    return undefined;
  }
  return document.displayBlocks.find((display) => display.id === blockId);
}

function sourceForDisplay(document: ParsedMarkdown, startLine: number, endLine: number) {
  return document.lineBlocks
    .slice(startLine - 1, endLine)
    .map((line) => line.raw)
    .join('\n');
}

type DocumentSearchMatch = { blockId: string; offset: number };

function findDocumentMatches(nodes: ParsedMarkdown['navigableNodes'], query: string) {
  const needle = query.toLowerCase();
  if (!needle) return [] as DocumentSearchMatch[];
  const matches: DocumentSearchMatch[] = [];
  for (const node of nodes) {
    if (!node.cursorText) continue;
    const haystack = node.cursorText.toLowerCase();
    let index = haystack.indexOf(needle);
    while (index >= 0) {
      matches.push({
        blockId: node.id,
        offset: Array.from(node.cursorText.slice(0, index)).length,
      });
      index = haystack.indexOf(needle, index + needle.length);
    }
  }
  return matches;
}

function DocumentSearch({ document }: { document: ParsedMarkdown }) {
  const request = useCursorStore((state) => state.pendingDocumentSearch);
  const completeRequest = useCursorStore((state) => state.completeDocumentSearch);
  const cursor = useCursorStore((state) => state.cursor);
  const selectBlock = useCursorStore((state) => state.selectBlock);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const matches = useMemo(
    () => findDocumentMatches(document.navigableNodes, query),
    [document.navigableNodes, query],
  );

  const moveToMatch = (direction: 'next' | 'previous') => {
    if (matches.length === 0) return;
    const currentBlock = cursor.target.blockId;
    const currentNodeIndex = document.navigableNodes.findIndex(
      (node) => node.id === currentBlock,
    );
    const currentOffset = cursor.target.kind === 'block'
      ? cursor.characterOffset ?? 0
      : -1;
    const matchNodeIndex = (match: DocumentSearchMatch) => document.navigableNodes.findIndex(
      (node) => node.id === match.blockId,
    );
    const candidate = direction === 'next'
      ? matches.find((match) => {
        const index = matchNodeIndex(match);
        return index > currentNodeIndex || (index === currentNodeIndex && match.offset > currentOffset);
      }) ?? matches[0]
      : [...matches].reverse().find((match) => {
        const index = matchNodeIndex(match);
        return index < currentNodeIndex || (index === currentNodeIndex && match.offset < currentOffset);
      }) ?? matches.at(-1)!;
    selectBlock(candidate.blockId, candidate.offset);
  };

  useEffect(() => {
    if (!request) return;
    if (request.action === 'open') {
      setOpen(true);
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    } else {
      moveToMatch(request.action);
    }
    completeRequest(request.id);
  }, [completeRequest, request]); // Search navigation intentionally uses the latest rendered matches.

  if (!open) return null;
  return (
    <form
      className="document-find"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        setOpen(false);
        moveToMatch('next');
      }}
    >
      <span aria-hidden="true">/</span>
      <input
        ref={inputRef}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          setOpen(false);
        }}
        aria-label="文書内検索"
        placeholder="検索"
      />
      <small>{query ? `${matches.length} 件` : '検索語を入力'}</small>
    </form>
  );
}

function requestLineRange(document: ParsedMarkdown, request: PendingDocumentEdit) {
  const displays = request.selection
    ? [request.selection.anchor.target.blockId, request.selection.head.target.blockId]
      .map((blockId) => displayForBlock(document, blockId))
      .filter((display): display is MarkdownDisplayBlock => Boolean(display))
    : [displayForBlock(document, request.cursor.target.blockId)]
      .filter((display): display is MarkdownDisplayBlock => Boolean(display));
  if (displays.length === 0) return undefined;
  return {
    startLine: Math.min(...displays.map((display) => display.startLine)),
    endLine: Math.max(...displays.map((display) => display.endLine)),
  };
}

function writeClipboard(register: VimRegister) {
  void navigator.clipboard?.writeText(register.text).catch(() => undefined);
}

export function LineSourceDocumentView({
  document,
  notePath,
  revision,
  saveState,
  onSaveSourceRange,
  onRenameTitle,
  selectTitleOnEnter,
  onDeleteSourceRange,
  onUndo,
  onRedo,
  onOpenNote,
}: LineSourceDocumentViewProps) {
  useLogicalFocus();
  const expandedBlockId = useCursorStore((state) => state.expandedBlockId);
  const runCommand = useCursorStore((state) => state.runCommand);
  const pendingTableCommand = useCursorStore((state) => state.pendingTableCommand);
  const pendingDocumentEdit = useCursorStore((state) => state.pendingDocumentEdit);
  const register = useCursorStore((state) => state.register);
  const completeTableStructure = useCursorStore((state) => state.completeTableStructure);
  const completeDocumentEdit = useCursorStore((state) => state.completeDocumentEdit);
  const prepareCursorRestore = useCursorStore((state) => state.prepareCursorRestore);
  const cursor = useCursorStore((state) => state.cursor);
  const mode = useCursorStore((state) => state.mode);
  const selection = useCursorStore((state) => state.selection);
  const documentRef = useRef<HTMLElement>(null);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const handledTableCommandRef = useRef<number | undefined>(undefined);
  const handledDocumentCommandRef = useRef<number | undefined>(undefined);
  const expandedDisplay = document.displayBlocks.find((block) => block.id === expandedBlockId);
  const expanded = expandedDisplay?.type === 'line' ? expandedDisplay.line : undefined;

  const confirmTitleEnter = async (afterLine: number) => {
    const source = document.lineBlocks[afterLine - 1]?.raw;
    if (source === undefined) return false;
    prepareCursorRestore({ lineNumber: afterLine + 1, mode: 'insert', characterOffset: 0 });
    const saved = await onSaveSourceRange(afterLine, afterLine, `${source}\n`);
    if (!saved) prepareCursorRestore();
    return saved;
  };

  // Normal-mode line blocks keep a small amount of DOM-derived geometry for
  // cursor placement. A browser resize can change text wrapping without
  // changing any document data, so React previously had no reason to revisit
  // those blocks until the cursor happened to move through one. Refresh the
  // normal-mode block tree whenever its available width changes instead.
  useLayoutEffect(() => {
    if (mode !== 'normal') return undefined;
    const element = documentRef.current;
    if (!element) return undefined;

    let width = element.getBoundingClientRect().width;
    let frame: number | undefined;
    const observer = new ResizeObserver(() => {
      const nextWidth = element.getBoundingClientRect().width;
      if (Math.abs(nextWidth - width) < 0.5) return;
      width = nextWidth;
      if (frame !== undefined) return;
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        setLayoutRevision((revision) => revision + 1);
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [mode]);

  useEffect(() => {
    if (!canUseVaultIpc()) return undefined;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void getCurrentWebview().onDragDropEvent((event) => {
      if (disposed || useCursorStore.getState().mode !== 'normal') return;
      if (event.payload.type !== 'drop') return;
      const cursor = useCursorStore.getState().cursor;
      const blockId = cursor.target.kind === 'block' || cursor.target.kind === 'tableCell'
        ? cursor.target.blockId
        : undefined;
      const display = blockId ? displayForBlock(document, blockId) : undefined;
      if (!display) return;
      void importMedia(event.payload.paths)
        .then((media) => {
          if (disposed) return;
          const embed = media.map((item) => `![[${item.path}]]`).join('\n');
          const source = sourceForDisplay(document, display.startLine, display.endLine);
          return onSaveSourceRange(
            display.startLine,
            display.endLine,
            `${source}\n\n${embed}`,
          );
        })
        .then((saved) => {
          if (saved) useCursorStore.getState().selectBlock(display.id);
        })
        .catch(() => undefined);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [document, onSaveSourceRange]);

  useEffect(() => {
    if (
      !pendingTableCommand ||
      handledTableCommandRef.current === pendingTableCommand.id
    ) return;
    handledTableCommandRef.current = pendingTableCommand.id;
    const display = document.displayBlocks.find(
      (candidate) => candidate.id === pendingTableCommand.blockId,
    );
    if (
      display?.type !== 'structured' ||
      (display.block.node.type !== 'table' && display.block.node.type !== 'yaml')
    ) {
      completeTableStructure(pendingTableCommand.id);
      return;
    }
    const source = document.lineBlocks
      .slice(display.startLine - 1, display.endLine)
      .map((line) => line.raw)
      .join('\n');
    const result = display.block.node.type === 'table'
      ? applyTableStructureOperation(
        source,
        pendingTableCommand.operation,
        pendingTableCommand.row,
        pendingTableCommand.column,
      )
      : applyFrontmatterStructureOperation(
        source,
        pendingTableCommand.operation,
        pendingTableCommand.row,
        pendingTableCommand.column,
      );
    void onSaveSourceRange(display.startLine, display.endLine, result.source)
      .then((saved) => {
        completeTableStructure(
          pendingTableCommand.id,
          saved ? result.target : undefined,
        );
      });
  }, [
    completeTableStructure,
    document,
    onSaveSourceRange,
    pendingTableCommand,
  ]);

  useEffect(() => {
    if (
      !pendingDocumentEdit ||
      handledDocumentCommandRef.current === pendingDocumentEdit.id
    ) return;
    handledDocumentCommandRef.current = pendingDocumentEdit.id;
    const request = pendingDocumentEdit;
    const range = requestLineRange(document, request);
    const finish = (
      saved: Promise<boolean>,
      restore: { lineNumber: number; mode: 'normal' | 'insert'; characterOffset?: number } | undefined,
      announcement: string,
    ) => {
      void saved.then((success) => {
        if (!success) {
          completeDocumentEdit(request.id);
          return;
        }
        // Saving updates the parsed document first. Restore against those new
        // line ids on the next task instead of racing the React commit.
        window.setTimeout(() => completeDocumentEdit(
          request.id,
          restore ? { restore, announcement } : { announcement },
        ), 0);
      });
    };

    if (request.action === 'undo' || request.action === 'redo') {
      const lineNumber = range?.startLine ?? 1;
      finish(
        request.action === 'undo' ? onUndo() : onRedo(),
        { lineNumber, mode: 'normal' },
        request.action === 'undo' ? '元に戻しました' : 'やり直しました',
      );
      return;
    }
    if (!range) {
      if (request.action === 'openBelow' && request.cursor.target.kind === 'block' && request.cursor.target.blockId === PAGE_TITLE_BLOCK_ID) {
        const first = document.lineBlocks[0];
        if (!first) {
          completeDocumentEdit(request.id);
          return;
        }
        finish(
          onSaveSourceRange(first.lineNumber, first.lineNumber, `\n${first.raw}`),
          { lineNumber: first.lineNumber, mode: 'insert', characterOffset: 0 },
          '本文の先頭に行を追加しました',
        );
        return;
      }
      completeDocumentEdit(request.id);
      return;
    }

    const display = displayForBlock(document, request.cursor.target.blockId);
    const lineBlock = display?.type === 'line' ? display.line : undefined;
    const node = document.navigableNodes.find(
      (candidate) => candidate.id === request.cursor.target.blockId,
    );
    const cursorOffset = request.cursor.characterOffset ?? 0;
    const sourceOffset = lineBlock
      ? lineInsertionOffset(lineBlock, cursorOffset, 'beforeCursor')
      : 0;
    const afterSourceOffset = lineBlock
      ? lineInsertionOffset(lineBlock, cursorOffset, 'afterCursor')
      : 0;
    const currentSource = sourceForDisplay(document, range.startLine, range.endLine);

    const visualCharacterRange = () => {
      const selection = request.selection;
      if (
        !selection ||
        selection.shape === 'line' ||
        selection.anchor.target.kind !== 'block' ||
        selection.head.target.kind !== 'block' ||
        selection.anchor.target.blockId !== selection.head.target.blockId ||
        !lineBlock
      ) return undefined;
      const start = Math.min(
        selection.anchor.characterOffset ?? 0,
        selection.head.characterOffset ?? 0,
      );
      const end = Math.max(
        selection.anchor.characterOffset ?? 0,
        selection.head.characterOffset ?? 0,
      );
      return {
        start: lineInsertionOffset(lineBlock, start, 'beforeCursor'),
        end: lineInsertionOffset(lineBlock, end, 'afterCursor'),
        visibleStart: start,
      };
    };

    if (request.action === 'yankLine' || request.action === 'yankSelection') {
      const characterRange = request.action === 'yankSelection' ? visualCharacterRange() : undefined;
      const nextRegister: VimRegister = characterRange
        ? {
          text: lineBlock!.raw.slice(characterRange.start, characterRange.end),
          linewise: false,
        }
        : { text: currentSource, linewise: true };
      writeClipboard(nextRegister);
      completeDocumentEdit(request.id, { register: nextRegister, announcement: 'ヤンクしました' });
      return;
    }

    if (request.action === 'indentLine' || request.action === 'outdentLine') {
      if (!lineBlock || !['list', 'task', 'paragraph'].includes(lineBlock.kind)) {
        completeDocumentEdit(request.id);
        return;
      }
      // Keep normal-mode Tab aligned with insert-mode Tab: one level is always
      // two spaces, regardless of the list marker's source width.
      const indentStep = 2;
      const nextRaw = request.action === 'indentLine'
        ? `${' '.repeat(indentStep)}${lineBlock.raw}`
        : removeLeadingIndent(lineBlock.raw, lineBlock.indentStep || indentStep);
      const nextIndent = request.action === 'indentLine'
        ? lineBlock.indent + indentStep
        : Math.max(0, lineBlock.indent - (lineBlock.indentStep || indentStep));
      const numberedRaw = renumberOrderedListItem(
        nextRaw,
        nextIndent,
        document.lineBlocks.slice(0, range.startLine - 1),
      );
      if (numberedRaw === lineBlock.raw) {
        completeDocumentEdit(request.id);
        return;
      }
      finish(
        onSaveSourceRange(range.startLine, range.endLine, numberedRaw),
        {
          lineNumber: range.startLine,
          mode: 'normal',
          characterOffset: cursorOffset,
        },
        request.action === 'indentLine' ? '行をインデントしました' : '行をアウトデントしました',
      );
      return;
    }

    if (request.action === 'openAbove' || request.action === 'openBelow') {
      const above = request.action === 'openAbove';
      const lineNumber = above ? range.startLine : range.endLine;
      const raw = document.lineBlocks[lineNumber - 1]?.raw ?? '';
      const sourceBlock = document.lineBlocks[lineNumber - 1];
      const inserted = sourceBlock ? nextLinePrefix(sourceBlock) : '';
      finish(
        onSaveSourceRange(
          lineNumber,
          lineNumber,
          above ? `\n${raw}` : `${raw}\n${inserted}`,
        ),
        { lineNumber: above ? lineNumber : lineNumber + 1, mode: 'insert', characterOffset: 0 },
        above ? '上に行を追加しました' : '下に行を追加しました',
      );
      return;
    }

    if (
      request.action === 'deleteLine' ||
      (request.action === 'deleteSelection' && !visualCharacterRange())
    ) {
      const nextRegister = { text: currentSource, linewise: true };
      writeClipboard(nextRegister);
      finish(
        onDeleteSourceRange(range.startLine, range.endLine),
        // `deleteSourceRange` has already restored the cursor against the
        // parsed post-delete document. Do not replace it here with the now
        // deleted source line, which can fall back to the page title.
        undefined,
        '行を削除しました',
      );
      useCursorStore.setState({ register: nextRegister });
      return;
    }

    if (request.action === 'changeLine') {
      const nextRegister = { text: currentSource, linewise: true };
      writeClipboard(nextRegister);
      finish(
        onSaveSourceRange(range.startLine, range.endLine, ''),
        { lineNumber: range.startLine, mode: 'insert', characterOffset: 0 },
        '行を変更します',
      );
      useCursorStore.setState({ register: nextRegister });
      return;
    }

    if (request.action === 'deleteSelection' || request.action === 'changeSelection') {
      const characterRange = visualCharacterRange();
      if (!characterRange || !lineBlock) {
        completeDocumentEdit(request.id);
        return;
      }
      const removed = lineBlock.raw.slice(characterRange.start, characterRange.end);
      const nextRaw = lineBlock.raw.slice(0, characterRange.start) + lineBlock.raw.slice(characterRange.end);
      const nextRegister = { text: removed, linewise: false };
      writeClipboard(nextRegister);
      finish(
        onSaveSourceRange(range.startLine, range.endLine, nextRaw),
        {
          lineNumber: range.startLine,
          mode: request.action === 'changeSelection' ? 'insert' : 'normal',
          characterOffset: characterRange.visibleStart,
        },
        request.action === 'changeSelection' ? '選択範囲を変更します' : '選択範囲を削除しました',
      );
      useCursorStore.setState({ register: nextRegister });
      return;
    }

    if (request.action === 'pasteAfter' || request.action === 'pasteBefore') {
      const pasteRegister: VimRegister | undefined = request.text !== undefined
        ? { text: request.text, linewise: false }
        : register;
      if (!pasteRegister || !display) {
        completeDocumentEdit(request.id);
        return;
      }
      const characterRange = request.selection ? visualCharacterRange() : undefined;
      if (characterRange && lineBlock) {
        const nextRaw = lineBlock.raw.slice(0, characterRange.start) +
          pasteRegister.text +
          lineBlock.raw.slice(characterRange.end);
        finish(
          onSaveSourceRange(range.startLine, range.endLine, nextRaw),
          { lineNumber: range.startLine, mode: 'normal', characterOffset: characterRange.visibleStart },
          '選択範囲へ貼り付けました',
        );
        return;
      }
      if (pasteRegister.linewise) {
        const anchorLine = request.action === 'pasteBefore' ? range.startLine : range.endLine;
        const raw = document.lineBlocks[anchorLine - 1]?.raw ?? '';
        const replacement = request.action === 'pasteBefore'
          ? `${pasteRegister.text}\n${raw}`
          : `${raw}\n${pasteRegister.text}`;
        finish(
          onSaveSourceRange(anchorLine, anchorLine, replacement),
          {
            lineNumber: request.action === 'pasteBefore' ? range.startLine : range.endLine + 1,
            mode: 'normal',
          },
          '貼り付けました',
        );
        return;
      }
      if (!lineBlock) {
        completeDocumentEdit(request.id);
        return;
      }
      const insertion = request.action === 'pasteBefore' ? sourceOffset : afterSourceOffset;
      const nextRaw = lineBlock.raw.slice(0, insertion) + pasteRegister.text + lineBlock.raw.slice(insertion);
      finish(
        onSaveSourceRange(range.startLine, range.endLine, nextRaw),
        { lineNumber: range.startLine, mode: 'normal', characterOffset: cursorOffset },
        '貼り付けました',
      );
      return;
    }

    if (request.action === 'joinNextLine') {
      const selectedLines = request.selection && range.endLine > range.startLine
        ? document.lineBlocks.slice(range.startLine - 1, range.endLine)
        : undefined;
      if (selectedLines && selectedLines.length > 1) {
        finish(
          onSaveSourceRange(
            range.startLine,
            range.endLine,
            selectedLines.slice(1).reduce(
              (joined, line) => joinLineSources(joined, line.raw),
              selectedLines[0].raw,
            ),
          ),
          { lineNumber: range.startLine, mode: 'normal', characterOffset: cursorOffset },
          '選択行を結合しました',
        );
        return;
      }
      const nextDisplayIndex = display
        ? document.displayBlocks.findIndex((candidate) => candidate.id === display.id) + 1
        : -1;
      const nextDisplay = document.displayBlocks[nextDisplayIndex];
      if (!lineBlock || nextDisplay?.type !== 'line') {
        completeDocumentEdit(request.id);
        return;
      }
      finish(
        onSaveSourceRange(
          range.startLine,
          nextDisplay.endLine,
          joinLineSources(lineBlock.raw, nextDisplay.line.raw),
        ),
        { lineNumber: range.startLine, mode: 'normal', characterOffset: cursorOffset },
        '次の行と結合しました',
      );
      return;
    }

    if (!lineBlock) {
      completeDocumentEdit(request.id);
      return;
    }

    let start = sourceOffset;
    let end = afterSourceOffset;
    let enterInsert = false;
    if (request.action === 'deleteCharacterBefore') {
      const previous = Math.max(cursorOffset - 1, 0);
      start = lineInsertionOffset(lineBlock, previous, 'beforeCursor');
      end = sourceOffset;
    } else if (request.action === 'deleteToEnd' || request.action === 'changeToEnd') {
      end = lineBlock.raw.length;
      enterInsert = request.action === 'changeToEnd';
    } else if (request.action === 'deleteWord' || request.action === 'changeWord' || request.action === 'yankWord') {
      const nextWord = node?.wordStarts?.find((offset) => offset > cursorOffset) ?? node?.cursorLength ?? cursorOffset;
      end = lineInsertionOffset(lineBlock, nextWord, 'beforeCursor');
      enterInsert = request.action === 'changeWord';
    } else if (request.action === 'yankToEnd') {
      end = lineBlock.raw.length;
    } else if (request.action === 'substituteCharacter') {
      enterInsert = true;
    }

    if (request.action === 'yankWord' || request.action === 'yankToEnd') {
      const nextRegister = { text: lineBlock.raw.slice(start, end), linewise: false };
      writeClipboard(nextRegister);
      completeDocumentEdit(request.id, { register: nextRegister, announcement: 'ヤンクしました' });
      return;
    }

    let replacement = '';
    if (request.action === 'replaceCharacter') replacement = request.text ?? '';
    if (request.action === 'toggleCase') {
      const character = lineBlock.raw.slice(start, end);
      replacement = character === character.toLocaleUpperCase()
        ? character.toLocaleLowerCase()
        : character.toLocaleUpperCase();
    }
    const removed = lineBlock.raw.slice(start, end);
    const nextRaw = lineBlock.raw.slice(0, start) + replacement + lineBlock.raw.slice(end);
    const nextRegister = removed ? { text: removed, linewise: false } : undefined;
    finish(
      onSaveSourceRange(range.startLine, range.endLine, nextRaw),
      {
        lineNumber: range.startLine,
        mode: enterInsert ? 'insert' : 'normal',
        characterOffset: Math.max(request.action === 'deleteCharacterBefore' ? cursorOffset - 1 : cursorOffset, 0),
      },
      enterInsert ? '変更します' : '編集しました',
    );
    if (nextRegister) useCursorStore.setState({ register: nextRegister });
  }, [
    completeDocumentEdit,
    document,
    onDeleteSourceRange,
    onRedo,
    onSaveSourceRange,
    onUndo,
    pendingDocumentEdit,
    register,
  ]);

  return (
    <>
      <article ref={documentRef} className="document-view source-document line-source-document" aria-label={`${notePath}のMarkdown本文`}>
        <header className="note-header source-note-header">
          <div className="note-eyebrow">LIVE VAULT · {notePath}</div>
          <PageTitleBlock
            document={document}
            onRename={onRenameTitle}
            onConfirmEnter={confirmTitleEnter}
            selectAllOnFocus={selectTitleOnEnter}
          />
          <p>
            source-line blocks + structured Markdown · revision {revision.slice(0, 8)}
            <span className={`save-state save-state--${saveState.status}`} role="status">
              {saveState.status === 'saving' && ' · SAVING…'}
              {saveState.status === 'saved' && ' · SAVED'}
              {saveState.status === 'error' && ` · SAVE ERROR: ${saveState.message}`}
            </span>
          </p>
        </header>
        <div className="document-content">
          {document.displayBlocks.map((display, index) => {
            const previousDisplay = document.displayBlocks[index - 1];
            const previousIsEditingBlank =
              previousDisplay?.type === 'line' &&
              previousDisplay.line.kind === 'blank' &&
              mode === 'insert' &&
              cursor.target.kind === 'block' &&
              cursor.target.blockId === previousDisplay.id;
            // A structured block remains the active visual row while its
            // logical cursor is inside one of its cells.  Keeping this state
            // separate from source editing preserves both the block rail and
            // the cell highlight after Enter.
            const selected = cursor.target.blockId === display.id;
            const editing = cursor.target.kind === 'block' && selected && mode === 'insert';
            const isEditingLine = display.type === 'line' && editing;
            const visual = visualBlockState(display.id, mode, selection, document.navigableNodes);
            return display.type === 'line'
              ? (
              <LineBlock
                // Source line IDs are position-based for Vim navigation. Keep
                // image components keyed by their source instead, so inserting
                // or deleting a preceding line does not remount the media and
                // briefly return it to its loading placeholder.
                key={`${display.line.kind === 'image'
                  ? `image:${display.line.raw}:${document.displayBlocks
                    .slice(0, index)
                    .filter((candidate) => candidate.type === 'line' && candidate.line.kind === 'image' && candidate.line.raw === display.line.raw)
                    .length}`
                  : display.id}:${layoutRevision}`}
                block={display.line}
                previousLineBlock={previousDisplay?.type === 'line'
                  ? previousDisplay.line
                  : undefined}
                // Only an active source editor needs preceding rows (for
                // ordered-list indentation). Avoid copying an ever-growing
                // prefix for every normal line on every Draft update.
                precedingLineBlocks={isEditingLine
                  ? document.lineBlocks.slice(0, display.startLine - 1)
                  : noPrecedingLineBlocks}
                followsEditingBlank={previousIsEditingBlank}
                selected={selected}
                editing={editing}
                mode={mode}
                characterOffset={selected ? cursor.characterOffset : undefined}
                visual={visual}
                notePath={notePath}
                onSave={onSaveSourceRange}
              />
              )
              : (
              <StructuredBlock
                key={`${display.id}:${layoutRevision}`}
                display={display}
                document={document}
                source={document.lineBlocks
                  .slice(display.startLine - 1, display.endLine)
                  .map((line) => line.raw)
                  .join('\n')}
                selected={selected}
                editing={editing}
                mode={mode}
                visual={visual}
                notePath={notePath}
                onSave={onSaveSourceRange}
                onOpenNote={onOpenNote}
              />
              );
          })}
        </div>
      </article>
      <DocumentSearch document={document} />

      {expanded && (
        <div className="media-lightbox" role="dialog" aria-modal="true" data-testid="media-lightbox">
          <button
            className="lightbox-close"
            type="button"
            tabIndex={-1}
            onClick={() => runCommand({ type: 'escape' })}
          >
            ESC <span>閉じる</span>
          </button>
          <div className="source-lightbox-content">
            <LineContent block={expanded} notePath={notePath} />
          </div>
        </div>
      )}
    </>
  );
}
