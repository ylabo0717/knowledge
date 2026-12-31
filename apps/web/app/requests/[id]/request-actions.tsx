'use client';

import { ORPCError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { browserApi, type OperationRequest } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { rememberLocale } from '../../../lib/locale';
import { isDangerous } from '../../../lib/operation-request';
import { settlePendingSaves } from '../../../lib/pending-saves';
import { Failure } from '../../failure-message';
import { CopyButton } from '../../settings/tokens/copy-button';
import { actions, copyValue, notice } from '../../styles';
import { leaveAfterLogout } from '../../use-logout';

type Problem = NonNullable<OperationRequest['error']>;

/**
 * 依頼を実行するか、キャンセルする。終わったあとは結果を出す。
 * 発行したトークンの値は実行の応答でしか受け取れないので、画面を読み直しても残す
 */
export function RequestActions({
  request,
  seen,
  problem,
}: {
  request: OperationRequest;
  /** 見せている対象を表す印。いま実行できなければ null */
  seen: string | null;
  /** いま実行できない理由 */
  problem: Problem | null;
}) {
  const t = useTranslations('OperationRequest');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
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

  async function approve() {
    if (seen === null) return;
    if (operation === 'auth.logout' && !(await settlePendingSaves())) {
      setError(t('unsaved'));
      return;
    }
    const result = await safe(browserApi.operationRequests.approve({ id, seen }));
    if (result.error !== null) {
      setError(errorMessage(result.error, t('failed')));
      // 対象が変わっていれば、いまの対象を見せ直す
      router.refresh();
      return;
    }
    const { request: done, secret: issued } = result.data;
    setSecret(issued);
    setAnswered(done);
    if (done.state === 'succeeded') {
      if (operation === 'auth.logout') return leaveAfterLogout();
      const { locale } = (done.input ?? {}) as { locale?: Parameters<typeof rememberLocale>[0] };
      if (operation === 'me.update' && locale) rememberLocale(locale);
    }
    router.refresh();
  }

  async function cancel() {
    const result = await safe(browserApi.operationRequests.cancel({ id }));
    if (result.error !== null) setError(errorMessage(result.error, t('cancelFailed')));
    else setAnswered(result.data);
  }

  async function send(act: () => Promise<void>) {
    if (sending) return;
    setSending(true);
    setError(null);
    await act();
    setSending(false);
  }

  if (current.state !== 'pending') {
    return (
      <div ref={outcome} role="status" tabIndex={-1} className={notice}>
        <p className="m-0">
          {t(`state.${uncertain ? 'unknown' : current.state}`)}{' '}
          {current.error && !uncertain && reason(current.error)}
        </p>
        {secret !== null && (
          <>
            <p className="mt-3 mb-2">{t('secret')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className={copyValue}>{secret}</code>
              <CopyButton value={secret} />
            </div>
          </>
        )}
      </div>
    );
  }
  return (
    <>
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
