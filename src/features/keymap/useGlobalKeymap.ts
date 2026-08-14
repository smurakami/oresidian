import { useEffect } from 'react';
import { useCursorStore } from '../../stores/cursorStore';

type PositionedCharacter = {
  offset: number;
  left: number;
  top: number;
};

function selectableTextNodes(content: HTMLElement) {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.parentElement?.closest('.blank-line-marker, .line-list-marker, .line-indent-marker')
      ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT,
  });
  let node = walker.nextNode() as Text | null;
  while (node) {
    nodes.push(node);
    node = walker.nextNode() as Text | null;
  }
  return nodes;
}

function moveWithinWrappedLine(direction: 'up' | 'down') {
  const store = useCursorStore.getState();
  if (store.mode !== 'normal' || store.cursor.target.kind !== 'block') return false;

  const selected = document.querySelector<HTMLElement>('[data-cursor="true"]');
  const content = selected?.querySelector<HTMLElement>('.line-block-content, .page-title-content');
  if (!content) return false;

  const characters: PositionedCharacter[] = [];
  let offset = 0;
  for (const node of selectableTextNodes(content)) {
    let utf16Offset = 0;
    for (const character of Array.from(node.data)) {
      const range = document.createRange();
      range.setStart(node, utf16Offset);
      range.setEnd(node, utf16Offset + character.length);
      const rect = range.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        characters.push({ offset, left: rect.left, top: rect.top });
      }
      offset += 1;
      utf16Offset += character.length;
    }
  }
  if (characters.length === 0) return false;

  const currentOffset = Math.min(
    Math.max(store.cursor.characterOffset ?? 0, 0),
    characters.at(-1)!.offset,
  );
  const current = characters.find((character) => character.offset === currentOffset)
    ?? characters.at(-1)!;
  const tops = Array.from(new Set(characters.map((character) => Math.round(character.top))))
    .sort((a, b) => a - b);
  const currentLine = tops.findIndex((top) => Math.abs(top - Math.round(current.top)) <= 1);
  const targetLine = currentLine + (direction === 'down' ? 1 : -1);
  if (currentLine < 0 || targetLine < 0 || targetLine >= tops.length) return false;
  const onTargetLine = characters.filter(
    (character) => Math.abs(Math.round(character.top) - tops[targetLine]) <= 1,
  );
  const nearest = onTargetLine.reduce((best, character) => (
    Math.abs(character.left - current.left) < Math.abs(best.left - current.left)
      ? character
      : best
  ));
  return store.moveCursorWithinBlock(store.cursor.target.blockId, nearest.offset);
}

export function useGlobalKeymap() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) {
        return;
      }
      if (
        useCursorStore.getState().mode === 'insert' &&
        target?.closest('.cm-editor')
      ) {
        return;
      }
      const activeStore = useCursorStore.getState();
      if (activeStore.pendingDocumentEdit || activeStore.pendingTableCommand) {
        if (!['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      // Tab must never hand focus to the browser's next focusable control.
      // For a normal-mode list item it changes the item's nesting instead.
      if (event.key === 'Tab') {
        if (
          activeStore.mode === 'normal' &&
          activeStore.cursor.target.kind === 'block'
        ) {
          activeStore.requestDocumentEdit(
            event.shiftKey ? 'outdentLine' : 'indentLine',
          );
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const store = useCursorStore.getState();
        const shortcut = event.key.toLowerCase();
        if (shortcut === 'c' || shortcut === 'x') {
          store.requestDocumentEdit(
            store.mode === 'visual'
              ? shortcut === 'c' ? 'yankSelection' : 'deleteSelection'
              : shortcut === 'c' ? 'yankLine' : 'deleteLine',
          );
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (shortcut === 'v') {
          event.preventDefault();
          event.stopPropagation();
          void navigator.clipboard?.readText()
            .then((text) => store.requestDocumentEdit('pasteAfter', text))
            .catch(() => store.requestDocumentEdit('pasteAfter'));
          return;
        }
        if (shortcut === 'z') {
          store.requestDocumentEdit(event.shiftKey ? 'redo' : 'undo');
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (shortcut === 'r') {
          store.requestDocumentEdit('redo');
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
      if (
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        ['b', 'd', 'f', 'u'].includes(event.key)
      ) {
        const handled = useCursorStore.getState().handleKey(`Control+${event.key}`);
        if (handled) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }

      if (
        activeStore.mode === 'normal' &&
        !event.isComposing &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        (event.key === '/' || event.key === 'n' || event.key === 'N')
      ) {
        activeStore.requestDocumentSearch(
          event.key === '/' ? 'open' : event.key === 'n' ? 'next' : 'previous',
        );
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (
        !event.isComposing &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        (event.key === 'j' || event.key === 'ArrowDown' || event.key === 'k' || event.key === 'ArrowUp')
      ) {
        const handled = moveWithinWrappedLine(
          event.key === 'j' || event.key === 'ArrowDown' ? 'down' : 'up',
        );
        if (handled) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
      if (
        event.isComposing ||
        event.key === 'Process' ||
        event.keyCode === 229 ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }

      const handled = useCursorStore.getState().handleKey(event.key);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);
}
