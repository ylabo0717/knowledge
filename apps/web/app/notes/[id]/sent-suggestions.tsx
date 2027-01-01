'use client';

import { isDefinedError, safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { Button } from '../../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTextTrigger,
  DialogTitle,
} from '../../../components/ui/dialog';
import { CompareIcon } from '../../../components/ui/icons';
import { browserApi, type ReaderSuggestion } from '../../../lib/api';
import { useApiErrorText } from '../../../lib/api-error-message';
import { requestFailure } from '../../../lib/request-failure';
import { useCheck } from '../../../lib/use-check';
import { useNoteWords } from '../../../lib/use-note-words';
import { Failure } from '../../failure-message';
import { actionButton, actions, badge, hint } from '../../styles';
import { Decided, TextChange } from '../suggestion-parts';
import { SectionRetry } from './section';

/**
 * 読む画面の題の下の「送った修正提案」。自分が読者としてこのノートに送った案と結果を見て、まだ決められていない案を取り下げる。
 * 書き手が決めた結果がすぐ見えるよう、開くたびに読み直す
 */
export function SentSuggestions({ noteId }: { noteId: string }) {
  const t = useTranslations('SentSuggestions');
  const [opening, setOpening] = useState(0);
  return (
    <Dialog onOpenChange={(open) => open && setOpening((n) => n + 1)}>
      <DialogTextTrigger className={actionButton}>
        <CompareIcon />
        {t('open')}
      </DialogTextTrigger>
      <DialogContent>
        <DialogTitle>{t('title')}</DialogTitle>
        <SentList key={opening} noteId={noteId} />
        <div className={`${actions} justify-end`}>
          <DialogClose>{t('close')}</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SentList({ noteId }: { noteId: string }) {
  const t = useTranslations('SentSuggestions');
  const check = useCheck(
    useMemo(
      () => async () => ({ value: await browserApi.readerSuggestions.list({ id: noteId }) }),
      [noteId],
    ),
  );
  if (check?.kind === 'failed') {
    return (
      <SectionRetry pending={false} onRetry={check.retry}>
        {t('failed')}
      </SectionRetry>
    );
  }
  if (check?.kind !== 'ready' || check.value.suggestions.length === 0) {
    return (
      <p role="status" className={`m-0 ${hint}`}>
        {t(check?.kind === 'ready' ? 'none' : 'loading')}
      </p>
    );
  }
  return (
    <ul className="m-0 grid min-h-0 list-none grid-cols-[minmax(0,1fr)] content-start gap-6 overflow-y-auto overscroll-contain p-0">
      {check.value.suggestions.map((suggestion) => (
        <Sent key={suggestion.id} noteId={noteId} initial={suggestion} />
      ))}
    </ul>
  );
}

/** 送った案 1 件。取り下げると（か、もう書き手が決めていれば）、ボタンの代わりに結果を出す */
function Sent({ noteId, initial }: { noteId: string; initial: ReaderSuggestion }) {
  const t = useTranslations('SentSuggestions');
  const { formatDateTime } = useNoteWords();
  const errorText = useApiErrorText();
  const [suggestion, setSuggestion] = useState(initial);
  const [sending, setSending] = useState<'idle' | 'sending' | ReturnType<typeof requestFailure>>(
    'idle',
  );
  const { id, status, original, replacement, reason, createdAt } = suggestion;

  const withdraw = async () => {
    setSending('sending');
    const { error, data } = await safe(
      browserApi.readerSuggestions.withdraw({ id: noteId, suggestionId: id }),
    );
    const settled =
      data ??
      (isDefinedError(error) && error.code === 'SUGGESTION_CLOSED' ? error.data.suggestion : null);
    setSending(
      settled === null || settled.status === 'open'
        ? requestFailure(error, t('unsettled'), errorText)
        : 'idle',
    );
    if (settled) setSuggestion(settled);
  };

  return (
    <li className="grid gap-2">
      <p className={`m-0 flex flex-wrap items-center gap-x-3 gap-y-1 ${hint}`}>
        {status === 'open' && <span className={badge}>{t('status.open')}</span>}
        <time dateTime={createdAt}>{t('sentAt', { at: formatDateTime(createdAt) })}</time>
      </p>
      <TextChange original={original} replacement={replacement} />
      {reason !== null && <p className="wrap-anywhere m-0 whitespace-pre-wrap">{reason}</p>}
      {status === 'open' ? (
        <div className={actions} data-agent-confirm={t('agent')}>
          <Button
            size="small"
            aria-label={t('withdrawOf', { text: original })}
            onClick={withdraw}
            disabled={sending === 'sending'}
          >
            {t('withdraw')}
          </Button>
        </div>
      ) : (
        <Decided>{t(`status.${status}`)}</Decided>
      )}
      {typeof sending === 'object' && (
        <Failure className="m-0" loginRequired={sending.loginRequired}>
          {sending.message}
        </Failure>
      )}
    </li>
  );
}
