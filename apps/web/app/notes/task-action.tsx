'use client';
import type { EditorState } from '@codemirror/state';
import { EditorView } from 'codemirror';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { CheckSquareIcon, SquareIcon } from '../../components/ui/icons';
import type { EditorBody } from '../../lib/editor-body';
import { treeGrew, treeSoFar } from '../../lib/syntax-tree';
import { sideButton } from './markdown-editor';

function selectedTask(state: EditorState) {
  if (!state.selection.main.empty || state.readOnly) return null;
  const line = state.doc.lineAt(state.selection.main.head);
  const index = line.text.search(/\[[ xX]\]/);
  if (index < 0) return null;
  const pos = line.from + index + 1;
  if (treeSoFar(state).resolveInner(pos).name !== 'TaskMarker') return null;
  return { pos, line: line.number, done: line.text[index + 1] !== ' ' };
}

export function useTaskAction(body: EditorBody, closed: 'yes' | 'no' | null) {
  const t = useTranslations('Editor');
  const scopeId = useId();
  const [selected, setSelected] = useState<ReturnType<typeof selectedTask>>(null);
  const [extension] = useState(() =>
    EditorView.updateListener.of((update) => {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.state.readOnly !== update.startState.readOnly ||
        treeGrew(update)
      ) {
        setSelected(selectedTask(update.state));
      }
    }),
  );
  function toggle() {
    const view = body.view;
    if (!view || !selected) return;
    const task = selectedTask(view.state);
    if (!task || selected.pos !== task.pos || selected.done !== task.done) return;
    view.dispatch({
      changes: { from: task.pos, to: task.pos + 1, insert: task.done ? ' ' : 'x' },
      scrollIntoView: true,
      userEvent: 'input',
    });
    view.focus();
  }
  const label =
    selected && t(selected.done ? 'reopenTask' : 'completeTask', { line: selected.line });
  const scope = closed === null ? t('taskScope') : t('taskScopePublished', { closed });
  return {
    extension,
    button: selected && (
      <>
        <button
          type="button"
          aria-describedby={scopeId}
          title={`${label}\n${scope}`}
          className={sideButton}
          onClick={toggle}
        >
          {selected.done ? (
            <SquareIcon className="size-5" />
          ) : (
            <CheckSquareIcon className="size-5" />
          )}
          <span className="sr-only">{label}</span>
        </button>
        <span id={scopeId} className="sr-only">
          {scope}
        </span>
      </>
    ),
  };
}
