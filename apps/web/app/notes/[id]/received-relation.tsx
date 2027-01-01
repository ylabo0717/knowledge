'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Tooltip } from '../../../components/ui/tooltip';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { SECTION_LINES_MAX } from '../../../lib/connection-display';
import { useReopened } from '../../../lib/server-value';
import { Failure } from '../../failure-message';
import { actionButton } from '../../styles';

/**
 * 本文の見出しの下に出ている関係の行を、この画面で外したものだけ隠す。返す関数で、外したか戻したかを伝える。
 * 画面を読み直すと本文が作り直され、面を開いたボタン（trigger）とフォーカスの戻り先がなくなるので、行だけを隠す。
 * 離れたページも隠れて残り、相手のノートにも同じ関係の行があるので、ボタンのある本文の中だけを変える。
 * 上限で隠れていた行があれば、外した分だけ続きを見せる。開き直したら届いた本文に合わせる（ほかの画面で戻していることがある）
 */
export function useRemovedLines(trigger: HTMLElement | null) {
  const [removed, setRemoved] = useState<readonly string[]>([]);
  useReopened(() => setRemoved([]));
  useEffect(() => {
    for (const list of trigger?.closest('.note-body')?.querySelectorAll('.section-relations') ??
      []) {
      let shown = 0;
      for (const line of list.querySelectorAll<HTMLElement>('[data-relation]')) {
        line.hidden = shown === SECTION_LINES_MAX || removed.includes(line.dataset.relation ?? '');
        if (!line.hidden) shown++;
      }
    }
  }, [trigger, removed]);
  return (relationId: string, hidden: boolean) =>
    setRemoved((now) => {
      const others = now.filter((id) => id !== relationId);
      return hidden ? [...others, relationId] : others;
    });
}

/** ほかのノートがこのノートに付けた関係を、このノートの持ち主が外すボタン。外したあとは「元に戻す」に替わる。もう外してあれば initiallyHidden で「元に戻す」から始める */
export function ReceivedRelation({
  id,
  relationId,
  initiallyHidden = false,
  onChange,
}: {
  id: string;
  relationId: string;
  initiallyHidden?: boolean;
  /** API が確定した状態を返したとき */
  onChange?: (relationId: string, hidden: boolean) => void;
}) {
  const t = useTranslations('Connections.received');
  const errorMessage = useApiErrorMessage();
  /** ここで押して確定した状態。まだ押していなければ null */
  const [changed, setChanged] = useState<boolean | null>(null);
  const hidden = changed ?? initiallyHidden;
  const [failure, setFailure] = useState<string | null>(null);
  const sending = useRef(false);

  const toggle = async () => {
    // disabled にするとフォーカスが外れる。送っている間に押しても、もう一度は送らない
    if (sending.current) return;
    sending.current = true;
    setFailure(null);
    try {
      const relation = { id, relationId };
      const now = hidden
        ? await browserApi.notes.showRelation(relation)
        : await browserApi.notes.hideRelation(relation);
      setChanged(now.hidden);
      onChange?.(relationId, now.hidden);
    } catch (error) {
      setFailure(errorMessage(error, t('failed')));
    } finally {
      sending.current = false;
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 text-meta">
      <span role="status" className="text-muted empty:hidden">
        {changed && t('hidden')}
      </span>
      <Tooltip
        tip={hidden ? null : t('guide')}
        trigger={
          <button
            type="button"
            onClick={toggle}
            className={actionButton}
            data-agent-confirm={t(hidden ? 'confirmShow' : 'confirmHide')}
          >
            {t(hidden ? 'undo' : 'hide')}
          </button>
        }
      />
      {failure !== null && <Failure className="m-0 basis-full">{failure}</Failure>}
    </div>
  );
}
