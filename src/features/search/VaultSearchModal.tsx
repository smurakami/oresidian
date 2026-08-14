import { useEffect, useRef, useState } from 'react';
import {
  canUseVaultIpc,
  errorMessage,
  searchVault,
  type SearchHit,
} from '../../ipc/vault';

export function VaultSearchModal({
  onClose,
  onOpenNote,
  recentPaths,
}: {
  onClose: () => void;
  onOpenNote: (path: string) => void;
  recentPaths: string[];
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [status, setStatus] = useState<'idle' | 'searching' | 'error'>('idle');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef(0);
  const resultRefs = useRef(new Map<number, HTMLButtonElement>());
  const displayedHits = query.trim()
    ? hits
    : recentPaths.map((path) => ({
      path,
      name: path.split('/').at(-1)?.replace(/\.md$/i, '') ?? path,
      excerpt: '',
      tags: [],
    }));

  const moveSelection = (delta: number) => {
    setSelectedIndex((index) => Math.min(Math.max(index + delta, 0), Math.max(displayedHits.length - 1, 0)));
  };

  useEffect(() => {
    resultRefs.current.get(selectedIndex)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [displayedHits.length, selectedIndex]);

  useEffect(() => {
    inputRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [onClose]);

  useEffect(() => {
    const value = query.trim();
    setSelectedIndex(0);
    if (!value || !canUseVaultIpc()) {
      setHits([]);
      setStatus('idle');
      return;
    }
    const request = ++requestRef.current;
    setStatus('searching');
    const timer = window.setTimeout(() => {
      searchVault(value)
        .then((result) => {
          if (request !== requestRef.current) return;
          setHits(result);
          setStatus('idle');
        })
        .catch((reason: unknown) => {
          if (request !== requestRef.current) return;
          setStatus('error');
          setHits([{ path: '', name: errorMessage(reason), excerpt: '', tags: [] }]);
        });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [query]);

  return (
    <div className="vault-search-modal-backdrop" role="presentation" onPointerDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="vault-search-modal" role="dialog" aria-modal="true" aria-label="Vaultを検索">
        <div className="vault-search-modal-input">
          <span aria-hidden="true">⌕</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' || (event.ctrlKey && event.key.toLowerCase() === 'n')) {
                event.preventDefault();
                moveSelection(1);
              }
              if (event.key === 'ArrowUp' || (event.ctrlKey && event.key.toLowerCase() === 'p')) {
                event.preventDefault();
                moveSelection(-1);
              }
              if (event.key === 'Enter' && displayedHits[selectedIndex]?.path) {
                event.preventDefault();
                onOpenNote(displayedHits[selectedIndex].path);
                onClose();
              }
            }}
            placeholder="Search your vault…"
            aria-label="Vaultを検索"
          />
          <kbd>ESC</kbd>
        </div>
        <div className="vault-search-modal-results">
          {!query.trim() && displayedHits.length === 0 && <p>最近開いたファイルはありません</p>}
          {status === 'searching' && <p>検索中…</p>}
          {status === 'idle' && query.trim() && displayedHits.length === 0 && <p>一致するノートはありません</p>}
          {displayedHits.map((hit, index) => hit.path ? (
            <button ref={(element) => {
              if (element) resultRefs.current.set(index, element);
              else resultRefs.current.delete(index);
            }} key={hit.path} type="button" className={`vault-search-modal-result${index === selectedIndex ? ' is-selected' : ''}`} onPointerMove={() => setSelectedIndex(index)} onClick={() => {
              onOpenNote(hit.path);
              onClose();
            }}>
              <strong>{hit.name}</strong>
              <small>{hit.path}</small>
              {hit.excerpt && <span>{hit.excerpt}</span>}
              {hit.tags.length > 0 && <em>{hit.tags.map((tag) => `#${tag}`).join(' ')}</em>}
            </button>
          ) : <p key="error" className="vault-search-modal-error">{hit.name}</p>)}
        </div>
        <footer><kbd>↑↓</kbd><span>選択</span><kbd>↵</kbd><span>開く</span><kbd>ESC</kbd><span>閉じる</span></footer>
      </section>
    </div>
  );
}
