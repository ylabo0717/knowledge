import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../i18n/client-messages';
import type { Webhook } from '../../../lib/api';
import { forAdminPage, serverApi } from '../../../lib/api-server';
import { headingTitle } from '../../../lib/page-title';
import { useNoteWords } from '../../../lib/use-note-words';
import { webhookFailureText, webhookState } from '../../../lib/webhook-display';
import { EmptyState } from '../../empty-state';
import { ScrollArea } from '../../scroll-area';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { actions, columnHeader, dataCell, rowHeader, table } from '../../styles';
import { AddWebhook } from './add-webhook';
import { DeleteWebhookButton } from './delete-webhook-button';
import { ResendButton } from './resend-button';
import { RotateSecretButton } from './rotate-secret-button';
import { RotatedSecrets } from './rotated-secrets';

export const generateMetadata = headingTitle('Webhooks');

/** ノートに変更があったことを知らせる送り先（Webhook）を足し、届いているかを見て、署名の値を交換し、消す。管理者だけが開ける */
export default async function WebhooksPage() {
  const t = await getTranslations('Webhooks');
  return (
    <main>
      <h1>{t('title')}</h1>
      <p>{t('guide')}</p>
      <SkeletonWhenSlow kind="page" content={Webhooks()} />
    </main>
  );
}

async function Webhooks() {
  const t = await getTranslations('Webhooks');
  const api = await serverApi();
  const { webhooks } = await forAdminPage('/admin/webhooks', api.admin.webhooks.list());
  return (
    <>
      <ClientMessages names={['AddWebhook', 'CopyButton']}>
        <AddWebhook />
      </ClientMessages>
      <section aria-labelledby="webhook-list">
        <h2 id="webhook-list" tabIndex={-1}>
          {t('list')}
        </h2>
        {webhooks.length === 0 ? (
          <EmptyState>{t('none')}</EmptyState>
        ) : (
          <ClientMessages
            names={['ResendWebhook', 'RotateWebhookSecret', 'DeleteWebhook', 'CopyButton']}
          >
            <RotatedSecrets>
              <WebhookTable webhooks={webhooks} />
            </RotatedSecrets>
          </ClientMessages>
        )}
      </section>
    </>
  );
}

function WebhookTable({ webhooks }: { webhooks: Webhook[] }) {
  const t = useTranslations('Webhooks');
  const { formatDateTime } = useNoteWords();
  return (
    <ScrollArea label={t('list')}>
      <table className={table}>
        <thead>
          <tr>
            <th scope="col" className={columnHeader}>
              {t('url')}
            </th>
            <th scope="col" className={columnHeader}>
              {t('state')}
            </th>
            <th scope="col" className={columnHeader}>
              {t('lastDelivered')}
            </th>
            <th scope="col" className={columnHeader}>
              {t('actions')}
            </th>
          </tr>
        </thead>
        <tbody>
          {webhooks.map((webhook) => (
            <tr key={webhook.id}>
              <th scope="row" className={rowHeader}>
                {webhook.url}
              </th>
              <td className={dataCell}>
                <State webhook={webhook} />
              </td>
              <td className={dataCell}>
                {webhook.lastDeliveredAt === null ? (
                  t('never')
                ) : (
                  <time dateTime={webhook.lastDeliveredAt}>
                    {formatDateTime(webhook.lastDeliveredAt)}
                  </time>
                )}
              </td>
              <td className={dataCell}>
                <div className={actions}>
                  {webhookState(webhook) === 'failing' && (
                    <ResendButton webhook={webhook} headingId="webhook-list" />
                  )}
                  <RotateSecretButton webhook={webhook} />
                  <DeleteWebhookButton webhook={webhook} headingId="webhook-list" />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollArea>
  );
}

/** 届いているか。失敗していれば、わけと次に送る時刻を添える */
function State({ webhook }: { webhook: Webhook }) {
  const t = useTranslations('Webhooks');
  const { formatDateTime } = useNoteWords();
  const { lastError, nextAttemptAt } = webhook;
  const state = webhookState(webhook);
  if (state !== 'failing') return t(`stateOf.${state}`);
  return (
    <>
      {/* 長いわけが、操作のボタンを表の外へ押し出さないよう折り返す */}
      <div className="min-w-[10em] whitespace-normal text-danger">
        {t('stateOf.failing', {
          reason: lastError === null ? '' : webhookFailureText(lastError, t),
        })}
      </div>
      {nextAttemptAt !== null && (
        <div>
          {t.rich('nextAttempt', {
            at: formatDateTime(nextAttemptAt),
            time: (at) => <time dateTime={nextAttemptAt}>{at}</time>,
          })}
        </div>
      )}
    </>
  );
}
