'use client';

import { safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import { ArrowRightIcon, UserIcon, XIcon } from '../../components/ui/icons';
import { type AdminUser, browserApi } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { requestFailure } from '../../lib/request-failure';
import { Failure } from '../failure-message';
import { type PersonCandidate, PersonSearch } from '../notes/person-search';
import { actions } from '../styles';

type Recipient = Pick<PersonCandidate, 'handle' | 'displayName'>;

/**
 * 一覧の無効の人の行の「ノートを引き継ぐ」。ダイアログで引き継ぐ人を 1 人選んで確かめ、結果もダイアログに出す。
 * 候補（GET /users）に自分は出ないので、me を選ぶボタンを別に置く
 */
export function TransferNotesButton({ user, me }: { user: AdminUser; me: Recipient }) {
  const t = useTranslations('TransferNotes');
  const target = { displayName: user.displayName, handle: user.handle };
  return (
    <Dialog>
      <DialogTrigger aria-label={t('label', target)}>
        <ArrowRightIcon />
        {t('open')}
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{t('title', target)}</DialogTitle>
        <TransferForm user={user} me={me} />
      </DialogContent>
    </Dialog>
  );
}

/** ダイアログの中身と操作。閉じると消えるので、開き直すと初めからになる */
function TransferForm({ user, me }: { user: AdminUser; me: Recipient }) {
  const t = useTranslations('TransferNotes');
  const errorMessage = useApiErrorMessage();
  const [to, setTo] = useState<Recipient | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 書いたかどうかが分からない要求があったか。あれば、押し直した結果の 0 件は、前の要求で済んでいるからかもしれない */
  const [unsettled, setUnsettled] = useState(false);
  const [done, setDone] = useState<{ count: number; to: Recipient } | null>(null);

  const result = useRef<HTMLParagraphElement>(null);
  // 押したボタンが結果と入れ替わって消えるので、フォーカスを結果へ移す
  useEffect(() => {
    if (done !== null) result.current?.focus();
  }, [done]);

  function choose(person: Recipient) {
    setTo(person);
    setError(null);
  }

  async function transfer(recipient: Recipient) {
    setPending(true);
    setError(null);
    const sent = await safe(
      browserApi.admin.users.transferNotes({ id: user.id, to: recipient.handle }),
    );
    setPending(false);
    if (sent.error !== null) {
      const reason = errorMessage(sent.error, t('failed'));
      const failure = requestFailure(sent.error, t('unsettled'), () => reason);
      setError(failure.message);
      if (failure.unknown) setUnsettled(true);
      return;
    }
    setDone({ count: sent.data.count, to: recipient });
  }

  return (
    <>
      <div className="grid content-start gap-3 overflow-y-auto overscroll-contain p-0.5">
        {done !== null ? (
          <p ref={result} tabIndex={-1} role="status" className="m-0 wrap-anywhere">
            {done.count === 0 && unsettled
              ? t('nothingLeft')
              : t('done', { count: done.count, ...done.to })}
          </p>
        ) : (
          <>
            <DialogDescription>{t('description')}</DialogDescription>
            <PersonSearch
              label={t('recipient')}
              placeholder={t('placeholder')}
              confirmText={(name) => t('agentChoose', { name })}
              isChosen={(handle) => handle === to?.handle}
              onSelect={choose}
            />
            {to?.handle !== me.handle && (
              <div>
                <Button size="small" onClick={() => choose(me)}>
                  <UserIcon />
                  {t('chooseMe')}
                </Button>
              </div>
            )}
            <p role="status" className="m-0 wrap-anywhere">
              {to === null ? t('notChosen') : t('chosen', { ...to })}
            </p>
            {error !== null && <Failure className="m-0">{error}</Failure>}
          </>
        )}
      </div>
      <div className={actions}>
        <DialogClose>
          <XIcon />
          {t(done === null ? 'cancel' : 'close')}
        </DialogClose>
        {done === null && (
          <Button
            tone="primary"
            disabled={to === null || pending}
            onClick={() => to !== null && transfer(to)}
            data-agent-confirm={t('confirm', {
              from: user.displayName,
              to: to?.displayName ?? '',
            })}
          >
            <ArrowRightIcon />
            {t('transfer')}
          </Button>
        )}
      </div>
    </>
  );
}
