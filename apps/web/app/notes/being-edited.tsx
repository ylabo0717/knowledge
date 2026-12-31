'use client';

import { isDefinedError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useEffectEvent } from 'react';
import { Button } from '../../components/ui/button';
import { PenIcon } from '../../components/ui/icons';
import { browserApi } from '../../lib/api';
import { type AutosaveState, createdNote, keptAfter, waitingToSave } from '../../lib/autosave';
import { hasCoEditors, lookedEvent } from '../../lib/co-editing';
import type { EditorSession } from '../../lib/editor-session';
import { useNoteWords } from '../../lib/use-note-words';
import { Failure } from '../failure-message';
import { actions, alert, noticeBox } from '../styles';
import { CopyDraft } from './copy-draft';

/** 共同編集中に下書きを読み直す間隔 */
export const LOOK_INTERVAL_MS = 5000;

type BeingEdited = Extract<AutosaveState['status'], { kind: 'beingEdited' }>;

/** 書き始める前にも交代が分かるよう、待っている人と共同編集中の書き手の両方で確かめる */
export function useTurns(session: EditorSession, state: AutosaveState): void {
  const router = useRouter();
  const look = useEffectEvent(async (onReturn: boolean) => {
    const { note, status } = session.state;
    if (
      note.id === null ||
      document.visibilityState === 'hidden' ||
      (status.kind === 'beingEdited' && status.takingOver)
    )
      return;
    const { error, data } = await safe(browserApi.notes.getDraft({ id: note.id }));
    // 読んでいる間に引き継ぎや保存を始めていれば、その結果に任せる
    if (session.state.status !== status) return;
    if (error !== null) {
      // 共同編集者から外されたか、ゴミ箱に移された
      if (isDefinedError(error) && error.code === 'NOT_FOUND') router.refresh();
      return;
    }
    const event = lookedEvent(note, data, session.writer);
    // 交代がない定期確認で、公開の確認中に選んだ公開先や保存の失敗を消さない
    if (
      status.kind === 'beingEdited' ||
      event.type === 'beingEdited' ||
      (onReturn && (hasCoEditors(note) || hasCoEditors(data)))
    ) {
      session.fire(event);
    }
  });
  const waiting = state.status.kind === 'beingEdited' && !state.status.takingOver;
  const note = createdNote(state);
  const shared = hasCoEditors(note);
  // 引き継ぎ直後でも定期確認を待たずに交代を知らせる。文字を打つたびに通信せず、保存待ちに変わったときだけ確かめる
  const writing = shared && waitingToSave(state);
  useEffect(() => {
    if (writing) void look(false);
  }, [writing]);
  const watching = waiting || (state.status.kind === 'idle' && shared);
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => void look(false), LOOK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [watching]);
  // 別のタブで初めて共同編集者を追加した場合も、戻ったときに確認する
  const canShare = note !== null && note.visibility !== 'private';
  useEffect(() => {
    if (!canShare) return;
    const onReturn = () => void look(true);
    document.addEventListener('visibilitychange', onReturn);
    return () => document.removeEventListener('visibilitychange', onReturn);
  }, [canShare]);
}

/**
 * ほかの人が編集していることの知らせと「編集を引き継ぐ」。最後に書いた日時を出し、待つか引き継ぐかを決められるようにする。
 * 保存できていない入力が残っていれば、そのことと、写す操作も出す。困ったことのないふつうの待ちは、エラーの色にしない
 */
export function BeingEditedPanel({
  state,
  status,
  onTakeOver,
}: {
  state: AutosaveState;
  status: BeingEdited;
  onTakeOver: (generation: number) => void;
}) {
  const t = useTranslations('Editor.beingEdited');
  const { authorName, formatDateTime } = useNoteWords();
  const { editing } = status.current;
  if (editing === null) return null;
  const name = authorName(editing.editor);
  const kept = keptAfter(state);
  return (
    <div className={kept && status.failure === null ? noticeBox : alert}>
      {/* 最後に書いた日時は読み直すたびに変わるので、変わらない文だけを読み上げる */}
      <p role="alert" className="mt-0 mb-2 font-semibold wrap-anywhere">
        {t('title', { name })}
      </p>
      <p className="mt-0 mb-2">
        {editing.lastEditedAt === null
          ? t('notWritten')
          : t('lastEditedAt', { at: formatDateTime(editing.lastEditedAt) })}
      </p>
      <p className="mt-0 mb-2 wrap-anywhere">{t('guide', { name })}</p>
      {!kept && <p className="mt-0 mb-2 font-semibold">{t('unsaved')}</p>}
      {status.failure !== null && <Failure className="mt-0 mb-2">{status.failure}</Failure>}
      <div className={actions}>
        <Button
          disabled={status.takingOver}
          data-agent-confirm={t('agent', { name })}
          onClick={() => onTakeOver(editing.generation)}
        >
          <PenIcon />
          {t(status.takingOver ? 'takingOver' : 'takeOver')}
        </Button>
        {!kept && <CopyDraft draft={state.draft} />}
      </div>
    </div>
  );
}
