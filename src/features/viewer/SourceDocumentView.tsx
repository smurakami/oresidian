import {
  createElement,
  Fragment,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  BlockContent,
  DefinitionContent,
  List,
  ListItem,
  PhrasingContent,
  Table,
  TableCell,
} from 'mdast';
import YAML from 'yaml';
import {
  frontmatterProperties,
  displayWikiLinks,
  tableCellSource,
  type MarkdownBlock,
  type ParsedMarkdown,
} from '../../core/markdown';
import { openExternalUrl, openMedia, resolveMediaUrl } from '../../ipc/vault';
import { useCursorStore } from '../../stores/cursorStore';
import { useLogicalFocus } from '../cursor/useLogicalFocus';
import { EditorSurface } from '../editor/EditorSurface';

type SourceDocumentViewProps = {
  document: ParsedMarkdown;
  notePath: string;
  revision: string;
};

function useResolvedMedia(notePath: string, mediaPath: string) {
  const [state, setState] = useState<
    { status: 'loading' } | { status: 'ready'; url: string } | { status: 'error'; message: string }
  >({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    resolveMediaUrl(notePath, mediaPath)
      .then((media) => {
        if (!cancelled) setState({ status: 'ready', url: media.assetUrl });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ status: 'error', message: String(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [mediaPath, notePath]);

  return state;
}

function embeddedMediaKind(path: string) {
  const extension = path.split('.').at(-1)?.toLowerCase();
  if (['m4v', 'mkv', 'mov', 'mp4', 'ogv', 'webm'].includes(extension ?? '')) return 'video';
  if (['aac', 'flac', 'm4a', 'mp3', 'oga', 'ogg', 'opus', 'wav'].includes(extension ?? '')) return 'audio';
  return 'image';
}

export function MediaImage({
  notePath,
  path,
  alt,
  title,
  width,
}: {
  notePath: string;
  path: string;
  alt?: string;
  title?: string | null;
  width?: string;
}) {
  const media = useResolvedMedia(notePath, path);
  if (media.status === 'loading') {
    return <span className="source-media source-media--loading">画像を読み込んでいます…</span>;
  }
  if (media.status === 'error') {
    return (
      <span className="source-media source-media--error" title={media.message}>
        画像を解決できません: <code>{path}</code>
      </span>
    );
  }
  const kind = embeddedMediaKind(path);
  if (kind === 'video') {
    return <video className="source-media source-media--video" controls preload="metadata" src={media.url} title={title ?? undefined} />;
  }
  if (kind === 'audio') {
    return <audio className="source-media source-media--audio" controls preload="metadata" src={media.url} title={title ?? undefined} />;
  }
  return (
    <img
      className="source-media"
      src={media.url}
      alt={alt || path}
      title={title ?? undefined}
      style={width ? { maxWidth: `${Number.parseInt(width, 10)}px` } : undefined}
    />
  );
}

function WikiText({ value, notePath }: { value: string; notePath: string }) {
  const openNote = useCursorStore((state) => state.openNote);
  const parts = value.split(/(%%.*?%%|!?\[\[[^\]]+\]\])/g);
  return parts.map((part, index) => {
    if (!part) return null;
    if (part.startsWith('%%') && part.endsWith('%%')) return null;
    const embed = part.match(/^!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/);
    if (embed) {
      return (
        <MediaImage
          key={`${part}-${index}`}
          notePath={notePath}
          path={embed[1]}
          alt={embed[1]}
          width={embed[2]}
        />
      );
    }
    const link = part.match(/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/);
    if (link) {
      return (
        <button
          type="button"
          className="wiki-link"
          tabIndex={-1}
          key={`${part}-${index}`}
          data-target={link[1]}
          aria-label={`${link[2] ?? link[1]}を開く`}
          onClick={() => openNote(link[1])}
        >
          {link[2] ?? link[1]}
        </button>
      );
    }
    return <Fragment key={`${index}-${part.slice(0, 8)}`}>{part}</Fragment>;
  });
}

function MarkdownLink({
  url,
  title,
  notePath,
  children,
}: {
  url: string;
  title?: string | null;
  notePath: string;
  children: ReactNode;
}) {
  const external = /^https?:\/\//i.test(url);
  return (
    <a
      href={url}
      title={title ?? undefined}
      onClick={(event) => {
        event.preventDefault();
        void (external ? openExternalUrl(url) : openMedia(notePath, url));
      }}
    >
      {children}
    </a>
  );
}

export function InlineNodes({ nodes, notePath }: { nodes: PhrasingContent[]; notePath: string }) {
  return nodes.map((node, index): ReactNode => {
    const key = `${node.type}-${node.position?.start.offset ?? index}`;
    switch (node.type) {
      case 'text':
        return <WikiText key={key} value={node.value} notePath={notePath} />;
      case 'strong':
        return <strong key={key}><InlineNodes nodes={node.children} notePath={notePath} /></strong>;
      case 'emphasis':
        return <em key={key}><InlineNodes nodes={node.children} notePath={notePath} /></em>;
      case 'delete':
        return <del key={key}><InlineNodes nodes={node.children} notePath={notePath} /></del>;
      case 'inlineCode':
        return <code key={key}>{node.value}</code>;
      case 'break':
        return <br key={key} />;
      case 'link':
        return (
          <MarkdownLink key={key} url={node.url} title={node.title} notePath={notePath}>
            <InlineNodes nodes={node.children} notePath={notePath} />
          </MarkdownLink>
        );
      case 'image':
        return (
          <MediaImage
            key={key}
            notePath={notePath}
            path={node.url}
            alt={node.alt ?? undefined}
            title={node.title}
          />
        );
      case 'footnoteReference':
        return <sup key={key}><a href={`#footnote-${node.identifier}`}>[{node.label ?? node.identifier}]</a></sup>;
      case 'inlineMath':
        return <code className="math-inline" key={key}>{node.value}</code>;
      case 'html':
        return <code className="html-source" key={key}>{node.value}</code>;
      default:
        return null;
    }
  });
}

function TableCellView({ cell, notePath }: { cell: TableCell; notePath: string }) {
  return <InlineNodes nodes={cell.children} notePath={notePath} />;
}

function EditableTableCell({
  value,
  label,
  initialCursorOffset,
  initialHeight,
  onCommit,
}: {
  value: string;
  label: string;
  initialCursorOffset: number;
  initialHeight?: number;
  onCommit: (value: string) => Promise<boolean>;
}) {
  const valueRef = useRef(value);
  const savingRef = useRef(false);
  const runCommand = useCursorStore((state) => state.runCommand);
  return (
    <div
      className="table-cell-editor"
      style={initialHeight === undefined ? undefined : { height: `${initialHeight}px` }}
    >
      <EditorSurface
        value={value}
        label={label}
        initialCursorOffset={initialCursorOffset}
        onChange={(next) => {
          valueRef.current = next;
        }}
        onEscape={() => {
          if (savingRef.current) return;
          savingRef.current = true;
          void onCommit(valueRef.current).then((saved) => {
            savingRef.current = false;
            if (saved) runCommand({ type: 'escape' });
          });
        }}
      />
    </div>
  );
}

type TableViewProps = {
  table: Table;
  notePath: string;
  blockId: string;
  source?: string;
  onSaveCell?: (row: number, column: number, value: string) => Promise<boolean>;
};

type TableBodyCellProps = {
  cell?: TableCell;
  content?: ReactNode;
  notePath: string;
  row: number;
  column: number;
  header?: boolean;
  align?: 'left' | 'right' | 'center' | null;
  selected: boolean;
  editing: boolean;
  sourceValue: string;
  initialCursorOffset: number;
  onSelect: () => void;
  onSave: (value: string) => Promise<boolean>;
};

function TableBodyCell({
  cell,
  content,
  notePath,
  row,
  column,
  header = false,
  align,
  selected,
  editing,
  sourceValue,
  initialCursorOffset,
  onSelect,
  onSave,
}: TableBodyCellProps) {
  const cellRef = useRef<HTMLTableCellElement>(null);
  const contentHeightRef = useRef<number | undefined>(undefined);
  const CellElement = header ? 'th' : 'td';

  useLayoutEffect(() => {
    const element = cellRef.current;
    if (!element || editing) return undefined;
    const measure = () => {
      const style = getComputedStyle(element);
      const verticalInsets =
        Number.parseFloat(style.paddingTop) +
        Number.parseFloat(style.paddingBottom) +
        Number.parseFloat(style.borderTopWidth) +
        Number.parseFloat(style.borderBottomWidth);
      contentHeightRef.current = Math.max(element.getBoundingClientRect().height - verticalInsets, 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [editing]);

  return (
    <CellElement
      ref={cellRef}
      data-cell={header ? `header:${column}` : `${row}:${column}`}
      data-cursor={selected ? 'true' : 'false'}
      aria-selected={selected}
      tabIndex={-1}
      className={[
        row === -1 ? 'is-alignment-cell' : '',
        selected ? 'is-selected' : '',
        editing ? 'is-editing' : '',
      ].filter(Boolean).join(' ') || undefined}
      style={{ textAlign: align ?? undefined }}
      onPointerDown={(event) => {
        if (event.button === 0 && !editing) onSelect();
      }}
    >
      {editing
        ? (
          <EditableTableCell
            value={sourceValue}
            label={header
              ? `ヘッダ${column + 1}列を編集`
              : row === -1
                ? `配置指定${column + 1}列を編集`
              : `${row + 1}行${column + 1}列を編集`}
            initialCursorOffset={initialCursorOffset}
            initialHeight={contentHeightRef.current}
            onCommit={onSave}
          />
        )
        : content ?? (cell ? <TableCellView cell={cell} notePath={notePath} /> : null)}
    </CellElement>
  );
}

function TableView({ table, notePath, blockId, source, onSaveCell }: TableViewProps) {
  const cursor = useCursorStore((state) => state.cursor);
  const mode = useCursorStore((state) => state.mode);
  const insertPlacement = useCursorStore((state) => state.insertPlacement);
  const selectTableCell = useCursorStore((state) => state.selectTableCell);
  const header = table.children[0];
  const rows = table.children.slice(1);
  return (
    <div className="source-table-wrap">
      <table>
        <thead>
          <tr>
            {header?.children.map((cell, columnIndex) => {
              const selected =
                cursor.target.kind === 'tableCell' &&
                cursor.target.blockId === blockId &&
                cursor.target.row === -2 &&
                cursor.target.column === columnIndex;
              const editing = Boolean(selected && mode === 'insert' && source && onSaveCell);
              const sourceValue = source ? tableCellSource(source, -2, columnIndex) : '';
              return (
                <TableBodyCell
                  key={columnIndex}
                  cell={cell}
                  notePath={notePath}
                  row={-2}
                  column={columnIndex}
                  header
                  align={table.align?.[columnIndex]}
                  selected={selected}
                  editing={editing}
                  sourceValue={sourceValue}
                  initialCursorOffset={insertPlacement === 'afterCursor'
                    ? sourceValue.length
                    : 0}
                  onSelect={() => {
                    if (mode !== 'insert') selectTableCell(blockId, -2, columnIndex);
                  }}
                  onSave={(value) => onSaveCell?.(-2, columnIndex, value) ?? Promise.resolve(false)}
                />
              );
            })}
          </tr>
          {source && (
            <tr className="source-table-alignment-row">
              {header?.children.map((_cell, columnIndex) => {
                const selected =
                  cursor.target.kind === 'tableCell' &&
                  cursor.target.blockId === blockId &&
                  cursor.target.row === -1 &&
                  cursor.target.column === columnIndex;
                const editing = Boolean(selected && mode === 'insert' && onSaveCell);
                const sourceValue = tableCellSource(source, -1, columnIndex);
                return (
                  <TableBodyCell
                    key={columnIndex}
                    notePath={notePath}
                    row={-1}
                    column={columnIndex}
                    selected={selected}
                    editing={editing}
                    sourceValue={sourceValue}
                    initialCursorOffset={insertPlacement === 'afterCursor'
                      ? sourceValue.length
                      : 0}
                    content={<code className="source-table-alignment-value">{sourceValue}</code>}
                    onSelect={() => {
                      if (mode !== 'insert') selectTableCell(blockId, -1, columnIndex);
                    }}
                    onSave={(value) => onSaveCell?.(-1, columnIndex, value) ?? Promise.resolve(false)}
                  />
                );
              })}
            </tr>
          )}
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.children.map((cell, columnIndex) => {
                const selected =
                  cursor.target.kind === 'tableCell' &&
                  cursor.target.blockId === blockId &&
                  cursor.target.row === rowIndex &&
                  cursor.target.column === columnIndex;
                const editing = Boolean(selected && mode === 'insert' && source && onSaveCell);
                const sourceValue = source
                  ? tableCellSource(source, rowIndex, columnIndex)
                  : '';
                return (
                  <TableBodyCell
                    key={columnIndex}
                    cell={cell}
                    notePath={notePath}
                    row={rowIndex}
                    column={columnIndex}
                    align={table.align?.[columnIndex]}
                    selected={selected}
                    editing={editing}
                    sourceValue={sourceValue}
                    initialCursorOffset={insertPlacement === 'afterCursor'
                      ? sourceValue.length
                      : 0}
                    onSelect={() => {
                      if (mode !== 'insert') selectTableCell(blockId, rowIndex, columnIndex);
                    }}
                    onSave={(value) => onSaveCell?.(rowIndex, columnIndex, value) ?? Promise.resolve(false)}
                  />
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {onSaveCell && (
        <p className="source-table-help">
          Enter セル編集（ヘッダ・配置指定を含む） · i/a 前/後列追加 · O/o 上/下行追加 · dd 行削除 · dc 列削除
        </p>
      )}
    </div>
  );
}

function ListItemView({ item, notePath }: { item: ListItem; notePath: string }) {
  return (
    <li className={item.checked !== null && item.checked !== undefined ? 'task-list-item' : undefined}>
      {item.checked !== null && item.checked !== undefined && (
        <input
          type="checkbox"
          checked={item.checked}
          readOnly
          tabIndex={-1}
          aria-label={item.checked ? '完了済み' : '未完了'}
        />
      )}
      {item.children.map((child, index) => (
        <NestedBlock key={`${child.type}-${index}`} node={child} notePath={notePath} />
      ))}
    </li>
  );
}

function ListView({ list, notePath }: { list: List; notePath: string }) {
  const items = list.children.map((item, index) => (
    <ListItemView key={index} item={item} notePath={notePath} />
  ));
  return list.ordered
    ? <ol start={list.start ?? undefined}>{items}</ol>
    : <ul className={list.children.some((item) => item.checked != null) ? 'contains-task-list' : undefined}>{items}</ul>;
}

function CodeBlockView({ value, language }: { value: string; language?: string | null }) {
  return (
    <div className="code-block">
      {language && <span className="code-block-language">{language}</span>}
      <pre><code className={language ? `language-${language}` : undefined}>{value}</code></pre>
    </div>
  );
}

function NestedBlock({
  node,
  notePath,
}: {
  node: BlockContent | DefinitionContent;
  notePath: string;
}): ReactNode {
  if (node.type === 'paragraph') return <p><InlineNodes nodes={node.children} notePath={notePath} /></p>;
  if (node.type === 'list') return <ListView list={node} notePath={notePath} />;
  if (node.type === 'blockquote') {
    return <blockquote>{node.children.map((child, index) => <NestedBlock key={index} node={child} notePath={notePath} />)}</blockquote>;
  }
  if (node.type === 'code') return <CodeBlockView value={node.value} language={node.lang} />;
  if (node.type === 'heading') {
    return createElement(`h${node.depth}`, {}, <InlineNodes nodes={node.children} notePath={notePath} />);
  }
  if (node.type === 'thematicBreak') return <hr />;
  if (node.type === 'html') return <pre className="html-source">{node.value}</pre>;
  return null;
}

export function BlockContentView({
  block,
  notePath,
  tableSource,
  onSaveTableCell,
}: {
  block: MarkdownBlock;
  notePath: string;
  tableSource?: string;
  onSaveTableCell?: (row: number, column: number, value: string) => Promise<boolean>;
}) {
  const node = block.node;
  if (node.type === 'paragraph') return <p><InlineNodes nodes={node.children} notePath={notePath} /></p>;
  if (node.type === 'heading') {
    return createElement(`h${node.depth}`, {}, <InlineNodes nodes={node.children} notePath={notePath} />);
  }
  if (node.type === 'thematicBreak') return <hr />;
  if (node.type === 'blockquote') {
    return <blockquote>{node.children.map((child, index) => <NestedBlock key={index} node={child} notePath={notePath} />)}</blockquote>;
  }
  if (node.type === 'list') return <ListView list={node} notePath={notePath} />;
  if (node.type === 'table') {
    return (
      <TableView
        table={node}
        notePath={notePath}
        blockId={block.id}
        source={tableSource}
        onSaveCell={onSaveTableCell}
      />
    );
  }
  if (node.type === 'code') {
    return <CodeBlockView value={node.value} language={node.lang} />;
  }
  if (node.type === 'math') return <div className="math-block">{node.value}</div>;
  if (node.type === 'footnoteDefinition') {
    return (
      <aside className="footnote" id={`footnote-${node.identifier}`}>
        <sup>{node.label ?? node.identifier}</sup>
        {node.children.map((child, index) => <NestedBlock key={index} node={child} notePath={notePath} />)}
      </aside>
    );
  }
  if (node.type === 'html') return <pre className="html-source">{node.value}</pre>;
  return <pre>{JSON.stringify(node, null, 2)}</pre>;
}

function SourceBlockShell({ block, notePath }: { block: MarkdownBlock; notePath: string }) {
  const target = useCursorStore((state) => state.cursor.target);
  const mode = useCursorStore((state) => state.mode);
  const selectBlock = useCursorStore((state) => state.selectBlock);
  const selected = target.kind === 'block' && target.blockId === block.id;
  return (
    <section
      className={`document-block source-block source-block--${block.node.type}${selected ? ' is-selected' : ''}`}
      data-block-id={block.id}
      data-cursor={selected ? 'true' : 'false'}
      data-mode={selected ? mode : undefined}
      tabIndex={-1}
      aria-current={selected ? 'true' : undefined}
      onPointerDown={(event) => {
        if (event.button !== 0 || mode === 'insert') return;
        if (event.target instanceof Element && event.target.closest('[data-cell]')) return;
        selectBlock(block.id);
      }}
    >
      <span className="block-rail" aria-hidden="true" />
      <BlockContentView block={block} notePath={notePath} />
    </section>
  );
}

function FrontmatterCell({
  value,
  content,
  editValue,
  row,
  column,
  selected,
  editing,
  initialCursorOffset,
  onSelect,
  onSave,
}: {
  value: string;
  content?: ReactNode;
  editValue: string;
  row: number;
  column: number;
  selected: boolean;
  editing: boolean;
  initialCursorOffset: number;
  onSelect: () => void;
  onSave: (value: string) => Promise<boolean>;
}) {
  const cellRef = useRef<HTMLDivElement>(null);
  const contentHeightRef = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const element = cellRef.current;
    if (!element || editing) return undefined;
    const measure = () => {
      const style = getComputedStyle(element);
      const verticalInsets =
        Number.parseFloat(style.paddingTop) +
        Number.parseFloat(style.paddingBottom) +
        Number.parseFloat(style.borderTopWidth) +
        Number.parseFloat(style.borderBottomWidth);
      contentHeightRef.current = Math.max(element.getBoundingClientRect().height - verticalInsets, 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [editing]);
  return (
    <div
      ref={cellRef}
      className={`frontmatter-cell frontmatter-cell--${column === 0 ? 'key' : 'value'}${selected ? ' is-selected' : ''}`}
      data-cell={`${row}:${column}`}
      data-cursor={selected ? 'true' : 'false'}
      aria-selected={selected}
      role="cell"
      tabIndex={-1}
      onPointerDown={(event) => {
        if (event.button === 0 && !editing) onSelect();
      }}
    >
      {editing
        ? (
          <EditableTableCell
            value={editValue}
            label={`${row + 1}行${column === 0 ? 'プロパティ名' : '値'}を編集`}
            initialCursorOffset={initialCursorOffset}
            initialHeight={contentHeightRef.current}
            onCommit={onSave}
          />
        )
        : ((content ?? value) || '—')}
    </div>
  );
}

export function FrontmatterCard({
  document,
  notePath,
  blockId,
  source,
  onSaveCell,
}: {
  document: ParsedMarkdown;
  notePath: string;
  blockId?: string;
  source?: string;
  onSaveCell?: (row: number, column: number, value: string) => Promise<boolean>;
}) {
  const properties = useMemo(() => {
    if (source) return frontmatterProperties(source);
    const yaml = document.root.children.find((node) => node.type === 'yaml');
    if (!yaml || yaml.type !== 'yaml') return [];
    try {
      return Object.entries(YAML.parse(yaml.value) as Record<string, unknown>).map(([key, value]) => ({
        key,
        value,
        displayValue: Array.isArray(value) ? value.join(', ') : String(value),
        editValue: YAML.stringify(value, { collectionStyle: 'flow' }).trim(),
      }));
    } catch {
      return [{ key: 'frontmatter', value: yaml.value, displayValue: yaml.value, editValue: yaml.value }];
    }
  }, [document, source]);
  const cursor = useCursorStore((state) => state.cursor);
  const mode = useCursorStore((state) => state.mode);
  const insertPlacement = useCursorStore((state) => state.insertPlacement);
  const selectTableCell = useCursorStore((state) => state.selectTableCell);
  const setTableCellLinks = useCursorStore((state) => state.setTableCellLinks);
  useEffect(() => {
    if (!blockId) return;
    const cellLinks = Object.fromEntries(properties.flatMap((property, row) => {
      const target = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/.exec(property.displayValue)?.[1];
      return target ? [[`${row}:1`, target]] : [];
    }));
    setTableCellLinks(blockId, Object.keys(cellLinks).length ? cellLinks : undefined);
    return () => setTableCellLinks(blockId);
  }, [blockId, properties, setTableCellLinks]);
  if (properties.length === 0) return null;
  return (
    <div className="frontmatter-wrap">
      <div className="frontmatter-card" role="table" aria-label="ページプロパティ">
        {properties.map((property, row) => (
          <div className="frontmatter-row" role="row" key={property.key}>
            {[property.key, property.displayValue].map((value, column) => {
              const editValue = column === 0 ? property.key : property.editValue;
              const displayValue = column === 1 ? property.displayValue : property.key;
              const selected = Boolean(
                blockId &&
                cursor.target.kind === 'tableCell' &&
                cursor.target.blockId === blockId &&
                cursor.target.row === row &&
                cursor.target.column === column,
              );
              const editing = Boolean(selected && mode === 'insert' && onSaveCell);
              return (
                <FrontmatterCell
                  key={column}
                  value={column === 1 ? displayWikiLinks(value) : value}
                  content={column === 1 ? <WikiText value={displayValue} notePath={notePath} /> : undefined}
                  editValue={editValue}
                  row={row}
                  column={column}
                  selected={selected}
                  editing={editing}
                  initialCursorOffset={insertPlacement === 'afterCursor' ? editValue.length : 0}
                  onSelect={() => {
                    if (blockId && mode !== 'insert') selectTableCell(blockId, row, column);
                  }}
                  onSave={(next) => onSaveCell?.(row, column, next) ?? Promise.resolve(false)}
                />
              );
            })}
          </div>
        ))}
      </div>
      {onSaveCell && (
        <p className="frontmatter-help source-table-help">i/a セル先頭/末尾編集 · Enter セル編集 · O/o 上/下プロパティ追加 · dd プロパティ削除</p>
      )}
    </div>
  );
}

export function SourceDocumentView({ document, notePath, revision }: SourceDocumentViewProps) {
  useLogicalFocus();
  const expandedBlockId = useCursorStore((state) => state.expandedBlockId);
  const runCommand = useCursorStore((state) => state.runCommand);
  const expandedBlock = document.blocks.find((block) => block.id === expandedBlockId);

  return (
    <>
      <article className="document-view source-document" aria-label={`${notePath}のMarkdown本文`}>
        <header className="note-header source-note-header">
          <div className="note-eyebrow">LIVE VAULT · {notePath}</div>
          <h1>{document.title}</h1>
          <p>Markdown source · revision {revision.slice(0, 8)}</p>
        </header>
        <FrontmatterCard document={document} notePath={notePath} />
        <div className="document-content">
          {document.blocks.map((block) => (
            <SourceBlockShell key={block.id} block={block} notePath={notePath} />
          ))}
        </div>
      </article>

      {expandedBlock && (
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
            <BlockContentView block={expandedBlock} notePath={notePath} />
          </div>
        </div>
      )}
    </>
  );
}
