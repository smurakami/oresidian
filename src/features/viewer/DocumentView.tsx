import { fixtureDocument, type DocumentNode } from '../../core/document';
import { useCursorStore } from '../../stores/cursorStore';
import { useLogicalFocus } from '../cursor/useLogicalFocus';
import { EditorSurface } from '../editor/EditorSurface';

function ConceptImage({ expanded = false }: { expanded?: boolean }) {
  return (
    <div className={expanded ? 'concept-image concept-image--expanded' : 'concept-image'}>
      <div className="concept-image__orb concept-image__orb--one" />
      <div className="concept-image__orb concept-image__orb--two" />
      <div className="concept-image__grid" />
      <span>LOGICAL</span>
      <strong>CURSOR</strong>
    </div>
  );
}

function BlockShell({ node, children }: { node: DocumentNode; children: React.ReactNode }) {
  const target = useCursorStore((state) => state.cursor.target);
  const mode = useCursorStore((state) => state.mode);
  const selectBlock = useCursorStore((state) => state.selectBlock);
  const isSelected = target.kind === 'block' && target.blockId === node.id;

  return (
    <section
      className={`document-block document-block--${node.kind}${isSelected ? ' is-selected' : ''}`}
      data-block-id={node.id}
      data-cursor={isSelected ? 'true' : 'false'}
      data-mode={isSelected ? mode : undefined}
      tabIndex={-1}
      aria-current={isSelected ? 'true' : undefined}
      aria-label={`${node.kind} block`}
      onPointerDown={(event) => {
        if (event.button !== 0 || mode === 'insert') return;
        if (event.target instanceof Element && event.target.closest('[data-cell]')) return;
        selectBlock(node.id);
      }}
    >
      <span className="block-rail" aria-hidden="true" />
      {children}
    </section>
  );
}

function ParagraphBlock({ node }: { node: Extract<DocumentNode, { kind: 'paragraph' }> }) {
  const cursor = useCursorStore((state) => state.cursor);
  const mode = useCursorStore((state) => state.mode);
  const editableValues = useCursorStore((state) => state.editableValues);
  const updateEditableValue = useCursorStore((state) => state.updateEditableValue);
  const runCommand = useCursorStore((state) => state.runCommand);
  const isEditing =
    mode === 'insert' &&
    cursor.target.kind === 'block' &&
    cursor.target.blockId === node.id;
  const value = editableValues[node.id] ?? node.text;

  return (
    <BlockShell node={node}>
      {isEditing ? (
        <EditorSurface
          value={value}
          label="Markdown本文を編集"
          onChange={(next) => updateEditableValue(node.id, next)}
          onEscape={() => runCommand({ type: 'escape' })}
        />
      ) : (
        <p>{value}</p>
      )}
    </BlockShell>
  );
}

function LinkBlock({ node }: { node: Extract<DocumentNode, { kind: 'link' }> }) {
  const openNote = useCursorStore((state) => state.openNote);
  return (
    <BlockShell node={node}>
      <button
        type="button"
        className="link-block__action"
        tabIndex={-1}
        aria-label={`${node.label}を開く`}
        onClick={() => openNote(node.target)}
      >
      <div className="link-block__icon" aria-hidden="true">↗</div>
      <div>
        <strong>{node.label}</strong>
        <p>{node.description}</p>
      </div>
      <kbd>Enter</kbd>
      </button>
    </BlockShell>
  );
}

function TaskBlock({ node }: { node: Extract<DocumentNode, { kind: 'task' }> }) {
  const checked = useCursorStore((state) => state.taskChecked[node.id]);
  return (
    <BlockShell node={node}>
      <span className={`task-check${checked ? ' is-checked' : ''}`} aria-hidden="true">
        {checked ? '✓' : ''}
      </span>
      <span className={checked ? 'task-label is-checked' : 'task-label'}>{node.text}</span>
      <kbd>x</kbd>
    </BlockShell>
  );
}

function ImageBlock({ node }: { node: Extract<DocumentNode, { kind: 'image' }> }) {
  return (
    <BlockShell node={node}>
      <figure>
        <ConceptImage />
        <figcaption>{node.caption}</figcaption>
      </figure>
    </BlockShell>
  );
}

function TableBlock({ node }: { node: Extract<DocumentNode, { kind: 'table' }> }) {
  const cursor = useCursorStore((state) => state.cursor);
  const mode = useCursorStore((state) => state.mode);
  const editableValues = useCursorStore((state) => state.editableValues);
  const updateEditableValue = useCursorStore((state) => state.updateEditableValue);
  const runCommand = useCursorStore((state) => state.runCommand);
  const selectTableCell = useCursorStore((state) => state.selectTableCell);

  return (
    <BlockShell node={node}>
      <div className="table-heading">
        <span>PROJECT DATABASE</span>
        <small>2 records</small>
      </div>
      <table>
        <thead>
          <tr>{node.columns.map((column) => <th key={column}>{column}</th>)}</tr>
        </thead>
        <tbody>
          {node.rows.map((row, rowIndex) => (
            <tr key={row.join(':')}>
              {row.map((value, columnIndex) => {
                const isSelected =
                  cursor.target.kind === 'tableCell' &&
                  cursor.target.blockId === node.id &&
                  cursor.target.row === rowIndex &&
                  cursor.target.column === columnIndex;
                const key = `${node.id}:${rowIndex}:${columnIndex}`;
                const currentValue = editableValues[key] ?? value;
                const isEditing = isSelected && mode === 'insert';
                return (
                  <td
                    key={key}
                    className={isSelected ? 'is-selected' : undefined}
                    data-cursor={isSelected ? 'true' : 'false'}
                    data-cell={`${rowIndex}:${columnIndex}`}
                    tabIndex={-1}
                    aria-selected={isSelected}
                    onPointerDown={(event) => {
                      if (event.button === 0) {
                        selectTableCell(node.id, rowIndex, columnIndex);
                      }
                    }}
                  >
                    {isEditing ? (
                      <EditorSurface
                        value={currentValue}
                        label={`${rowIndex + 1}行${columnIndex + 1}列を編集`}
                        onChange={(next) => updateEditableValue(key, next)}
                        onEscape={() => runCommand({ type: 'escape' })}
                      />
                    ) : currentValue}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="table-help">Enterで表に入る · hjklでセル移動 · Escで本文へ戻る</p>
    </BlockShell>
  );
}

function renderNode(node: DocumentNode) {
  switch (node.kind) {
    case 'paragraph':
      return <ParagraphBlock key={node.id} node={node} />;
    case 'link':
      return <LinkBlock key={node.id} node={node} />;
    case 'task':
      return <TaskBlock key={node.id} node={node} />;
    case 'image':
      return <ImageBlock key={node.id} node={node} />;
    case 'table':
      return <TableBlock key={node.id} node={node} />;
  }
}

export function DocumentView() {
  useLogicalFocus();
  const expandedBlockId = useCursorStore((state) => state.expandedBlockId);
  const runCommand = useCursorStore((state) => state.runCommand);
  const image = fixtureDocument.find(
    (node) => node.id === expandedBlockId && node.kind === 'image',
  );

  return (
    <>
      <article className="document-view" aria-label="固定Markdownドキュメント">
        <header className="note-header">
          <div className="note-eyebrow">PHASE 0 · WALKING SKELETON</div>
          <h1>Logical Cursor Spike</h1>
          <p>マウスを使わず、異なる種類のコンテンツをひと続きに操作する。</p>
        </header>
        <div className="document-content">{fixtureDocument.map(renderNode)}</div>
      </article>

      {image?.kind === 'image' && (
        <div
          className="media-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={image.alt}
          data-testid="media-lightbox"
        >
          <button
            className="lightbox-close"
            type="button"
            tabIndex={-1}
            onClick={() => runCommand({ type: 'escape' })}
          >
            ESC <span>閉じる</span>
          </button>
          <ConceptImage expanded />
          <p>{image.caption}</p>
        </div>
      )}
    </>
  );
}
