import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import type { AuditLog, MailTemplate } from '../../../lib/api';
import { forAdminPage, serverApi } from '../../../lib/api-server';
import { getNoteWords } from '../../../lib/get-note-words';
import { userPath } from '../../../lib/note-display';
import { headingTitle } from '../../../lib/page-title';
import { EmptyState } from '../../empty-state';
import { ListStart } from '../../list-start';
import { Pager } from '../../paged-list';
import { ScrollArea } from '../../scroll-area';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { columnHeader, dataCell, rowHeader, table, textLink } from '../../styles';

type SearchParams = Promise<{ cursor?: string | string[] }>;

const logsPath = (cursor?: string) =>
  cursor === undefined
    ? '/admin/audit-logs'
    : `/admin/audit-logs?${new URLSearchParams({ cursor })}`;

export const generateMetadata = headingTitle('AuditLogs');

/** 監査ログ。管理者の操作と、アカウントの安全に関わる出来事（SSO との連携、ログインの一時停止、API トークンの発行など）を新しい順に出す。管理者だけが開ける */
export default async function AuditLogsPage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('AuditLogs');
  return (
    <main>
      <h1>{t('title')}</h1>
      <p>
        {t.rich('guide', {
          a: (label) => (
            <Link href="/admin" className={textLink}>
              {label}
            </Link>
          ),
        })}
      </p>
      <SkeletonWhenSlow kind="page" content={Logs({ searchParams })} />
    </main>
  );
}

async function Logs({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('AuditLogs');
  const { formatDateTime } = await getNoteWords();
  const { cursor: raw } = await searchParams;
  const cursor = typeof raw === 'string' ? raw : undefined;
  const api = await serverApi();
  const { logs, nextCursor } = await forAdminPage(
    logsPath(cursor),
    api.admin.auditLogs({ cursor, limit: 100 }),
  );
  if (logs.length === 0) return <EmptyState>{t('empty')}</EmptyState>;
  return (
    <ListStart at={logsPath(cursor)} label={t('title')}>
      <ScrollArea label={t('title')}>
        <table className={table}>
          <thead>
            <tr>
              <th scope="col" className={columnHeader}>
                {t('at')}
              </th>
              <th scope="col" className={columnHeader}>
                {t('actor')}
              </th>
              <th scope="col" className={columnHeader}>
                {t('detail')}
              </th>
            </tr>
          </thead>
          <tbody>
            {logs.map((log) => (
              <tr key={log.id}>
                <th scope="row" className={rowHeader}>
                  <time dateTime={log.at}>{formatDateTime(log.at)}</time>
                </th>
                <td className={dataCell}>
                  {log.actor === null ? (
                    t(BY_CONFIG.has(log.action) ? 'byConfig' : 'unknownActor')
                  ) : (
                    <Link href={userPath(log.actor.handle)}>{log.actor.displayName}</Link>
                  )}
                </td>
                <td className={dataCell}>
                  <Description log={log} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollArea>
      <Pager
        more={t('next')}
        next={nextCursor === null ? null : logsPath(nextCursor)}
        continued={false}
        firstPath={logsPath()}
      />
    </ListStart>
  );
}

/** 設定が人の代わりにすることのある操作。ほかで操作した人がいないのは、だれか分からないか、バックアップから戻していなくなった人 */
const BY_CONFIG: ReadonlySet<AuditLog['action']> = new Set(['user.approved', 'user.role_changed']);

/** 文面を変えたメールの種類。detail は種類と文面（JSON） */
const changedMailKind = (log: AuditLog): MailTemplate['kind'] =>
  JSON.parse(log.detail ?? '{}').kind;

/** URL や人の付けた名前の入る文。長くても、表を横に広げない */
function Wrapped({ children }: { children: ReactNode }) {
  return <div className="wrap-anywhere min-w-[12em] whitespace-normal">{children}</div>;
}

/** Webhook の操作の文言の名前。どれも送り先のオリジンだけを添える */
const WEBHOOK_ACTIONS = {
  'webhook.created': 'webhookCreated',
  'webhook.secret_rotated': 'webhookSecretRotated',
  'webhook.deleted': 'webhookDeleted',
} as const;

/** 操作の中身を 1 行の文にする */
function Description({ log }: { log: AuditLog }) {
  const t = useTranslations('AuditLogs');
  const tMail = useTranslations('MailTemplates');
  if (log.action === 'settings.changed') return t('action.settingsChanged');
  if (log.action === 'settings.login_changed') return t('action.loginSettingsChanged');
  if (log.action === 'settings.mail_changed') return t('action.mailSettingsChanged');
  if (log.action === 'settings.mail_template_changed') {
    return t('action.mailTemplateChanged', { kind: tMail(`kind.${changedMailKind(log)}.name`) });
  }
  if (log.action === 'settings.sso_changed') return t('action.ssoSettingsChanged');
  if (log.action === 'settings.semantic_search_changed') {
    return t('action.semanticSearchSettingsChanged');
  }
  if (log.action === 'settings.announcement_changed') return t('action.announcementChanged');
  if (log.action === 'settings.site_guide_changed') return t('action.siteGuideChanged');
  if (log.action === 'settings.usage_records_changed') {
    return t('action.usageRecordsChanged');
  }
  if (log.action === 'user.login_link_used') return t('action.loginLinkUsed');
  if (log.action === 'user.sso_linked') {
    return <Wrapped>{t('action.ssoLinked', { issuer: log.detail ?? '' })}</Wrapped>;
  }
  if (log.action === 'notes.exported')
    return t(log.detail === 'own' ? 'action.ownNotesExported' : 'action.notesExported');
  if (log.action === 'token.issued' || log.action === 'token.revoked') {
    const action = log.action === 'token.issued' ? 'tokenIssued' : 'tokenRevoked';
    return <Wrapped>{t(`action.${action}`, { name: log.detail ?? '' })}</Wrapped>;
  }
  if (log.action === 'note.read_by_admin') {
    return t.rich('action.noteRead', {
      targetId: log.targetId ?? '',
      a: (id) => (
        <Link href={`/admin/notes/${log.targetId}`} className={textLink}>
          {id}
        </Link>
      ),
    });
  }
  if (
    log.action === 'webhook.created' ||
    log.action === 'webhook.secret_rotated' ||
    log.action === 'webhook.deleted'
  ) {
    return (
      <Wrapped>{t(`action.${WEBHOOK_ACTIONS[log.action]}`, { url: log.detail ?? '' })}</Wrapped>
    );
  }
  const { targetUser } = log;
  const target = {
    name: targetUser?.displayName ?? t('deletedUser'),
    user: (name: ReactNode) =>
      targetUser === null ? (
        name
      ) : (
        <Link href={userPath(targetUser.handle)} className={textLink}>
          {name}
        </Link>
      ),
  };
  if (log.action === 'user.notes_transferred') {
    const { bookIds, to }: { bookIds?: string[]; to: string } = JSON.parse(log.detail ?? '{}');
    if (bookIds)
      return (
        <Wrapped>
          {t.rich('action.booksTransferred', { ...target, to, count: bookIds.length })}
          <ul className="pl-4">
            {bookIds.map((id) => (
              <li key={id}>
                <Link href={`/books/${id}`}>{id}</Link>
              </li>
            ))}
          </ul>
        </Wrapped>
      );
  }
  if (log.action === 'user.login_blocked') return t.rich('action.loginBlocked', target);
  if (log.action === 'user.approved') return t.rich('action.approved', target);
  if (log.action === 'user.disabled') return t.rich('action.disabled', target);
  if (log.action === 'user.enabled') return t.rich('action.enabled', target);
  if (log.action === 'user.access_revoked') return t.rich('action.accessRevoked', target);
  if (log.action === 'user.notes_transferred') {
    return t.rich('action.notesTransferred', { ...target, ...JSON.parse(log.detail ?? '{}') });
  }
  return t.rich(log.detail === 'admin' ? 'action.promoted' : 'action.demoted', target);
}
