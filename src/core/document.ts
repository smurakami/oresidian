import { bigWordBoundaries, simpleWordBoundaries } from './cursor';

export type ParagraphNode = {
  id: string;
  kind: 'paragraph';
  text: string;
};

export type LinkNode = {
  id: string;
  kind: 'link';
  label: string;
  target: string;
  description: string;
};

export type TaskNode = {
  id: string;
  kind: 'task';
  text: string;
  checked: boolean;
};

export type ImageNode = {
  id: string;
  kind: 'image';
  alt: string;
  caption: string;
};

export type TableNode = {
  id: string;
  kind: 'table';
  columns: string[];
  rows: string[][];
};

export type DocumentNode =
  | ParagraphNode
  | LinkNode
  | TaskNode
  | ImageNode
  | TableNode;

export const fixtureDocument: DocumentNode[] = [
  {
    id: 'intro',
    kind: 'paragraph',
    text: 'これは論理カーソルのための固定ドキュメントです。DOMのフォーカス位置とは独立して、すべての要素を同じキーで辿れます。',
  },
  {
    id: 'project-link',
    kind: 'link',
    label: '[[声優プロジェクト]]',
    target: 'Projects/声優プロジェクト.md',
    description: 'Wikiリンクも本文と同じ移動経路に含まれます。',
  },
  {
    id: 'first-task',
    kind: 'task',
    text: '論理カーソルの縦切りを検証する',
    checked: false,
  },
  {
    id: 'concept-image',
    kind: 'image',
    alt: '森とノートを抽象化したプレースホルダー画像',
    caption: 'Enterで拡大し、Escで本文へ戻ります。',
  },
  {
    id: 'project-table',
    kind: 'table',
    columns: ['項目', '状態', '担当'],
    rows: [
      ['カーソル', '進行中', 'Core'],
      ['Vault読込', '次の段階', 'Rust'],
    ],
  },
  {
    id: 'outro',
    kind: 'paragraph',
    text: '表の端からさらに移動すると、論理カーソルは自然に本文へ戻ります。',
  },
];

export const fixtureNavigableNodes = fixtureDocument.map((node) => {
  const text = node.kind === 'paragraph' ? node.text : undefined;
  const words = text === undefined ? undefined : simpleWordBoundaries(text);
  const WORDS = text === undefined ? undefined : bigWordBoundaries(text);
  return {
    id: node.id,
    kind: node.kind,
    linkTarget: node.kind === 'link' ? node.target : undefined,
    editable: node.kind === 'paragraph' || node.kind === 'table',
    cursorLength: text === undefined ? undefined : Array.from(text).length,
    cursorText: text,
    wordStarts: words?.starts,
    wordEnds: words?.ends,
    bigWordStarts: WORDS?.starts,
    bigWordEnds: WORDS?.ends,
    tableDimensions: node.kind === 'table'
      ? { rows: node.rows.length, columns: node.columns.length }
      : undefined,
    tableHeader: node.kind === 'table' ? true : undefined,
  };
});

export function getNode(nodes: DocumentNode[], blockId: string) {
  return nodes.find((node) => node.id === blockId);
}
