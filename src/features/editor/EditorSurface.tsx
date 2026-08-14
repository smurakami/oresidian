import {
  defaultKeymap,
  deleteCharBackward,
  history,
  historyKeymap,
} from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { useLayoutEffect, useRef } from 'react';
import { canUseVaultIpc } from '../../ipc/vault';

export type EditorCursorSnapshot = {
  head: number;
  from: number;
  to: number;
  line: number;
  column: number;
};

type EditorSurfaceProps = {
  value: string;
  valueVersion?: string;
  label: string;
  onChange: (value: string) => void;
  onEscape: (cursor: EditorCursorSnapshot) => void;
  onMovePastStart?: (cursor: EditorCursorSnapshot) => void;
  onMovePastEnd?: (cursor: EditorCursorSnapshot) => void;
  onSplitLine?: (cursor: EditorCursorSnapshot) => void;
  onJoinPrevious?: (cursor: EditorCursorSnapshot) => void;
  onIndent?: (cursor: EditorCursorSnapshot) => void;
  onOutdent?: (cursor: EditorCursorSnapshot) => void;
  onSave?: () => void;
  onMediaDrop?: (paths: string[]) => Promise<string | undefined>;
  initialCursorOffset?: number;
  singleLine?: boolean;
  selectAllOnFocus?: boolean;
};

export function EditorSurface({
  value,
  valueVersion,
  label,
  onChange,
  onEscape,
  onMovePastStart,
  onMovePastEnd,
  onSplitLine,
  onJoinPrevious,
  onIndent,
  onOutdent,
  onSave,
  onMediaDrop,
  initialCursorOffset = 0,
  singleLine = false,
  selectAllOnFocus = false,
}: EditorSurfaceProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView>(null);
  const onChangeRef = useRef(onChange);
  const onEscapeRef = useRef(onEscape);
  const onMovePastStartRef = useRef(onMovePastStart);
  const onMovePastEndRef = useRef(onMovePastEnd);
  const onSplitLineRef = useRef(onSplitLine);
  const onJoinPreviousRef = useRef(onJoinPrevious);
  const onIndentRef = useRef(onIndent);
  const onOutdentRef = useRef(onOutdent);
  const onSaveRef = useRef(onSave);
  const onMediaDropRef = useRef(onMediaDrop);
  // `value` is normally the initial value for an Insert session.  Some edits
  // deliberately change the Markdown structure while that session is still
  // open, though (for example, typing a list marker).  Keep track of the
  // value supplied by the parent so that transition can update CodeMirror
  // without tearing its focused DOM node down.
  const externalValueRef = useRef({ value, valueVersion });

  onChangeRef.current = onChange;
  onEscapeRef.current = onEscape;
  onMovePastStartRef.current = onMovePastStart;
  onMovePastEndRef.current = onMovePastEnd;
  onSplitLineRef.current = onSplitLine;
  onJoinPreviousRef.current = onJoinPrevious;
  onIndentRef.current = onIndent;
  onOutdentRef.current = onOutdent;
  onSaveRef.current = onSave;
  onMediaDropRef.current = onMediaDrop;

  useLayoutEffect(() => {
    if (!hostRef.current) return undefined;

    const cursorSnapshot = (view: EditorView): EditorCursorSnapshot => {
      const head = view.state.selection.main.head;
      const line = view.state.doc.lineAt(head);
      return {
        head,
        from: view.state.selection.main.from,
        to: view.state.selection.main.to,
        line: line.number,
        column: Array.from(line.text.slice(0, head - line.from)).length,
      };
    };

    const hasVisualLine = (view: EditorView, forward: boolean) => {
      const selection = view.state.selection.main;
      const moved = view.moveVertically(selection, forward);
      if (moved.head === selection.head) return false;
      const currentCoordinates = view.coordsAtPos(selection.head, forward ? 1 : -1);
      const movedCoordinates = view.coordsAtPos(moved.head, forward ? 1 : -1);
      if (!currentCoordinates || !movedCoordinates) return true;
      return forward
        ? movedCoordinates.top > currentCoordinates.top + 1
        : movedCoordinates.top < currentCoordinates.top - 1;
    };

    const joinPreviousAtStart = (view: EditorView) => {
      const callback = onJoinPreviousRef.current;
      const selection = view.state.selection.main;
      if (!callback || !selection.empty || selection.head !== 0) return false;
      callback(cursorSnapshot(view));
      return true;
    };

    const state = EditorState.create({
      doc: value,
      selection: selectAllOnFocus
        ? { anchor: 0, head: value.length }
        : { anchor: Math.min(Math.max(initialCursorOffset, 0), value.length) },
      extensions: [
        history(),
        markdown(),
        EditorView.lineWrapping,
        keymap.of([
          {
            key: 'Escape',
            run: (view) => {
              onEscapeRef.current(cursorSnapshot(view));
              return true;
            },
          },
          {
            key: 'Enter',
            run: (view) => {
              const callback = onSplitLineRef.current;
              if (singleLine) {
                if (callback) callback(cursorSnapshot(view));
                return true;
              }
              if (!callback) return false;
              callback(cursorSnapshot(view));
              return true;
            },
          },
          {
            key: 'Tab',
            run: (view) => {
              if (singleLine) return true;
              const callback = onIndentRef.current;
              if (!callback) return false;
              callback(cursorSnapshot(view));
              return true;
            },
          },
          {
            key: 'Shift-Tab',
            run: (view) => {
              if (singleLine) return true;
              const callback = onOutdentRef.current;
              if (!callback) return false;
              callback(cursorSnapshot(view));
              return true;
            },
          },
          {
            key: 'Backspace',
            run: joinPreviousAtStart,
          },
          {
            key: 'Ctrl-h',
            run: (view) => joinPreviousAtStart(view) || deleteCharBackward(view),
          },
          {
            key: 'ArrowDown',
            run: (view) => {
              const callback = onMovePastEndRef.current;
              const selection = view.state.selection.main;
              if (
                !callback ||
                !selection.empty ||
                hasVisualLine(view, true)
              ) {
                return false;
              }
              callback(cursorSnapshot(view));
              return true;
            },
          },
          {
            key: 'ArrowUp',
            run: (view) => {
              const callback = onMovePastStartRef.current;
              const selection = view.state.selection.main;
              if (
                !callback ||
                !selection.empty ||
                hasVisualLine(view, false)
              ) {
                return false;
              }
              callback(cursorSnapshot(view));
              return true;
            },
          },
          {
            key: 'Mod-s',
            run: () => {
              onSaveRef.current?.();
              return onSaveRef.current !== undefined;
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const next = update.state.doc.toString();
            if (singleLine && /[\r\n\t]/.test(next)) {
              update.view.dispatch({
                changes: {
                  from: 0,
                  to: update.state.doc.length,
                  insert: next.replace(/[\r\n\t]/g, ''),
                },
              });
              return;
            }
            onChangeRef.current(next);
          }
        }),
        EditorView.contentAttributes.of({
          'aria-label': label,
          'data-testid': 'insert-editor',
        }),
        EditorView.theme({
          '&': {
            backgroundColor: 'transparent',
            color: 'inherit',
            fontSize: 'inherit',
          },
          '&.cm-focused': { outline: 'none' },
          '.cm-content': {
            caretColor: 'var(--accent-strong)',
            fontFamily: 'inherit',
            padding: '0',
          },
          '.cm-scroller': {
            fontFamily: 'inherit',
            lineHeight: 'inherit',
          },
          '.cm-line': {
            padding: '0',
            font: 'inherit',
            lineHeight: 'inherit',
          },
          '.cm-gutters': { display: 'none' },
          '.cm-cursor': { borderLeftColor: 'var(--accent-strong)' },
          '.cm-selectionBackground, ::selection': {
            backgroundColor: 'color-mix(in srgb, var(--accent) 28%, transparent) !important',
          },
        }),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    view.focus();

    let disposed = false;
    let unlisten: (() => void) | undefined;
    if (onMediaDrop && canUseVaultIpc()) {
      void getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type !== 'drop' || disposed || !hostRef.current?.contains(document.activeElement)) return;
        void onMediaDropRef.current?.(event.payload.paths).then((markdown) => {
          if (!markdown || disposed) return;
          const selection = view.state.selection.main;
          const inserted = markdown.endsWith('\n') ? markdown : `${markdown}\n`;
          view.dispatch({
            changes: { from: selection.from, to: selection.to, insert: inserted },
            selection: { anchor: selection.from + inserted.length },
          });
          view.focus();
        });
      }).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      });
    }

    return () => {
      disposed = true;
      unlisten?.();
      view.destroy();
      viewRef.current = null;
    };
    // The editor owns its document for the duration of one Insert session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCursorOffset, label]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (
      !view ||
      (externalValueRef.current.value === value && externalValueRef.current.valueVersion === valueVersion)
    ) return;
    externalValueRef.current = { value, valueVersion };

    const selection = view.state.selection.main;
    const head = Math.min(selection.head, value.length);
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      selection: { anchor: head },
    });

    // A source-structure update is published by React while the current
    // contenteditable is being reconciled.  Focusing immediately can be
    // overwritten by that commit in WebKit, leaving Insert mode active but
    // with no visible native caret until the page is reopened.  Restore focus
    // after the commit instead, while retaining the same EditorView instance.
    const frame = requestAnimationFrame(() => view.focus());
    return () => cancelAnimationFrame(frame);
  }, [value, valueVersion]);

  return <div className="editor-surface" ref={hostRef} />;
}
