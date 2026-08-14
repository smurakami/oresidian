<p align="center">
  <img src="docs/assets/oresidian-icon.png" width="160" alt="Oresidian icon">
</p>

# Oresidian

### Vimmer のための、もうひとつの Obsidian Viewer。

[English](README.md)

Oresidian は、手をキーボードから離したくない人のための、ローカルファーストな居場所です。既存の Obsidian Vault をプレーンな Markdown として読み書きし、ブラウザが注意のありかを決めることなく、ひとつの Vim ネイティブな論理カーソルでドキュメントをたどれます。

ノートはアプリより長く残り、AI を迎え入れ、自分の手で姿を変えられるべきです。Oresidian は、その考えから始まります。ありふれたファイルでできた Vault を、いつでも手元に置き、自分の思考と道具に合わせて育てていくために。

> **開発状況:** Oresidian は初期開発段階です。開発・検証には利用できますが、UI や挙動は今後変更される可能性があります。

## 名前とアイコン

**ore** は二つの意味を重ねた言葉です。日本国の言葉で「自分用に特別にカスタマイズされた逸品」を表す接頭辞と、磨き上げることで育つ原石を表す英語の *ore* を兼ねています。

アイコンは、客の好みによってその場で自由にカスタマイズされ、提供される日本独自のスタイルのラーメン「二郎」をモチーフにしています。最初から決められた形を持ちながら、使う人のものへ変わっていく道具の象徴です。

## 小さなマニフェスト

- **すべての旅をキーボードで。** 読む、移動する、書く、保存する。その流れすべてを、Vim の身体感覚とキーボード中心の操作で結びます。
- **AI が読める Vault を手元に。** 知識はローカルの、人にも読める Markdown のまま。自分で所有でき、AI の道具も隣で理解し、扱える形です。
- **アプリそのものを、自分のものに変えていく。** Oresidian は、誰もが自分の考え方に合わせてアプリ自体をカスタマイズできるように設計されています。そのために、親しみのある Web 技術で手を入れやすい、Web ベースのフロントエンドアーキテクチャを採用しています。
- **ソースだけでなく、文書の構造を見る。** 表、コードブロック、引用、数式、frontmatter、リスト、画像、リンク、Obsidian Wiki 埋め込みを、生きた文書の一部として表示します。

## 現在できること

- `h`、`j`、`k`、`l`、単語移動、検索移動、ページ移動、文書移動による Vim スタイルの Normal / Visual モード操作
- 空行を含む Markdown の物理行を移動できる論理カーソル
- `i`、`a`、`I`、`A` で CodeMirror 編集を開始し、`Esc` または `Cmd/Ctrl+S` で保存
- Vim キーによる表の移動とセル編集
- frontmatter、見出し、リスト、タスク、引用、リンク、画像、表、コードブロック、数式、脚注の表示
- Vault 内の標準 Markdown 画像と Obsidian Wiki 埋め込みの安全な解決
- Rust IPC による Vault の直接読み込み、リビジョン競合の検出、原子的な Markdown 保存
- Vault の切り替えとアプリ設定の保存

## はじめ方

### 必要な環境

- Node.js 24 以降
- Rust stable
- macOS の場合: Command Line Tools

### インストールと起動

```bash
npm install
npm run tauri dev
```

初回起動時に Obsidian Vault のフォルダを選択します。以後はサイドバーから Vault を切り替えられます。

選択した Vault とテーマの設定は、アプリ共通の `.oresidian/settings.json` に保存されます。macOS では通常、次の場所です。

```text
~/Library/Application Support/app.oresidian.desktop/.oresidian/settings.json
```

開発・CI 環境では、`ORESIDIAN_VAULT_PATH` を設定すると選択済みの Vault を一時的に上書きできます。移行期間中は `VIMSIDIAN_VAULT_PATH` も利用できます。

## 基本キーマップ

| 操作 | キー |
| --- | --- |
| 移動 | `h` `j` `k` `l`、矢印キー |
| 単語単位で移動 | `w` `b` `e` `ge`、`W` `B` `E` `gE` |
| 行・文書の移動 | `0` `^` `$`、`gg`、`G` |
| 行内検索 | `f` `F` `t` `T`、続けて `;` または `,` |
| 編集を開始 | `i` `a` `I` `A` |
| 編集を保存 | `Esc` または `Cmd/Ctrl+S` |
| 表に入る・画像を拡大 | `Enter` |
| タスクの切り替え（現在は fixture） | `x` または `Space` |
| Visual モードへ入る | `v` または `V` |

完全なキーマップはアプリ内のキーボードヘルプで確認できます。

## 開発

```bash
npm run verify
npm run lint
npm run test
npm run test:e2e
cargo check --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
```

`npm run verify` はフロントエンドのビルドと Git の差分チェックを実行します。開発サーバーのコマンドは終了せず待機し続けるため、完了確認には使用しないでください。

## 設計原則

- Markdown を正本とし、将来追加する SQLite 索引は再構築可能な派生データとします。
- Normal / Visual モードの状態は DOM フォーカスに依存しません。
- 編集面へのフォーカス移譲は Insert モードだけで行います。
- Oresidian で作成する新規ノートは `Inbox/` 配下に保存します。
- 自動テストには匿名化した fixture を使い、実際の Vault は使用しません。

## ドキュメント

- [アーキテクチャ](docs/architecture.md)
- [設計判断ログ](docs/decisions.md)
- [実装状況](docs/IMPLEMENTATION_STATUS.md)
- [実装引き継ぎ](CODEX_IMPLEMENTATION_HANDOFF.md)
