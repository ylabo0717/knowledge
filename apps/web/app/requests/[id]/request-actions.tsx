'use client';

import { ORPCError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { browserApi, type OperationRequest, type TokenWrite } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { rememberLocale } from '../../../lib/locale';
import { announceMeChanged } from '../../../lib/me-changed';
import { isDangerous } from '../../../lib/operation-request';
import { settlePendingSaves } from '../../../lib/pending-saves';
import { rememberLeftTrash, rememberTrashed } from '../../../lib/trashed-notes';
import { Failure } from '../../failure-message';
import { CopyRow } from '../../settings/tokens/copy-button';
import { actions, notice } from '../../styles';
import { leaveAfterLogout } from '../../use-logout';

type Problem = NonNullable<OperationRequest['error']>;

/** 同じタブのほかの画面とヘッダーに残っている古い表示を直す。それぞれの操作の画面で行うのと同じ */
function followUp({ operation, input, result }: OperationRequest) {
  if (operation === 'me.update') {
    const { locale } = input as { locale?: Parameters<typeof rememberLocale>[0] };
    if (locale) rememberLocale(locale);
  }
  if (['me.update', 'me.avatar.delete', 'me.avatar.set'].includes(operation)) announceMeChanged();
  if (operation === 'me.tokens.revert') {
    const { notes } = result as { notes: Pick<TokenWrite, 'id' | 'action'>[] };
    for (const { id, action } of notes) if (action === 'trash') rememberTrashed(id);
  }
  if (operation === 'notes.purge') {
    rememberLeftTrash((input as { params: { id: string } }).params.id);
  }
}

/**
 * 依頼の対象と内容を見せ、実行するか、キャンセルする。終わったあとは結果を出す。
 * 発行したトークンの値は実行の応答でしか受け取れないので、画面を読み直しても残す
 */
export function RequestActions({
  request,
  seen,
  problem,
  children,
}: {
  request: OperationRequest;
  /** 見せている対象を表す印。いま実行できなければ null */
  seen: string | null;
  /** いま実行できない理由 */
  problem: Problem | null;
  /** 対象と内容 */
  children?: ReactNode;
}) {
  const t = useTranslations('OperationRequest');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  /** 実行を頼んだときに見せていた対象と内容。終わると API は対象を読まないので、何をしたかが分かるように残す */
  const [confirmed, setConfirmed] = useState<ReactNode>(null);
  const [answered, setAnswered] = useState<OperationRequest | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const outcome = useRef<HTMLDivElement>(null);
  const { id, operation } = request;
  const current = answered ?? request;

  // 押したボタンは消えるので、フォーカスを結果へ移す
  useEffect(() => {
    if (answered !== null) outcome.current?.focus();
  }, [answered]);

  const reason = ({ code, message, data }: Problem) =>
    errorMessage(new ORPCError(code, { defined: true, message, data }), message);
  /** サーバーの問題で失敗したときは、途中まで実行したかもしれない */
  const uncertain = current.error?.code === 'INTERNAL_SERVER_ERROR';

  /** 依頼がほかのブラウザーで実行済みでも、このブラウザーからログアウトしてから移る */
  async function leave() {
    const { error: missed } = await safe(browserApi.auth.logout());
    if (missed === null) leaveAfterLogout();
    else setError(t('failed'));
  }

  async function approve() {
    if (seen === null) return;
    if (operation === 'auth.logout' && !(await settlePendingSaves())) {
      setError(t('unsaved'));
      return;
    }
    const result = await safe(browserApi.operationRequests.approve({ id, seen }));
    if (operation === 'auth.logout') {
      // 応答だけが届かずに押し直したときは、もうログアウトしている
      const gone = result.error instanceof ORPCError && result.error.code === 'UNAUTHORIZED';
      if (gone || result.data?.request.state === 'succeeded') return leave();
    }
    if (result.error !== null) {
      setError(errorMessage(result.error, t('failed')));
      // ログアウトしたかもしれないときに読み直すと、この端末の記録を片付けずにログインの画面へ移る
      if (operation === 'auth.logout') return;
      // 対象が変わっていれば、いまの対象を見せ直す
      router.refresh();
      return;
    }
    const { request: done, secret: issued } = result.data;
    setSecret(issued);
    setConfirmed(children);
    setAnswered(done);
    if (done.state === 'succeeded') {
      followUp(done);
    }
    router.refresh();
  }

  async function cancel() {
    const result = await safe(browserApi.operationRequests.cancel({ id }));
    if (result.error !== null) setError(errorMessage(result.error, t('cancelFailed')));
    else {
      setConfirmed(children);
      setAnswered(result.data);
    }
  }

  async function send(act: () => Promise<void>) {
    if (sending) return;
    setSending(true);
    setError(null);
    await act();
    setSending(false);
  }

  /** 発行できたかもしれないのに、値を渡せなかった（応答が届かなかったか、読み直した） */
  const lost =
    operation === 'me.tokens.create' &&
    secret === null &&
    (current.state === 'succeeded' || current.state === 'unknown' || uncertain);
  const effect = `effect.${operation}` as Parameters<typeof t.has>[0];

  if (current.state !== 'pending') {
    return (
      <>
        {confirmed ?? children}
        <div ref={outcome} role="status" tabIndex={-1} className={notice}>
          <p className="m-0">
            {t(`state.${uncertain ? 'unknown' : current.state}`)}{' '}
            {current.error && !uncertain && reason(current.error)}
          </p>
          {secret !== null && (
            <>
              <p className="mt-3 mb-2">{t('secret')}</p>
              <CopyRow value={secret} />
            </>
          )}
          {lost && <p className="mt-3 mb-0">{t('lost')}</p>}
        </div>
      </>
    );
  }
  return (
    <>
      {t.has(effect) && <p>{t(effect as 'effect.announcement')}</p>}
      {children}
      {problem && <Failure className="mb-4">{reason(problem)}</Failure>}
      {error && <Failure className="mb-4">{error}</Failure>}
      <div className={actions}>
        {seen !== null && (
          <Button
            tone={isDangerous(operation) ? 'danger' : 'primary'}
            disabled={sending}
            onClick={() => send(approve)}
          >
            {t(`action.${operation}`)}
          </Button>
        )}
        <Button disabled={sending} onClick={() => send(cancel)}>
          {t('cancel')}
        </Button>
      </div>
    </>
  );
}
