import { useEffect, useMemo, useRef, useState } from 'react';
import { useCursorStore } from '../../stores/cursorStore';

type HeadingSymbol = {
  id: string;
  title: string;
  line: number;
};

export function HeadingSymbolModal({ onClose }: { onClose: () => void }) {
  const nodes = useCursorStore((state) => state.navigableNodes);
  const selectBlock = useCursorStore((state) => state.selectBlock);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultRefs = useRef(new Map<number, HTMLButtonElement>());
  const headings = useMemo<HeadingSymbol[]>(() => nodes
    .filter((node) => node.kind === 'heading')
    .map((node) => ({
      id: node.id,
      title: node.cursorText ?? '',
      line: node.startLine ?? 0,
    })), [nodes]);
  const matches = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return needle
      ? headings.filter((heading) => heading.title.toLocaleLowerCase().includes(needle))
      : headings;
  }, [headings, query]);

  const moveSelection = (delta: number) => {
    setSelectedIndex((index) => Math.min(Math.max(index + delta, 0), Math.max(matches.length - 1, 0)));
  };
  const open = (heading: HeadingSymbol | undefined) => {
    if (!heading) return;
    selectBlock(heading.id, 0);
    onClose();
  };

  useEffect(() => {
    inputRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [onClose]);

  useEffect(() => { setSelectedIndex(0); }, [query]);
  useEffect(() => {
    resultRefs.current.get(selectedIndex)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [matches.length, selectedIndex]);

  return (
    <div className="vault-search-modal-backdrop" role="presentation" onPointerDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="vault-search-modal" role="dialog" aria-modal="true" aria-label="見出しへ移動">
        <div className="vault-search-modal-input">
          <span aria-hidden="true">⌘⇧O</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' || (event.ctrlKey && event.key.toLowerCase() === 'n')) {
                event.preventDefault();
                moveSelection(1);
              } else if (event.key === 'ArrowUp' || (event.ctrlKey && event.key.toLowerCase() === 'p')) {
                event.preventDefault();
                moveSelection(-1);
              } else if (event.key === 'Enter') {
                event.preventDefault();
                open(matches[selectedIndex]);
              }
            }}
            placeholder="Go to Symbol in Editor…"
            aria-label="見出しを検索"
          />
          <kbd>ESC</kbd>
        </div>
        <div className="vault-search-modal-results">
          {matches.length === 0 && <p>一致する見出しはありません</p>}
          {matches.map((heading, index) => (
            <button
              ref={(element) => {
                if (element) resultRefs.current.set(index, element);
                else resultRefs.current.delete(index);
              }}
              key={heading.id}
              type="button"
              className={`vault-search-modal-result${index === selectedIndex ? ' is-selected' : ''}`}
              onPointerMove={() => setSelectedIndex(index)}
              onClick={() => open(heading)}
            >
              <strong>{heading.title || 'Untitled heading'}</strong>
              <small>{heading.line > 0 ? `${heading.line} 行目` : ''}</small>
            </button>
          ))}
        </div>
        <footer><kbd>↑↓</kbd><span>選択</span><kbd>↵</kbd><span>移動</span><kbd>ESC</kbd><span>閉じる</span></footer>
      </section>
    </div>
  );
}
