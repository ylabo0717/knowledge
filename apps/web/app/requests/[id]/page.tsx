import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Fragment } from 'react';
import { ClientMessages } from '../../../i18n/client-messages';
import { forPage, serverApi } from '../../../lib/api-server';
import { hasSecretWarning } from '../../../lib/autosave';
import { getNoteWords } from '../../../lib/get-note-words';
import {
  isDangerous,
  type RequestRow,
  type RequestWords,
  requestRows,
} from '../../../lib/operation-request';
import { headingTitle } from '../../../lib/page-title';
import { LineDiff } from '../../notes/[id]/revisions/[number]/line-diff';
import { SecretWarning } from '../../notes/secret-warning';
import { PageHeader } from '../../page-header';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { alert, hint, textLink } from '../../styles';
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
      : {
          target: [],
          current: null,
          next: null,
          diffs: null,
          secrets: null,
          secretInput: null,
          seen: null,
          error: null,
        };
  const words = await getRequestWords();
  const { t } = words;
  const tOperation = await getTranslations('OperationNames');
  const rows = requestRows(request.operation, review, review.next ?? request.input, words);
  return (
    <>
      <p className="mt-0 wrap-anywhere">{t('from', { name: request.tokenName })}</p>
      <section aria-labelledby="request-operation">
        <h2 id="request-operation">{tOperation(request.operation)}</h2>
        <ClientMessages names={['OperationRequest', 'CopyButton']}>
          <RequestActions
            key={id}
            request={request}
            seen={review.seen}
            problem={review.error}
            dangerous={isDangerous(request.operation)}
            secretInput={review.secretInput}
          >
            {rows.length > 0 && <Rows rows={rows} />}
            {review.secrets && hasSecretWarning(review.secrets) && (
              <div className={`mb-4 ${alert}`}>
                <SecretWarning secrets={review.secrets} past={review.secrets.past} />
              </div>
            )}
          </RequestActions>
        </ClientMessages>
      </section>
    </>
  );
}

async function getRequestWords(): Promise<RequestWords> {
  const [t, permission, editorMode, mails, visibility, role, users, audit, deliveries, noteWords] =
    await Promise.all([
      getTranslations('OperationRequest'),
      getTranslations('TokenPermission'),
      getTranslations('EditorMode'),
      getTranslations('MailSettings'),
      getTranslations('Visibility'),
      getTranslations('UserRole'),
      getTranslations('Admin'),
      getTranslations('AuditLogs'),
      getTranslations('Deliveries'),
      getNoteWords(),
    ]);
  const [general, guide, announcement, login, sso, mail, templates, semantic, records] =
    await Promise.all([
      getTranslations('GlobalSettingsForm'),
      getTranslations('SiteGuideForm'),
      getTranslations('AnnouncementForm'),
      getTranslations('LoginSettingsForm'),
      getTranslations('SsoSettingsForm'),
      getTranslations('MailSettingsForm'),
      getTranslations('MailTemplates'),
      getTranslations('SemanticSearchSettingsForm'),
      getTranslations('UsageRecordsForm'),
    ]);
  return {
    t,
    permission,
    editorMode,
    mails,
    visibility,
    role,
    users,
    audit,
    deliveries,
    settings: { general, guide, announcement, login, sso, mail, templates, semantic, records },
    formatDateTime: noteWords.formatDateTime,
    displayTitle: noteWords.displayTitle,
    zone: noteWords.zone,
  };
}

/** 依頼の対象と内容。同じ名前の項目が続くとき（いくつものノート）は、名前を 1 回だけ出して下に並べる */
function Rows({ rows }: { rows: RequestRow[] }) {
  return (
    <dl className="my-4 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[13rem_minmax(0,1fr)]">
      {rows.map(({ label, value, detail, image, href, lines }, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 並べ替えも入力もしない。題の同じノートが並んでも区別する
        <Fragment key={i}>
          {label !== rows[i - 1]?.label && <dt className="mt-2 font-bold sm:mt-0">{label}</dt>}
          <dd className="m-0 min-w-0 wrap-anywhere whitespace-pre-wrap sm:col-start-2">
            {image && (
              // biome-ignore lint/performance/noImgElement: 添付ファイルは読む人の権限で配るので、最適化の経路に載せない
              <img src={image} alt="" className="mb-1 block size-12 rounded-full object-cover" />
            )}
            {lines ? (
              <LineDiff lines={lines} />
            ) : href ? (
              <a href={href} target="_blank" rel="noopener" className={textLink}>
                {value}
              </a>
            ) : (
              value
            )}
            {detail && <span className={`block ${hint}`}>{detail}</span>}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}
