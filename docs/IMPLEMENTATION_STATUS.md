# 実装状況

最終更新: 2026-08-09

## 匿名化fixture

自動テストと手動確認には、リポジトリ内で定義した匿名化fixtureを使用する。個人用または業務用Vaultをテスト対象にせず、破壊的な書き換えも行わない。

fixtureはfrontmatter、見出し、水平線、文字装飾、改行、箇条書き、番号リスト、チェックボックス、引用、各種リンク、標準画像、Wiki埋め込み、表、コード、特殊文字、長文、タグ、callout、数式、脚注、Obsidianコメントを扱う。

### 実装済みの接続

- 起動時の最初の読込対象は`Inbox/260808_test.md`。
- Rustの`read_note`がVault相対パスをcanonicalizeし、UTF-8本文、SHA-256 revision、更新時刻を返す。
- Rustの`write_note`が読込時revisionと現在のファイルを照合し、競合がない場合だけ一時ファイルから原子的に置換する。
- Rustの`resolve_media`がノート相対画像とVaultルート相対のWiki埋め込みを解決する。
- canonical root外への`..`およびsymlink脱出を拒否する。
- React側はremark ASTからトップレベルのNavigableNodeを生成し、論理カーソルへ接続する。
- frontmatter、見出し、水平線、文字装飾、リスト、チェックボックス、引用、リンク、画像、表、コード、数式、脚注を表示する。
- CSS Gridの本文領域へ`min-height: 0`を設定し、スクロール所有者を`.workspace-scroll`へ固定した。
- `G`では末尾、`gg`では先頭かつ`scrollTop = 0`へ確実に移動する。
- 通常行とリストは1ソース行、表・コード・引用・frontmatterなどは構造全体をCodeMirrorで編集できる。
- 通常行に文字単位のVim風ブロックカーソルを表示し、`h/l`で1文字、`j/k`でpreferred columnを保った行移動を行う。表内の`hjkl`セル移動は従来のままとする。
- `w/b`で通常行をまたいだ単語移動を行う。英数字の連続と、漢字・ひらがな・カタカナの文字種切り替わりを簡易的な日本語単語境界とし、空白と句読点は飛ばす。
- `e/ge`、`W/B/E/gE`、`0/^/$`、`|`、`+/-/_`、`{/}`、`f/F/t/T`と`; / ,`、`%`、矢印、PageUp/PageDown、`Ctrl-d/u/f/b`を現行ブロックモデルへ接続する。回数指定も適用する。
- 空行は論理ブロックとして選択可能なままとし、文字カーソルは描画しない。
- `i/a`は文字カーソルの前/後、`I/A`はブロック内容の先頭/末尾をCodeMirrorの初期挿入位置とする。
- `Esc`で保存完了後にNormalモードへ戻り、`Cmd/Ctrl+S`ではInsertモードを維持する。
- Viteを`127.0.0.1:1420`に固定し、TauriとPlaywrightが別のIPv4/IPv6サーバーを起動しないようにする。`src/`の変更完了後はWebViewにfull reloadを送信する。

### 行ベース表示モデル

- 通常テキストとリストは、`.md`の物理行番号を安定IDの基礎とし、`line-43`のような論理ブロックを生成する。
- CommonMarkでは同一段落になる隣接行も分離する。末尾半角スペース2個によるhard breakも次行と結合しない。
- 箇条書き、番号リスト、チェックボックスは各ソース行を別ブロックとして描画する。
- 表、コードブロック、引用、数式、frontmatter、脚注定義などの複数行構造は、Markdown本来のまとまりで1ブロックとして描画する。
- 空行も独立ブロックとして保持する。連続空行の1行目は段落間の狭い余白、2行目以降はレイアウト用の本文1行分として表示する。
- 表全体が1つのtable navigation scopeを持ち、`h/j/k/l`でセル間を移動する。
- bare URLは日本語の`、`、`。`、閉じ括弧などを境界として明示化する。メールアドレスは別リンクとして扱う。

## Phase 0 walking skeleton

### 実装したユーザー体験

- Tauri 2のmacOSウィンドウでReactアプリを起動できる。
- 固定ドキュメントの段落、Wikiリンク、タスク、画像、2×3表、段落を、同じ論理カーソルで辿れる。
- Normal、Insert、Visualの状態をアプリ層で管理する。
- `j/k`でブロック移動、表内は`hjkl`でセル移動する。
- `Enter/Esc`で画像の拡大／復帰、表への進入、セル編集、表から本文への段階的退出を行う。
- 段落と表セルのInsertモードをCodeMirror 6へ委譲し、`Esc`で論理カーソルを復元する。
- capture phaseのグローバルキーハンドラにより、DOMフォーカスがずれてもNormalモードの操作を継続する。
- IME composition、Cmd/Ctrl/Alt修飾キーをVimコマンドから除外する。

### 内部構造

- 純粋ロジック: `src/core/cursor.ts`, `src/core/keymap.ts`
- 固定DTO: `src/core/document.ts`
- セッション状態: `src/stores/cursorStore.ts`
- 表示: `src/features/viewer/DocumentView.tsx`
- Insert委譲: `src/features/editor/EditorSurface.tsx`
- Tauri shell: `src-tauri/`

### IPC契約

- `get_vault_info`: 現在のVault名、canonical root、初期ノートパスを返す。
- `read_note`: Vault相対のMarkdownパスから本文、revision、更新時刻を返す。
- `write_note`: Vault相対パス、新本文、読込時revisionを受け取り、競合検出後に保存した新しいNote DTOを返す。
- `resolve_media`: ノートパスとメディア参照を受け、Vault内のcanonical pathを返す。

### 検証結果

- TypeScript/Vitest: 4 files、29 tests passed
- Playwright Chromium E2E: 4 tests passed（実Vault fixture読込とスクロール回帰を含む）
- Rust unit tests: 5 tests passed
- ESLint: passed
- TypeScript + Vite production build: passed
- `cargo check`: passed
- `cargo fmt --check`: passed
- `cargo clippy -- -D warnings`: passed
- `tauri dev --no-watch`: macOSネイティブウィンドウ起動まで確認

### 既知の制限

- 起動時の1ノートだけを接続しており、Vault pickerとノート一覧は未実装。
- `x`/`Space`によるタスク直接切替のMarkdown保存は未実装。タスク行自体は`i/a`で編集・保存できる。
- Wikiリンクは遷移先をステータス表示するだけで、ノートをまだ開かない。
- `/`, `n/N`, `Ctrl-d/u`, コマンドラインは未実装。
- Visualモードは状態と選択アンカーだけで、操作・描画は未完成。
- アクセシビリティ用DOMフォーカス追従は実装したが、スクリーンリーダー実機検証は未実施。

### 次の実装単位

1. OS folder pickerでVaultを選択し、canonical rootをRust側で更新する。
2. `list_notes`でサイドバーを実ファイル一覧へ置き換える。
3. source range付きのcanonical Markdown DTOをRust側へ移す。
4. revision検査とatomic writeを備えた`save_note`を実装する。
5. `create_note`は名前を検証したうえで、常に`Inbox/`直下へ作成する。
