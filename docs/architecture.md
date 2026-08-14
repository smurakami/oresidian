# Oresidian architecture

最終更新: 2026-08-11  
対象: 現在の実装（検索・データベース機能の着手前）

Oresidianは、既存のObsidian Vault内のMarkdownを正本として扱う、macOS優先のTauriデスクトップアプリである。閲覧・編集はReactで担い、ファイルI/OとVault境界の検証はRustで担う。

この文書は、次の実装者が「どこに何があるか」と「変更してはいけない境界」を短時間で把握するための現況図である。個人用または業務用Vaultの実データ構造はリポジトリに含めない。

## 全体像

```text
Obsidian Vault (.md が正本)
        │
        │ Tauri IPC
        ▼
Rust / src-tauri/src/vault/mod.rs
  - Vault配下パスの検証
  - 読み書き・リネーム・Inbox作成
  - ツリー列挙・メディア解決
        │
        ▼
React / TypeScript
  App.tsx
  ├─ VaultSidebar                 左ペイン・Vaultツリー
  └─ InitialDocument              ノート読込・保存・undo/redo
      └─ LineSourceDocumentView   行ベースのMarkdown表示・編集
          ├─ cursorStore          論理カーソル／Vimモード
          ├─ useGlobalKeymap      キー入力 → コマンド
          └─ useLogicalFocus      選択位置へのスクロール追従
```

## 主要な責務とファイル

| 層 | 主なファイル | 責務 |
|---|---|---|
| アプリ枠 | `src/App.tsx`, `src/styles/app.css` | 左ペイン、トップバー、本文スクロール、ステータスバー。`--app-viewport-height`でWebViewの実表示高へ合わせる。 |
| Vault UI | `src/features/sidebar/VaultSidebar.tsx` | Vaultツリーの表示、ノート選択、`Inbox/`直下への新規ノート作成。 |
| ノートライフサイクル | `src/features/viewer/InitialDocument.tsx` | IPCでの読込・保存・リネーム、ローカルundo/redoスタック、解析結果のストア反映。 |
| Markdown解析 | `src/core/markdown.ts` | remark/GFM/frontmatter/mathによる表示解析、物理行ブロック化、frontmatter・表・インデント用のソース書換え補助。 |
| Markdown表示・編集 | `src/features/viewer/LineSourceDocumentView.tsx` | 通常行、リスト、空行、frontmatter、表、構造化Markdownの表示。タイトル編集、行編集、テーブル編集、Vim編集操作の実際のソース変更。 |
| 論理カーソル | `src/core/cursor.ts`, `src/stores/cursorStore.ts` | Normal/Insert/Visual状態、カーソル、選択、レジスタ、コマンド実行要求。 |
| キー入力 | `src/core/keymap.ts`, `src/features/keymap/useGlobalKeymap.ts` | Vimキー列の解決、折返し行内の`j/k`、Tabのインデント、クリップボードショートカット。 |
| スクロール | `src/features/cursor/useLogicalFocus.ts` | Normal/Visual時に論理カーソルの実DOM矩形へスクロールを追従させる。`KEYBOARD_SCROLL_DURATION_MS`でアニメーション時間を調整する。 |
| IPC型 | `src/ipc/vault.ts` | Tauri `invoke`のフロントエンド側APIとDTO。 |
| Rust Vaultサービス | `src-tauri/src/vault/mod.rs` | 安全な相対パス解決、SHA-256 revision、原子的保存、タイトル由来のリネーム、ツリー列挙、メディア解決。 |

## UIと状態の流れ

1. `App`が選択中のVault相対パスを保持する。初期値は`Inbox/260808_test.md`。
2. `InitialDocument`が`read_note`を呼び、Markdown本文・revision・更新時刻を受け取る。
3. `parseMarkdown`が表示ブロックと`NavigableNode[]`を作る。
4. `cursorStore.setDocument`が論理カーソルの対象を現ノートへ合わせる。
5. キー操作はcapture phaseの`useGlobalKeymap`から`cursorStore`へ入り、状態変更または編集要求になる。
6. 編集要求は`LineSourceDocumentView`が該当する物理行範囲を変更し、`InitialDocument`の保存コールバックへ渡す。
7. `write_note`は開いたときのrevisionとディスク内容を照合し、一致した場合だけ同じディレクトリの一時ファイル経由で置換する。保存後の本文を再解析して表示・カーソルを同期する。

## Markdown表示モデル

### 行ベースの独自規則

通常テキスト、箇条書き、番号付きリスト、タスク、引用は、Markdownの物理的な1行を基本的に1ブロックとして扱う。CommonMark上で同一段落になる隣接行も結合しない。これはVim風カーソル・編集・レイアウト調整を成立させるための意図的な拡張である。

空行も削除せずブロックにする。連続する空行の先頭は段落区切り用の狭い`paragraphGap`、2行目以降は通常の高さを持つ`layout`として描画する。ただし空のリスト／タスク行はこの縮小規則を適用せず、通常の行高を保つ。

表、YAML frontmatter、フェンスコード、数式など、構文上の整合性が必要なものは構造単位で扱う。表は1つのナビゲーションスコープを持ち、ヘッダ行・配置指定行・本文セルを選択できる。

### インデント

- `.md`上のインデントは2空白を基本単位とする。ただし既存ノートのタブや2〜4空白混在を読み取れる。
- 表示上は`indentLevel`を使い、1レベルを常に20pxとして描画する。生の空白幅とUI幅を直接結び付けない。
- リストの子行を作るときは、親の実際のマーカー幅（例: `- `、`10. `）を考慮して正しいMarkdownの列へ置く。
- 通常テキストのインデントは`›`で可視化する。編集時も記号と余白はエディタの外側に残し、本文だけを編集する。

### タイトルとファイル名

ページ上部のタイトルはMarkdownの1行目ではなく、ファイル名（拡張子を除く）である。タイトルを編集すると`rename_note`を呼ぶ。希望名が同一ディレクトリ内で衝突した場合だけ`タイトル YYYY-MM-DD HH-MM.md`、さらに衝突した場合は` (2)`を付ける。本文は変更しない。

新規ノートは常に`Inbox/`直下に空ファイルとして作成し、直後にタイトル編集へ入る。

## Rust IPC

| コマンド | 入力 | 出力・用途 |
|---|---|---|
| `read_note` | Vault相対`.md`パス | `NoteDto`。本文、SHA-256 revision、更新時刻。 |
| `write_note` | パス、本文、期待revision | 競合検出付きの原子的保存。 |
| `rename_note` | パス、タイトル、期待revision | 同一フォルダ内で安全にリネームし、衝突名を解決。 |
| `list_vault_tree` | なし | 非隠しのフォルダと`.md`だけを再帰列挙。symlinkは除外。 |
| `create_inbox_note` | 名前 | `Inbox/`直下へ空の`.md`を排他的作成。 |
| `resolve_media` | ノートパス、メディア参照 | Vault内ファイルだけを解決して返す。外部URLは拒否。 |

`VaultState`はグローバルな`.oresidian/settings.json`の`vaultPath`をルートにする。初回起動時はOSのフォルダ選択でVaultを指定し、その絶対パスを保存する。開発・CIでは`ORESIDIAN_VAULT_PATH`（移行期間中は`VIMSIDIAN_VAULT_PATH`も可）で一時的に上書きできる。相対パスはcanonicalize後もVault内であることを確認するため、`..`やVault外へ出るsymlinkを許可しない。

## 現在の機能範囲

- Vaultツリーの閲覧、ノートの読込、新規作成、タイトル連動リネーム、Markdown保存。
- frontmatter、見出し、段落、リスト、タスク、引用、リンク、画像、表、コード、数式、脚注などの表示。
- 通常テキストの文字カーソルと、表セルの論理選択。
- Normal / Insert / Visualの基本モード、主要な移動・編集・ヤンク・ペースト・undo/redo。
- `Tab` / `Shift+Tab`による通常テキストとリストのインデント／アウトデント。
- テーブル、ページプロパティ、Dataview、DataviewJS、画像リンクを選択中の`e`によるMarkdownソース編集。テーブル／プロパティの`Enter`はセル選択へ入る。

## 未実装または次の大きな単位

- Vault全体を対象にしたファイル名・本文・タグ・プロパティ検索。
- SQLite/FTSなど再構築可能な索引。
- frontmatterを起点にしたデータベース／クエリビュー。
- 外部変更の常時監視と競合解決UI。
- Wikiリンクの実際の遷移、バックリンク、検索結果へのVimナビゲーション。
- Dataview DQL互換、`.base`の解釈、DataviewJS実行（後者は原則対象外）。

## 検証

```bash
npm run lint
npm test -- --run
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

E2Eは`e2e/`、ユニットテストは`src/core/*.test.ts`と`src/App.test.tsx`にある。実Vaultを破壊的テストに使わないこと。

## 次の設計に向けた境界

検索・データベースを追加しても、Markdownファイルを正本にする原則は維持する。SQLiteを導入する場合も、索引は削除・再構築可能な派生データとし、本文・frontmatterの唯一の正本にしない。検索結果とデータベースの行／セルも、既存の`NavigableNode`と論理カーソルに統合して、DOMフォーカス依存の別ウィジェットにしない。
