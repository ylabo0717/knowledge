import type { NoteDraft } from './api';
import { type AutosaveEvent, type AutosaveState, initialAutosave, transition } from './autosave';

/** 共同編集者と交代で書くときの、書いている人（userId）から見た下書きの読み方 */

/** 共同編集者として書いているか。違えば持ち主（下書きを読めるのは、この 2 通りの人だけ） */
export const isCoEditor = ({ coEditors }: Pick<NoteDraft, 'coEditors'>, userId: string): boolean =>
  coEditors.some(({ id }) => id === userId);

/** 共同編集者がいるか。まだ作っていないノート（null）にはいない */
export const hasCoEditors = (note: Pick<NoteDraft, 'coEditors'> | null): boolean =>
  note !== null && note.coEditors.length > 0;

/** 下書きを読んだ結果のイベント。ほかの人が編集していれば待ち、そうでなければ読んだ下書きに合わせる。since は読み始めたときの note */
export const lookedEvent = (
  since: AutosaveState['note'],
  current: NoteDraft,
  userId: string,
): AutosaveEvent =>
  current.editing !== null && current.editing.editor.id !== userId
    ? { type: 'beingEdited', since, current }
    : { type: 'shownAgain', since, current };

/** すでにあるノートの書く画面を開いたときの状態。ほかの人が編集していれば、書けない状態で始める */
export function openedAutosave(note: NoteDraft, userId: string): AutosaveState {
  const state = initialAutosave(note);
  return transition(state, lookedEvent(state.note, note, userId)).state;
}
