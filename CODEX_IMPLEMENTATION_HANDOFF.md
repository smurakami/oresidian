# Vimネイティブ・Markdown Vaultアプリ 実装引き継ぎ資料

文書状態: Draft v0.1  
対象: Codex / 実装担当者  
最終更新: 2026-08-08  
優先プラットフォーム: macOS

実装・テストでは、匿名化したfixtureのみを使用し、個人用または業務用Vaultの構造・設定・内容をリポジトリに含めない。

## 1. 目的

Obsidian Vaultをそのまま利用でき、Markdown本文、リンク、画像、動画、タスク、クエリ結果、データベース表を、マウスへ持ち替えず一貫したVim風操作で閲覧・編集できるローカルファーストのデスクトップアプリを作る。

このプロダクトの差別化要因は「Vimキーバインドがあること」だけではない。ブラウザのDOMフォーカスや個別ウィジェットのフォーカスを操作モデルにせず、アプリが所有する単一の論理カーソルを使って、本文から埋め込み要素や表へ連続的に移動・操作できることを最重要要件とする。

## 2. 背景

ObsidianのLive Previewでは、カーソルがBaseやコードブロックへ入るとソースが展開される。閲覧ビューではマウス中心になり、本文のテキストカーソルから埋め込みBaseのセル選択へ自然に移れない。既存のVim拡張や他製品も、本文とデータベースグリッドで選択状態が分断される。

ユーザーが求める体験は次の連続操作である。

```text
本文を j/k で移動
  → 画像・動画・クエリ結果へ到達
  → 同じ論理カーソルで要素を選択
  → Enterで開く／再生／表へ入る
  → hjklで行・列を移動
  → Escで表を抜けて本文へ戻る
```

Reactの経験を活かして早くMVPを成立させるため、Tauri 2 + Reactを採用する。React/DOMの標準フォーカスには依存せず、独自カーソルとモード状態をアプリ層に置く。

## 3. ユーザー要件

### 必須

- ローカルのObsidian Vaultをフォルダとして開ける。
- アプリで作成する新規ノートは、例外なくVaultの`Inbox/`直下へ保存する。サブフォルダへ自動振り分けしない。
- Markdownファイルを正本として読み書きする。アプリ固有DBへロックインしない。
- Normal / Insert / VisualのVim風モードを持つ。
- `h j k l`、`gg`、`G`、`w`、`b`、`Enter`、`Esc`、`/`などで主要操作を完結できる。
- 本文、リンク、チェックボックス、画像、動画、クエリ結果、表の行・セルを単一の論理カーソルモデルで移動できる。
- `[[Wikiリンク]]`、`![[埋め込み]]`、frontmatter、タグ、タスクを解釈する。
- Markdown内の画像・動画を表示し、キーボードで選択・開閉・再生できる。
- frontmatter等を索引化し、LIST / TABLE / TASK相当のデータベースビューを表示する。
- 表から元ノートを開き、許可された項目を編集できる。
- SQLiteはMarkdownから再構築可能な派生索引とする。
- 外部エディタやObsidianによる変更を検知して画面と索引へ反映する。
- macOSで先に完成させ、Windowsへ展開可能な設計にする。

### 品質要件

- UI操作でマウスを必須にしない。
- 通常操作の入力応答を体感上即時にする。キー入力から選択表示までの目標は16 ms以内、検索結果の初回表示は一般的なVaultで200 ms以内。
- 1万ノート規模を初期性能目標とする。起動時に全ファイルを毎回解析せず、差分索引を使う。
- クラッシュや索引破損でもMarkdown原本を失わない。
- 保存は原子的に行い、可能な限り元の改行コード、本文、未知のfrontmatterキーを保持する。

## 4. 非目標

- 初期版でObsidian UIや全プラグインAPIを再現しない。
- DataviewJSを実行しない。任意JavaScript実行環境は提供しない。
- 初期版でDataview DQL完全互換を目指さない。
- 初期版で共同編集、クラウド同期、アカウント、サーバーを作らない。
- 初期版でWYSIWYGの完全なLive Previewを作らない。
- 初期版でグラフ、カレンダー、Kanban、PDF注釈、高度なテーマ互換を実装しない。
- 初期版でiOS/Androidの編集機能を作らない。
- SQLiteをユーザーデータの正本にしない。

## 5. 技術スタック

| 層 | 採用技術 | 役割 |
|---|---|---|
| Desktop shell | Tauri 2 | ウィンドウ、権限、IPC、配布 |
| UI | React + TypeScript + Vite | 表示、論理カーソル、キー処理、編集UI |
| 状態管理 | Zustand（候補） | セッション、モード、カーソル、ペイン状態 |
| Server state | TanStack Query（候補） | Rust API結果、キャッシュ、再取得 |
| Markdown UI | unified/remark系（候補） | 表示用ASTとReactレンダリング |
| Editor | CodeMirror 6（候補） | Insertモードのテキスト編集。Vim全体の責務は持たせない |
| Native core | Rust | Vault I/O、解析、索引、検索、クエリ、監視 |
| Database | SQLite + FTS5 | 再構築可能なメタデータ・全文検索索引 |
| Rust libraries | serde, tokio, notify, rusqlite/sqlx, pulldown-cmark/comrak等を比較 | 基盤機能 |
| Test | Vitest, Testing Library, Playwright, cargo test | 単体・結合・E2E |

依存ライブラリの最終決定時は、Tauri 2対応、保守状況、ライセンス、Windows対応を確認すること。

## 6. 設計原則

1. Markdown is source of truth: ユーザーデータはVault内の通常ファイルに残す。
2. SQLite is disposable: `.app/index.sqlite`は消して再構築できる。
3. Logical cursor first: DOMの`document.activeElement`を現在位置の正本にしない。
4. Commands over event conditionals: キー入力はコマンドへ変換し、状態遷移と副作用を分離する。
5. Core/UI separation: ファイル・解析・検索・クエリはRust、表示と操作はReact。
6. Capability-based access: Rust側で選択Vault配下だけを読み書きする。
7. Progressive compatibility: Obsidian記法を段階的に追加し、未対応構文は壊さずソース表示する。

## 7. アーキテクチャ

```text
┌──────────────── React / TypeScript ────────────────┐
│ AppShell / PaneManager                             │
│ CommandRouter ← Keymap → ModeState                 │
│ LogicalCursor → DocumentView / QueryView           │
│ Block renderers: text, link, task, image, video    │
└──────────────────── Tauri IPC ─────────────────────┘
                         │
┌──────────────────── Rust Core ─────────────────────┐
│ VaultService │ MarkdownService │ MutationService   │
│ IndexService │ QueryService    │ SearchService     │
│ FileWatcher  │ MediaResolver   │ EventPublisher    │
└────────────────────────┬───────────────────────────┘
                         │
              Vault files + disposable SQLite
```

### 責務境界

- Reactはファイルパスを直接OS APIへ渡さず、型付きIPCを使う。
- Rustは入力パスを正規化し、Vaultルート外への脱出を拒否する。
- RustのMarkdown解析結果は安定したDTOとして返す。UIライブラリ固有ASTをIPC境界に出さない。
- ファイル変更イベントには`path`, `kind`, `revision`を付ける。
- UIはコマンド実行後の楽観更新を限定的に使い、保存失敗時は復元・通知する。

## 8. 独自Vimカーソル／モード設計

### 中核モデル

```ts
type VimMode = 'normal' | 'insert' | 'visual' | 'command' | 'search';

type CursorTarget =
  | { kind: 'text'; blockId: string; offset: number }
  | { kind: 'block'; blockId: string }
  | { kind: 'tableCell'; blockId: string; row: number; column: number }
  | { kind: 'media'; blockId: string }
  | { kind: 'link'; blockId: string; linkIndex: number };

type LogicalCursor = {
  notePath: string;
  target: CursorTarget;
  preferredColumn?: number;
};

type Selection = {
  anchor: LogicalCursor;
  head: LogicalCursor;
  shape: 'character' | 'line' | 'block' | 'cellRange';
};
```

### フォーカス規則

- `window`上のcapture phaseでキーを受け、`KeymapResolver`へ渡す。
- Normal/Visualでは、ネイティブinput、button、tableへ暗黙にフォーカスを移さない。
- アクセシビリティ用DOMフォーカスは論理カーソルに追従させるが、操作状態の正本にはしない。
- Insertモードだけ編集面（CodeMirror等）へフォーカスを委譲する。
- `Esc`は必ず委譲先から抜け、論理カーソルを復元する。
- IME composition中はVimコマンドとして解釈しない。
- キーリピート、修飾キー、macOSのCmd、WindowsのCtrl差を正規化する。

### ナビゲーション

ドキュメントを`NavigableNode[]`へ平坦化し、各ノードが上下左右・入る・出る操作を実装する。

確定した表示規則として、Markdownの物理的な1行を基本的に1つの`NavigableNode`へ対応させる。CommonMark上は同一段落になる隣接行、リストの各行、引用の各行、コードの各行、表の各行も分離する。空行も省略せず、高さを持つ選択可能なブロックとしてレイアウトと`j/k`移動に含める。frontmatterやフェンス境界も行を失わず、コンパクトな専用表示にする。

```ts
type NavigableNode = {
  id: string;
  kind: 'paragraph' | 'heading' | 'task' | 'link' | 'image' | 'video' | 'query' | 'table';
  parentId?: string;
  enterable: boolean;
  disabled?: boolean;
};

type CursorCommand =
  | { type: 'move'; direction: 'left' | 'down' | 'up' | 'right'; count: number }
  | { type: 'moveDocument'; edge: 'start' | 'end' }
  | { type: 'activate' }
  | { type: 'enterInsert'; placement: 'before' | 'at' | 'after' }
  | { type: 'escape' }
  | { type: 'toggleTask' }
  | { type: 'openSearch' };
```

表では`h/l`が列、`j/k`が行を移動する。表端からさらに移動した場合は、表の前後のブロックへ出る。`Enter`はセル編集またはリンクを開く。`Esc`はセル編集→表選択→親ドキュメントの順に一段ずつ戻る。

## 9. 初期キーバインド

| キー | Normal | 表内 | Insert |
|---|---|---|---|
| `h/j/k/l` | 左/下/上/右へ移動 | 列/行移動 | 文字入力 |
| `gg` / `G` | 先頭 / 末尾 | 表先頭 / 表末尾 | 文字入力 |
| `w` / `b` | 次 / 前の意味単位 | 次 / 前のセル値境界（将来） | 文字入力 |
| `i` / `a` | 前 / 後からInsert | セル編集 | 文字入力 |
| `v` / `V` | Visual / 行Visual | セル範囲 / 行選択 | 文字入力 |
| `Enter` | 選択要素を開く・実行 | セル編集、リンクならノートを開く | 改行 |
| `x` | タスク切替、選択要素の文脈操作 | Boolean切替 | 文字削除 |
| `Space` | タスク・メディアの文脈操作 | Boolean切替 | 空白 |
| `/` | 検索 | 表内フィルター（MVP後） | 文字入力 |
| `n/N` | 次 / 前の検索結果 | 同左 | 文字入力 |
| `Ctrl-d/u` | 半画面下 / 上 | 同左 | エディタ既定 |
| `o` | 選択リンク/レコードを開く | 元ノートを開く | 改行してInsert |
| `Esc` | 選択解除 / Normal維持 | 編集→表→本文へ退出 | Normalへ戻る |
| `:` | コマンドライン | 同左 | 文字入力 |

MVPでは`d/c/y/p`, registers, marks, macros, dot repeatは後回しにしてよい。ただしコマンドモデルは将来追加できる構造にする。

## 10. Markdown / Obsidian Vault互換方針

### MVP対応

- CommonMark/GFMの見出し、段落、箇条書き、番号リスト、引用、コード、表、リンク。
- YAML frontmatter。未知キーと型を保持する。
- `[[Note]]`, `[[Note|Alias]]`, `[[Note#Heading]]`。
- `![[image.png]]`, `![[video.mp4]]`, `![[Note#Heading]]`の基本形。
- `#tag`およびfrontmatter tags。
- `- [ ]` / `- [x]`タスク。
- Obsidian calloutは最低限の表示。未知のcallout種別は汎用表示。
- 相対Markdownリンクと通常の画像記法。

### 解決規則

- 完全パス一致を優先し、次にVault内のbasename一致を使う。
- basenameが重複した場合は勝手に決めず、候補選択UIを出す。
- Obsidian設定フォルダ`.obsidian`は原則読み取り、変更しない。
- `.trash`, `.git`, `.app`等は既定で索引対象外にする。
- 未対応構文は原文を保持し、警告付きコードブロックまたはプレーン表示へフォールバックする。

### 書き換え方針

- タスク切替は対象のsource rangeだけを変更する。
- frontmatter編集は未知キーを落とさず、可能なら順序とコメントを維持する。
- 書き込み前に読込時revisionまたはmtime/hashを検査し、外部変更があれば競合として扱う。
- 一時ファイルへ書いてから同一ボリューム上で置換する。

## 11. 画像・動画埋め込み

- 対象: PNG/JPEG/GIF/WebP/SVG（安全性検証付き）、MP4/WebMを初期候補とする。
- パスはRustの`MediaResolver`がVault配下に解決し、UIへ安全なasset URLを返す。
- 画像ノード選択中は`Enter`で拡大、`Esc`で閉じる。代替テキストを表示・読み上げ可能にする。
- 動画ノード選択中は`Space`で再生/停止、左右でシーク（修飾キーまたは専用モードを検討）、`Enter`で拡大表示。
- 自動再生しない。外部URLのメディアはMVPでは既定ブロックまたは明示許可制。
- 巨大画像はサムネイル生成を検討し、原本は変更しない。

## 12. クエリ／データベースビュー

Markdownを索引化し、クエリ結果を通常のナビゲーションツリーに統合する。別iframeやフォーカス孤立ウィジェットにしない。

### 段階的対応

1. MVP: 独自の安全な構造化クエリ + LIST / TABLE / TASK。
2. 次段階: Dataview DQLの`FROM`, `WHERE`, `SORT`, `LIMIT`の互換サブセット。
3. 後段: `FLATTEN`, `GROUP BY`, CALENDAR、編集可能な型付き列。
4. 対象外: DataviewJS。ソース表示のみ。

例:

````markdown
```vault-query
view: table
from: "#project"
where:
  status: active
sort:
  - due asc
columns: [title, status, due, priority]
```
````

クエリ実行はパラメータ化し、ユーザー入力をSQL文字列として直接連結しない。結果行は`notePath`とsource locatorを保持する。MVPの編集操作はタスク完了切替と、定義済みfrontmatterキーの単一値編集に限定する。

## 13. データモデル

### Rust/IPC DTO

```ts
type NoteSummary = {
  path: string;
  title: string;
  aliases: string[];
  tags: string[];
  modifiedAtMs: number;
  revision: string;
};

type SourceRange = {
  startByte: number;
  endByte: number;
  startLine: number;
  startColumn: number;
};

type DocumentBlock = {
  id: string;
  kind: string;
  range: SourceRange;
  data: unknown;
  children: DocumentBlock[];
};

type QueryRow = {
  id: string;
  notePath: string;
  source?: SourceRange;
  cells: Record<string, JsonValue>;
};
```

ブロックIDは同一revision内で安定し、再解析後も可能な限りsource fingerprintで対応付ける。カーソル復元に使う。

### SQLite案

```sql
CREATE TABLE notes (
  path TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  frontmatter_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  modified_at_ms INTEGER NOT NULL,
  indexed_at_ms INTEGER NOT NULL
);

CREATE TABLE tags (
  note_path TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (note_path, tag)
);

CREATE TABLE links (
  source_path TEXT NOT NULL,
  target_text TEXT NOT NULL,
  resolved_path TEXT,
  heading TEXT,
  start_byte INTEGER NOT NULL
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  note_path TEXT NOT NULL,
  start_byte INTEGER NOT NULL,
  text TEXT NOT NULL,
  completed INTEGER NOT NULL,
  due TEXT
);

CREATE VIRTUAL TABLE note_fts USING fts5(path UNINDEXED, title, body);
```

必要な索引と外部キー相当の整合性検査を追加する。schema versionとmigrationを持つが、失敗時はDBを退避して再構築できるようにする。

## 14. 主要API

Tauri command名はsnake_case、TypeScript wrapperはcamelCaseとする。

```ts
type VaultApi = {
  openVault(): Promise<VaultInfo>; // native picker
  getVaultInfo(): Promise<VaultInfo | null>;
  listNotes(input?: ListNotesInput): Promise<NoteSummary[]>;
  readNote(path: string): Promise<ParsedNote>;
  saveNote(input: SaveNoteInput): Promise<SaveResult>;
  toggleTask(input: ToggleTaskInput): Promise<MutationResult>;
  updateFrontmatter(input: UpdateFrontmatterInput): Promise<MutationResult>;
  resolveWikiLink(input: ResolveLinkInput): Promise<LinkResolution>;
  search(input: SearchInput): Promise<SearchResult[]>;
  runQuery(input: QueryInput): Promise<QueryResult>;
  rebuildIndex(): Promise<IndexJob>;
  getIndexStatus(): Promise<IndexStatus>;
};

type SaveNoteInput = {
  path: string;
  content: string;
  expectedRevision: string;
};

type MutationResult = {
  path: string;
  revision: string;
  changedRange?: SourceRange;
};
```

イベント:

```ts
type CoreEvent =
  | { type: 'vault:fileChanged'; path: string; revision: string }
  | { type: 'vault:fileDeleted'; path: string }
  | { type: 'index:progress'; completed: number; total: number }
  | { type: 'index:ready'; revision: number }
  | { type: 'index:error'; path?: string; message: string };
```

APIエラーは`code`, `message`, `recoverable`, `details?`を持つ判別可能な形に統一する。

## 15. 状態管理

- `vaultStore`: 選択Vault、権限、索引状態。
- `workspaceStore`: 開いているノート、ペイン、履歴。
- `cursorStore`: モード、論理カーソル、Visual選択、count/operator pending。
- `commandStore`: コマンドライン、検索、キーシーケンス。
- サーバーデータはQuery cacheに置き、同一データをZustandへ複製しない。
- カーソル移動は同期的で軽量にし、Reactの不要な全体再描画を避ける。

## 16. ディレクトリ構成案

```text
vault-app/
├── src/
│   ├── app/                 # bootstrap, providers, routing
│   ├── components/          # 汎用UI
│   ├── features/
│   │   ├── editor/
│   │   ├── viewer/
│   │   ├── cursor/
│   │   ├── keymap/
│   │   ├── search/
│   │   ├── query-view/
│   │   └── media/
│   ├── core/                # UI側の純粋なcommand/state logic
│   ├── ipc/                 # 型付きTauri wrappers
│   ├── stores/
│   └── styles/
├── src-tauri/
│   ├── src/
│   │   ├── commands/
│   │   ├── vault/
│   │   ├── markdown/
│   │   ├── index/
│   │   ├── query/
│   │   ├── search/
│   │   ├── media/
│   │   ├── watcher/
│   │   ├── error.rs
│   │   └── lib.rs
│   ├── migrations/
│   ├── capabilities/
│   └── tauri.conf.json
├── fixtures/vaults/
│   ├── minimal/
│   ├── obsidian-compat/
│   └── conflicts/
├── e2e/
├── docs/
└── package.json
```

## 17. MVP

### MVPの利用シナリオ

1. macOSでアプリを起動し、フォルダ選択からVaultを開く。
2. サイドバーまたは検索からノートを開く。
3. Normalモードで`j/k`, `gg/G`を使い、本文・タスク・リンク・画像・クエリ表を移動する。
4. `Enter`でWikiリンクを開き、履歴で戻る。
5. `x`でタスクを切り替え、Markdownへ保存される。
6. `i`でInsertモードに入り本文を編集し、保存する。
7. `vault-query`のLIST/TABLE結果を表示し、`hjkl`で移動、`Enter`で元ノートを開く。
8. 外部で変更したMarkdownが自動再読込・再索引される。

### MVP完了条件

- 上記シナリオがマウスなしで完走する。
- fixture VaultでWikiリンク、画像、タスク、frontmatter、クエリが動作する。
- DBを削除して再構築した結果が一致する。
- Vault外の読み書きが拒否される。
- macOS署名前の開発ビルドを再現可能な手順で生成できる。

## 18. ロードマップ

### Phase 0: 技術スパイク（1〜2週間目安）

- Tauri 2 shell、Vault picker、1ノート表示。
- 論理カーソルで段落→画像→表→段落を`j/k`移動する縦切り検証。
- CodeMirrorへのInsert委譲と`Esc`復帰。
- RustでWikiリンク・frontmatter・タスクの最小解析。

終了判定: WebView上でもDOMフォーカスに支配されず、主要複合要素を連続移動できる。

### Phase 1: macOS MVP

- ファイル監視、SQLite索引、検索。
- Markdown編集・保存・競合検出。
- 画像/動画、LIST/TABLE/TASK、タスク更新。
- パッケージング、クラッシュログ、設定。

### Phase 2: macOS安定版

- 大規模Vault性能改善、アクセシビリティ、キー設定UI。
- DQL互換サブセット、frontmatterセル編集。
- 履歴、複数ペイン、バックリンク。

### Phase 3: Windows

- パス、改行、ファイル監視、WebView2、署名/配布差を吸収。
- 共通fixtureとWindows CIで互換テスト。

### Phase 4: Web / モバイル閲覧

- Reactのrendererとread-only core interfaceを再利用。
- 最初はレスポンシブなWeb viewerを優先し、スマホは閲覧・検索・リンク移動中心。
- Bluetoothキーボード時のみVim操作を任意提供。
- データ供給/同期方式をこの段階で設計する。

### Phase 5: 必要ならTauri mobile

- iOS/Androidネイティブ閲覧。編集は需要と同期設計が固まってから判断。

## 19. 同期方針

同期はMVP外。コアへ特定ベンダーの同期ロジックを埋め込まない。

- デスクトップ初期版はローカルVaultを直接読む。
- Git、iCloud、Dropbox、WebDAV、S3、自前サービス等は将来比較する。
- 将来のため、コアは`VaultRepository`抽象を持てる境界にするが、実装は`LocalFsVaultRepository`だけで始める。
- 競合解決、暗号化、削除伝播、端末識別、オフラインキューを決める前に同期を実装しない。
- Web/モバイル閲覧開始時に、読み取り専用スナップショット方式も候補に含める。

## 20. テスト方針

### TypeScript単体

- key sequence→command変換。
- モード遷移、count、Escの段階的退出。
- NavigableNode間の境界移動。特に本文↔表、表端↔本文。
- cursor restorationとblock ID再対応付け。
- IME composition中にコマンドを発火しないこと。

### Rust単体

- frontmatter、Wikiリンク、埋め込み、タグ、タスクの解析。
- パス正規化、symlink、`..`によるVault脱出拒否。
- source range mutationと競合検出。
- クエリコンパイルとパラメータ化。
- 索引の差分更新と全再構築の同値性。

### 結合

- fixture Vault→解析→SQLite→検索/クエリ。
- タスク切替→ファイル保存→watcher→再索引。
- 外部変更とアプリ保存が競合した場合に上書きしない。
- 日本語ファイル名、Unicode正規化、スペース、重複basename。

### E2E

- キーボードだけでMVP利用シナリオを実行。
- 選択表示が論理カーソルと一致するスクリーンショット検証。
- macOSを必須CI/手動QA、WindowsはPhase 3前から最低限のcore CI。

### 性能

- 1千/1万ノートの生成fixtureで初回索引、差分索引、検索、クエリを計測。
- 長文・巨大表・大量リンク・大画像でメモリと描画を計測。
- 性能目標は計測環境を明記し、回帰閾値をCIへ追加する。

## 21. セキュリティ

- Tauri capabilitiesを最小化し、任意shell実行を許可しない。
- Vault選択はOS picker経由。許可されたcanonical rootをRust側で保持する。
- すべてのread/write/media解決でcanonical pathがroot配下か検査する。
- symlink経由のroot脱出をテストする。
- HTMLはサニタイズし、Markdown中のscript、イベント属性、危険なURL schemeを無効化する。
- 外部リンクは明示操作で開き、URLを表示または確認できるようにする。
- SVGはscript/external resourceを考慮して安全に表示する。
- SQLはパラメータ化し、独自クエリから任意SQLを実行させない。
- DataviewJSやVault内JavaScriptを実行しない。
- メディアのremote fetchは既定off。将来許可する場合もドメイン/プロトコル制御を入れる。
- ログへ本文やfrontmatterの機密情報を出さない。パスも診断共有時に匿名化可能にする。
- 自動更新、署名、公証は配布前に設計する。

## 22. 未決事項

優先順に決める。

1. 編集面: CodeMirror 6を使うか、ブロック編集を自作するか。Phase 0でIME、Undo、cursor handoffを比較する。
2. Markdown parser: RustとTSの二重解析を避けるため、どちらをcanonical ASTとするか。推奨はRust canonical + React DTO。
3. Vimの編集互換範囲: MVP後にoperators/text objects/registers/macrosをどこまで実装するか。
4. クエリ構文: 独自YAMLを正式仕様にするか、早期からDQL subsetを採用するか。
5. frontmatter round-trip: コメント・順序保持をどのレベルで保証するか。
6. Obsidianの曖昧リンク解決をどこまで厳密に再現するか。
7. 動画コーデックとWindows差異。
8. アプリ名、bundle identifier、ライセンス、配布方式。
9. `.app`メタデータをVault内に置くかOSアプリデータ領域に置くか。推奨は索引をOS領域、共有可能設定のみVault内。
10. Web/モバイルへVaultを渡す同期・公開方式。

## 23. 最初の実装タスク一覧

### P0: リポジトリと境界

- [ ] Tauri 2 + React + TypeScript + Viteプロジェクトを作成する。
- [ ] formatter、lint、Vitest、cargo test、基本CIを設定する。
- [ ] TypeScriptの型付きIPC wrapperとRustの統一エラー型を作る。
- [ ] native folder pickerでVaultを選び、canonical rootを保持する。
- [ ] パストラバーサル/symlink防止テストを先に書く。

### P0: 縦切りカーソルスパイク

- [ ] 段落、リンク、タスク、画像、2x3表、段落から成る固定ドキュメントを表示する。
- [ ] `CursorTarget`, `NavigableNode`, `CursorCommand`を実装する。
- [ ] capture phaseのKeymapResolverを実装する。
- [ ] `j/k`で全ブロックを連続移動し、表内を`hjkl`で移動できるようにする。
- [ ] `Enter`/`Esc`の階層遷移と選択表示を実装する。
- [ ] キーボードだけのE2Eを作り、DOMフォーカスがずれても操作できることを確認する。

### P0: Vault読込と解析

- [ ] `list_notes`, `read_note`, `resolve_wiki_link` commandを作る。
- [ ] frontmatter、Wikiリンク、埋め込み、タグ、タスクを解析しDTO化する。
- [ ] Obsidian互換fixture Vaultを作る。
- [ ] 重複basename時の候補返却を実装する。

### P1: 編集と安全な保存

- [ ] Insertモードの編集面を接続し、`Esc`でNormalへ復帰する。
- [ ] revision付き`save_note`と競合エラーを実装する。
- [ ] atomic writeとバックアップ/復旧方針を実装する。
- [ ] source rangeベースの`toggle_task`を実装する。
- [ ] Undo/Redoの責務と保存タイミングを決める。

### P1: 索引、検索、監視

- [ ] SQLite schema/migrationと全索引構築を実装する。
- [ ] FTS5検索を実装する。
- [ ] filesystem watcherとdebounce/self-write suppressionを実装する。
- [ ] 差分索引と削除/renameを処理する。
- [ ] DB削除→再構築の同値テストを作る。

### P1: クエリとメディア

- [ ] `vault-query` parserとLIST/TABLE/TASK rendererを作る。
- [ ] クエリ結果をNavigableNodeへ統合する。
- [ ] 結果行から元ノートを開けるようにする。
- [ ] ローカル画像/動画の安全なresolverを作る。
- [ ] 画像拡大、動画再生/停止のキーボード操作を実装する。

### P2: 製品化

- [ ] エラー/競合/索引中の非モーダルUIを作る。
- [ ] キーマップ一覧と最低限の設定画面を作る。
- [ ] アクセシビリティラベルと読み上げ動作を確認する。
- [ ] 1万ノート性能fixtureとベンチマークを追加する。
- [ ] macOSビルド、署名、公証、更新方式を決める。
- [ ] READMEに開発・テスト・fixture・アーキテクチャ判断を記載する。

## 24. Codexへの開始指示

最初から全機能を並行実装しない。まずPhase 0の「固定ドキュメント上の論理カーソル縦切り」を完成させ、本文→画像→表→本文の連続移動、表への出入り、Insertへの委譲とEsc復帰をE2Eで証明する。この技術リスクが解消された後に、実ファイル、SQLite、クエリを接続する。

各PR/変更単位では次を記録する。

- 変更したユーザー体験。
- 追加・変更したIPC契約。
- 実行したテストと結果。
- 既知の制限。
- Markdown互換性やデータ損失リスクへの影響。

最初の成果物は「空のアプリ」ではなく、固定fixtureで単一論理カーソルの価値を触って確認できるwalking skeletonとする。
