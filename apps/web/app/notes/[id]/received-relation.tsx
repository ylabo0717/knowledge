'use client';

import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Tooltip } from '../../../components/ui/tooltip';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { Failure } from '../../failure-message';
import { actionButton } from '../../styles';

/**
 * ほかのノートがこのノートに付けた関係を、このノートの持ち主が外すボタン。外したあとは「元に戻す」に替わる。
 * 本文の見出しの下に出ている行も、API が返した状態に合わせて、その場で隠すか出す。画面を読み直すと本文が作り直され、
 * 面を開いたボタンとフォーカスの戻り先がなくなる
 */
export function ReceivedRelation({ id, relationId }: { id: string; relationId: string }) {
  const t = useTranslations('Connections.received');
  const errorMessage = useApiErrorMessage();
  const [hidden, setHidden] = useState(false);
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
      setHidden(now.hidden);
      const line = document.querySelector<HTMLElement>(
        `.section-relations [data-relation="${CSS.escape(relationId)}"]`,
      );
      if (line) line.hidden = now.hidden;
    } catch (error) {
      setFailure(errorMessage(error, t('failed')));
    } finally {
      sending.current = false;
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 text-meta">
      <span role="status" className="text-muted empty:hidden">
        {hidden && t('hidden')}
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
