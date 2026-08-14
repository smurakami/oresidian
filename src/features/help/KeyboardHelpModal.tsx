import { useEffect } from 'react';

type ShortcutGroup = {
  title: string;
  shortcuts: Array<[keys: string, description: string]>;
};

const shortcutGroups: ShortcutGroup[] = [
  {
    title: 'アプリ',
    shortcuts: [
      ['?', 'このヘルプを開く（Normal モード）'],
      ['⌘ /', 'このヘルプを開く'],
      ['⌘ P', 'Vault を検索'],
      ['⌘ ⇧ O', '現在のノートの見出しへ移動'],
      ['⌘ [ / ⌘ ]', '戻る / 進む'],
      ['⌘ N', '新しいウィンドウ'],
      ['⌘ W', '現在のタブを閉じる'],
      ['⌘ + / ⌘ - / ⌘ 0', '表示を拡大 / 縮小 / 等倍'],
    ],
  },
  {
    title: '移動（Normal）',
    shortcuts: [
      ['h j k l', '左 / 下 / 上 / 右へ移動'],
      ['w b / e ge', '単語の先頭 / 末尾へ移動'],
      ['0 ^ $', '行頭 / 最初の文字 / 行末へ移動'],
      ['gg / G', '文書の先頭 / 末尾へ移動'],
      ['f 文字 / F 文字', '文字を前方 / 後方で検索'],
      ['; / ,', '直前の文字検索を繰り返す / 逆方向に繰り返す'],
      ['{ / }', '前 / 次の段落へ移動'],
    ],
  },
  {
    title: '編集（Normal）',
    shortcuts: [
      ['i a / I A', 'カーソル前後 / 行頭末尾から編集'],
      ['o / O', '下 / 上に行を追加して編集'],
      ['x X / dd D / dw', '文字・行・単語を削除'],
      ['cc C / cw', '行・行末・単語を変更'],
      ['yy / yw / y$', '行・単語・行末をコピー'],
      ['p / P', '後 / 前へ貼り付け'],
      ['u / Ctrl R', '元に戻す / やり直す'],
      ['v / V', '文字単位 / 行単位の選択を開始'],
    ],
  },
  {
    title: 'コンテンツ',
    shortcuts: [
      ['Enter', 'リンクを開く、表に入る、画像を拡大'],
      ['Space', 'タスクのチェック状態を切り替え'],
      ['Esc', '編集・表・選択から一段ずつ戻る'],
      ['⌘ S', '保存して Insert モードを維持'],
    ],
  },
];

export function KeyboardHelpModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [onClose]);

  return (
    <div className="keyboard-help-backdrop" role="presentation" onPointerDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="keyboard-help-modal" role="dialog" aria-modal="true" aria-label="キーボードショートカット">
        <header>
          <div>
            <p>KEYBOARD SHORTCUTS</p>
            <h2>操作ヘルプ</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="ヘルプを閉じる">Esc</button>
        </header>
        <div className="keyboard-help-groups">
          {shortcutGroups.map((group) => (
            <section key={group.title} className="keyboard-help-group">
              <h3>{group.title}</h3>
              <dl>
                {group.shortcuts.map(([keys, description]) => (
                  <div key={keys}>
                    <dt>{keys.split(' ').map((key, index) => <kbd key={`${key}-${index}`}>{key}</kbd>)}</dt>
                    <dd>{description}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <footer><kbd>?</kbd><span>または</span><kbd>⌘ /</kbd><span>でいつでも開けます</span></footer>
      </section>
    </div>
  );
}
