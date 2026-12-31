import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Fragment } from 'react';
import { ClientMessages } from '../../../i18n/client-messages';
import { forPage, serverApi } from '../../../lib/api-server';
import { getNoteWords } from '../../../lib/get-note-words';
import { inputRows, type RequestRow, targetRows } from '../../../lib/operation-request';
import { headingTitle } from '../../../lib/page-title';
import { PageHeader } from '../../page-header';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { hint } from '../../styles';
import { RequestActions } from './request-actions';

type Props = { params: Promise<{ id: string }> };

export const generateMetadata = headingTitle('OperationRequest');

/**
 * AI エージェントなど（API トークン）からの依頼を、本人が確かめて実行する。
 * 何を、どの対象に行うかを見せてから、本人のログインで 1 回だけ実行する。ログインが要る
 */
export default function OperationRequestPage(props: Props) {
  const t = useTranslations('OperationRequest');
  return (
    // 登録を解く前に始まっていたエージェントの操作の結果にも、この画面の部品を出さない
    <main data-agent-hidden="">
      <PageHeader title={t('title')} />
      <SkeletonWhenSlow kind="page" content={Request(props)} />
    </main>
  );
}

async function Request({ params }: Props) {
  const { id } = await params;
  const path = `/requests/${encodeURIComponent(id)}`;
  const api = await serverApi();
  const request = await forPage(path, api.operationRequests.get({ id }));
  const review =
    request.state === 'pending'
      ? await forPage(path, api.operationRequests.review({ id }))
      : { target: [], seen: null, error: null };
  const [t, permission, editorMode, mails, noteWords] = await Promise.all([
    getTranslations('OperationRequest'),
    getTranslations('TokenPermission'),
    getTranslations('EditorMode'),
    getTranslations('MailSettings'),
    getNoteWords(),
  ]);
  const words = {
    t,
    permission,
    editorMode,
    mails,
    formatDateTime: noteWords.formatDateTime,
    untitled: noteWords.displayTitle(''),
  };
  const rows = [...targetRows(review.target, words), ...inputRows(request.input, words)];
  const effect = `effect.${request.operation}` as Parameters<typeof t.has>[0];
  return (
    <>
      <p className="mt-0 wrap-anywhere">{t('from', { name: request.tokenName })}</p>
      <section aria-labelledby="request-operation">
        <h2 id="request-operation">{t(`name.${request.operation}`)}</h2>
        {t.has(effect) && <p>{t(effect as 'effect.announcement')}</p>}
        {rows.length > 0 && <Rows rows={rows} />}
        <ClientMessages names={['OperationRequest', 'CopyButton']}>
          <RequestActions key={id} request={request} seen={review.seen} problem={review.error} />
        </ClientMessages>
      </section>
    </>
  );
}

/** 依頼の対象と内容。同じ名前の項目が続くとき（いくつものノート）は、名前を 1 回だけ出して下に並べる */
function Rows({ rows }: { rows: RequestRow[] }) {
  return (
    <dl className="my-4 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[13rem_minmax(0,1fr)]">
      {rows.map(({ label, value, detail }, i) => (
        <Fragment key={`${label} ${value} ${detail}`}>
          {label !== rows[i - 1]?.label && <dt className="mt-2 font-bold sm:mt-0">{label}</dt>}
          <dd className="m-0 min-w-0 wrap-anywhere whitespace-pre-wrap sm:col-start-2">
            {value}
            {detail && <span className={`block ${hint}`}>{detail}</span>}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}
