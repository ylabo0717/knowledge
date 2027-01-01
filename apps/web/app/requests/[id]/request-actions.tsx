'use client';

import { SECRET_INPUT_MAX_LENGTH } from '@knowledge/contract';
import { ORPCError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import {
  browserApi,
  type OperationRequest,
  type OperationRequestReview,
  type TokenWrite,
} from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { rememberLocale } from '../../../lib/locale';
import { announceMeChanged } from '../../../lib/me-changed';
import { settlePendingSaves } from '../../../lib/pending-saves';
import { rememberLeftTrash, rememberTrashed } from '../../../lib/trashed-notes';
import { useNoteWords } from '../../../lib/use-note-words';
import { waitingRequests } from '../../../lib/waiting-requests';
import { SettingsField } from '../../admin/settings/settings-field';
import { Failure } from '../../failure-message';
import { CopyRow } from '../../settings/tokens/copy-button';
import { actions, notice } from '../../styles';
import { leaveAfterLogout } from '../../use-logout';

type SecretInput = NonNullable<OperationRequestReview['secretInput']>;
type Problem = NonNullable<OperationRequest['error']>;

/** 値を発行し、この画面にだけ出す操作と、発行するもの */
const ISSUED: Partial<Record<OperationRequest['operation'], 'token' | 'webhook'>> = {
  'admin.webhooks.create': 'webhook',
  'admin.webhooks.rotateSecret': 'webhook',
  'me.tokens.create': 'token',
};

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
  dangerous,
  secretInput,
  children,
}: {
  request: OperationRequest;
  /** 見せている対象を表す印。いま実行できなければ null */
  seen: string | null;
  /** いま実行できない理由 */
  problem: Problem | null;
  /** 取り消せないか、いまあるものを書き換える操作か */
  dangerous: boolean;
  /** 依頼には入れられず、ここで入力する秘密の値。なければ null */
  secretInput: SecretInput | null;
  /** 対象と内容 */
  children?: ReactNode;
}) {
  const t = useTranslations('OperationRequest');
  const errorMessage = useApiErrorMessage();
  const { formatDateTime } = useNoteWords();
  const router = useRouter();
  /** 実行を頼んだときに見せていた対象と内容。終わると API は対象を読まないので、何をしたかが分かるように残す */
  const [confirmed, setConfirmed] = useState<ReactNode>(null);
  const [answered, setAnswered] = useState<OperationRequest | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  /** 入力した秘密の値。依頼にも応答にも残らないので、送るまでここだけに置く */
  const [typed, setTyped] = useState('');
  const outcome = useRef<HTMLDivElement>(null);
  const { id, operation } = request;
  const current = answered ?? request;

  // 押したボタンは消えるので、フォーカスを結果へ移す。ベルからも、終えた依頼を消す
  useEffect(() => {
    if (answered === null) return;
    outcome.current?.focus();
    waitingRequests.reload();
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
    const result = await safe(
      browserApi.operationRequests.approve({
        id,
        seen,
        ...(secretInput && typed !== '' && { secretInput: typed }),
      }),
    );
    if (operation === 'auth.logout') {
      // 応答だけが届かずに押し直したときは、もうログアウトしている
      const gone = result.error instanceof ORPCError && result.error.code === 'UNAUTHORIZED';
      if (gone || result.data?.request.state === 'succeeded') return leave();
    }
    if (result.error !== null) {
      setError(errorMessage(result.error, t('failed')));
      // ログアウトしたかもしれないときに読み直すと、この端末の記録を片付けずにログインの画面へ移る
      if (operation === 'auth.logout') return;
      // 対象が変わっていれば、いまの対象を見せ直す。応答だけが届かず、もう終えているかもしれない
      router.refresh();
      waitingRequests.reload();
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
    if (result.error !== null) {
      setError(errorMessage(result.error, t('cancelFailed')));
      waitingRequests.reload();
      return;
    }
    setConfirmed(children);
    setAnswered(result.data);
  }

  async function send(act: () => Promise<void>) {
    if (sending) return;
    setSending(true);
    setError(null);
    await act();
    setSending(false);
  }

  const kind = ISSUED[operation];
  function secretText(issued: 'token' | 'webhook') {
    const result = current.result as { previousUntil?: string | null } | null;
    const previousUntil = result?.previousUntil;
    if (previousUntil === undefined) return t(`secret.${issued}`);
    return previousUntil === null
      ? t('secret.rotatedNow')
      : t('secret.rotated', { until: formatDateTime(previousUntil) });
  }

  /** 発行できたかもしれないのに、値を渡せなかった（応答が届かなかったか、読み直した） */
  const lost =
    kind !== undefined &&
    secret === null &&
    (current.state === 'succeeded' || current.state === 'unknown' || uncertain);
  /** 試した設定で、つながらなかったか、送れなかった */
  const checkFailed = Boolean((current.result as { failure?: unknown } | null)?.failure);
  /** 受け付けるだけで、できたかはあとで分かる操作の、確かめ方 */
  const accepted = `accepted.${operation}` as Parameters<typeof t.has>[0];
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
          {kind && secret !== null && (
            <>
              <p className="mt-3 mb-2">{secretText(kind)}</p>
              <CopyRow value={secret} />
            </>
          )}
          {checkFailed && <p className="mt-3 mb-0">{t('checkFailed')}</p>}
          {lost && (
            <p className="mt-3 mb-0">
              {t(`${current.state === 'succeeded' ? 'lost' : 'unsettled'}.${kind}`)}
            </p>
          )}
          {t.has(accepted) && current.state === 'succeeded' && (
            <p className="mt-3 mb-0">{t(accepted as 'accepted.admin.webhooks.retry')}</p>
          )}
        </div>
      </>
    );
  }
  return (
    <>
      {t.has(effect) && <p>{t(effect as 'effect.announcement')}</p>}
      {children}
      {secretInput && (
        <div className="mb-4">
          <SettingsField
            label={t(`secretInput.${secretInput.name}`)}
            guide={!secretInput.required && t('secretInput.saved')}
            name={secretInput.name}
            type="password"
            maxLength={SECRET_INPUT_MAX_LENGTH}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </div>
      )}
      {problem && <Failure className="mb-4">{reason(problem)}</Failure>}
      {error && <Failure className="mb-4">{error}</Failure>}
      <div className={actions}>
        {seen !== null && (
          <Button
            tone={dangerous ? 'danger' : 'primary'}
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
