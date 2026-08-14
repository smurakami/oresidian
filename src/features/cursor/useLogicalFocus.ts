import { useEffect } from 'react';
import { useCursorStore } from '../../stores/cursorStore';

// Keyboard-driven page movement duration. Lower values feel snappier;
// higher values make Ctrl+d/u and cursor-following more gradual.
export const KEYBOARD_SCROLL_DURATION_MS = 150;

function prefersReducedMotion() {
  return typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function scrollTargetForSelected(scroller: HTMLElement, selected: HTMLElement) {
  const scrollerRect = scroller.getBoundingClientRect();
  // The selected block can be much taller than the actual Vim cursor (for
  // wrapped text, tables, and headings). Follow the cursor rectangle itself
  // so scrolling begins as soon as it reaches the viewport edge.
  const cursor = selected.querySelector<HTMLElement>('.vim-character-cursor');
  const selectedRect = cursor?.getBoundingClientRect() ?? selected.getBoundingClientRect();
  const padding = 2;
  if (selectedRect.top < scrollerRect.top + padding) {
    return scroller.scrollTop + selectedRect.top - scrollerRect.top - padding;
  }
  if (selectedRect.bottom > scrollerRect.bottom - padding) {
    return scroller.scrollTop + selectedRect.bottom - scrollerRect.bottom + padding;
  }
  return scroller.scrollTop;
}

function animateScroll(scroller: HTMLElement, requestedTop: number) {
  const maximum = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const targetTop = Math.min(maximum, Math.max(0, requestedTop));
  const initialTop = scroller.scrollTop;
  if (prefersReducedMotion() || Math.abs(targetTop - initialTop) < 1) {
    scroller.scrollTop = targetTop;
    return undefined;
  }
  const startedAt = performance.now();
  let frame: number | undefined;
  const step = (now: number) => {
    const progress = Math.min(1, (now - startedAt) / KEYBOARD_SCROLL_DURATION_MS);
    const eased = 1 - (1 - progress) ** 3;
    scroller.scrollTop = initialTop + (targetTop - initialTop) * eased;
    if (progress < 1) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
}

export function useLogicalFocus() {
  const cursor = useCursorStore((state) => state.cursor);
  const mode = useCursorStore((state) => state.mode);
  const navigableNodes = useCursorStore((state) => state.navigableNodes);

  useEffect(() => {
    if (mode === 'insert') return;
    let cancelScroll: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      const selected = document.querySelector<HTMLElement>('[data-cursor="true"]');
      selected?.focus({ preventScroll: true });
      const scroller = selected?.closest<HTMLElement>('.workspace-scroll');
      const target = cursor.target;
      const first = navigableNodes[0];
      const last = navigableNodes.at(-1);

      if (scroller && target.kind === 'block' && target.blockId === first?.id) {
        cancelScroll = animateScroll(scroller, 0);
      } else if (scroller && target.kind === 'block' && target.blockId === last?.id) {
        cancelScroll = animateScroll(scroller, scroller.scrollHeight);
      } else if (scroller && selected) {
        cancelScroll = animateScroll(scroller, scrollTargetForSelected(scroller, selected));
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelScroll?.();
    };
  }, [cursor, mode, navigableNodes]);
}
