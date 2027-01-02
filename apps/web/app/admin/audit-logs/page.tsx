import { auditLog, type Contract, contract } from '@knowledge/contract';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import type { z } from 'zod';
import { Button } from '../../../components/ui/button';
import { Field, FieldLabel } from '../../../components/ui/field';
import { SearchIcon } from '../../../components/ui/icons';
import { Input } from '../../../components/ui/input';
import { Select } from '../../../components/ui/select';
import type { AuditLog, MailTemplate } from '../../../lib/api';
import { forAdminPage, serverApi } from '../../../lib/api-server';
import { getNoteWords } from '../../../lib/get-note-words';
import { userPath } from '../../../lib/note-display';
import { headingTitle } from '../../../lib/page-title';
import { markedTime } from '../../../lib/site-time';
import { EmptyState } from '../../empty-state';
import { ListForm, ListStart } from '../../list-start';
import { Pager } from '../../paged-list';
import { ScrollArea } from '../../scroll-area';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { columnHeader, dataCell, rowHeader, table, textLink } from '../../styles';
import { AdminHeader } from '../admin-header';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const auditInput = contract.admin.auditLogs['~orpc'].inputSchema as NonNullable<
  Contract['admin']['auditLogs']['~orpc']['inputSchema']
>;
const filters = auditInput.omit({ cursor: true, limit: true });
type Filters = z.output<typeof filters>;

function logsPath(filter: Filters, cursor?: string) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...filter, cursor }))
    if (value) params.set(key, value);
  return params.size ? `/admin/audit-logs?${params}` : '/admin/audit-logs';
}

export const generateMetadata = headingTitle('AuditLogs');

/** 監査ログ。管理者の操作と、アカウントの安全に関わる出来事（SSO との連携、ログインの一時停止、API トークンの発行など）を新しい順に出す。管理者だけが開ける */
export default async function AuditLogsPage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('AuditLogs');
  return (
    <main>
      <AdminHeader
        title={t('title')}
        guide={t.rich('guide', {
          a: (label) => (
            <Link href="/admin" className={textLink}>
              {label}
            </Link>
          ),
        })}
      />
      <SkeletonWhenSlow kind="page" content={Logs({ searchParams })} />
    </main>
  );
}

async function Logs({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('AuditLogs');
  const { locale, timeZone, zone } = await getNoteWords();
  const time = (iso: string) =>
    markedTime(new Date(iso), locale, timeZone, { dateStyle: 'medium', timeStyle: 'medium' });
  const params = await searchParams;
  const cursor = typeof params.cursor === 'string' ? params.cursor : undefined;
  const handle = typeof params.handle === 'string' ? params.handle.trim() : '';
  const fields = {
    action: params.action || undefined,
    handle: Array.isArray(params.handle) ? params.handle : handle || undefined,
    from: params.from || undefined,
    to: params.to || undefined,
  };
  const parsed = filters.safeParse(fields);
  // 直す必要のない欄は、ほかの条件を直す間も残す
  const filter: Filters = parsed.data ?? {
    action: filters.shape.action.safeParse(fields.action).data,
    handle: filters.shape.handle.safeParse(fields.handle).data,
    from: filters.shape.from.safeParse(fields.from).data,
    to: filters.shape.to.safeParse(fields.to).data,
  };
  const api = await serverApi();
  const invalid = !parsed.success || (filter.from && filter.to && filter.from > filter.to);
  const { logs, nextCursor } = await forAdminPage(
    logsPath(filter, cursor),
    api.admin.auditLogs(invalid ? { limit: 1 } : { ...filter, cursor, limit: 100 }),
  );
  return (
    <>
      <ListForm
        action="/admin/audit-logs"
        key={JSON.stringify([fields, cursor])}
        className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2"
      >
        <Field>
          <FieldLabel>{t('person')}</FieldLabel>
          <Input
            className="min-w-0"
            name="handle"
            maxLength={filters.shape.handle.unwrap().maxLength ?? undefined}
            defaultValue={handle}
          />
        </Field>
        <Field>
          <FieldLabel>{t('kind')}</FieldLabel>
          <Select
            name="action"
            defaultValue={filter.action ?? ''}
            items={[
              { value: '', label: t('all') },
              ...auditLog.shape.action.options.map((value) => ({
                value,
                label: t(`kinds.${value}`),
              })),
            ]}
          />
        </Field>
        {(['from', 'to'] as const).map((key) => (
          <Field key={key}>
            <FieldLabel>{t(key, { zone })}</FieldLabel>
            <Input
              name={key}
              className="min-w-0"
              type="date"
              min="1970-01-01"
              max="9999-12-31"
              defaultValue={filter[key] ?? ''}
            />
          </Field>
        ))}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit">
            <SearchIcon />
            {t('filter')}
          </Button>
          <Link href="/admin/audit-logs" className={textLink}>
            {t('clear')}
          </Link>
        </div>
      </ListForm>
      <ListStart at={logsPath(filter, cursor)} label={t('title')}>
        {invalid ? (
          <p role="alert">{t('invalid')}</p>
        ) : logs.length === 0 ? (
          <EmptyState>{t('empty')}</EmptyState>
        ) : (
          <>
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
                        <time dateTime={log.at}>{time(log.at)}</time>
                      </th>
                      <td className={dataCell}>
                        {log.actor === null ? (
                          t(BY_CONFIG.has(log.action) ? 'byConfig' : 'unknownActor')
                        ) : (
                          <Link href={userPath(log.actor.handle)}>{log.actor.displayName}</Link>
                        )}
                      </td>
                      <td className={dataCell}>
                        <Description log={log} time={time} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollArea>
            <Pager
              more={t('next')}
              next={nextCursor === null ? null : logsPath(filter, nextCursor)}
              continued={false}
              firstPath={logsPath(filter)}
            />
          </>
        )}
      </ListStart>
    </>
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
function Description({ log, time }: { log: AuditLog; time: (iso: string) => string }) {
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
  if (log.action === 'settings.announcement_changed') {
    const {
      previous,
      message,
      previousExpiresAt,
      expiresAt,
    }: { previous?: string; message?: string; previousExpiresAt?: string; expiresAt?: string } =
      JSON.parse(log.detail ?? '{}');
    if (message === undefined) return t('action.announcementChanged');
    const ended = previousExpiresAt && Date.parse(previousExpiresAt) <= Date.parse(log.at);
    const label =
      message === ''
        ? 'withdrawn'
        : previous === undefined
          ? 'announcementChanged'
          : previous === '' || ended
            ? 'posted'
            : previous === message
              ? 'endChanged'
              : 'replaced';
    return (
      <Wrapped>
        <details>
          <summary>{t(`action.${label}`)}</summary>
          <dl className="m-0 whitespace-pre-wrap">
            {previous && (
              <>
                <dt>{t('before')}</dt>
                <dd className="m-0">{previous}</dd>
                {previousExpiresAt && (
                  <>
                    <dt>{t('beforeEnd')}</dt>
                    <dd className="m-0">{time(previousExpiresAt)}</dd>
                  </>
                )}
              </>
            )}
            {message && (
              <>
                <dt>{t('after')}</dt>
                <dd className="m-0">{message}</dd>
                {expiresAt && (
                  <>
                    <dt>{t('afterEnd')}</dt>
                    <dd className="m-0">{time(expiresAt)}</dd>
                  </>
                )}
              </>
            )}
            <dt>{t('event')}</dt>
            <dd className="m-0">{log.id}</dd>
          </dl>
        </details>
      </Wrapped>
    );
  }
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
    const { to, count, noteIds }: { to: string; count: number; noteIds?: string[] } = JSON.parse(
      log.detail ?? '{}',
    );
    const summary = t.rich('action.notesTransferred', { ...target, to, count });
    return (
      <Wrapped>
        {summary}
        {noteIds && (
          <details>
            <summary>{t('notes')}</summary>
            <ul className="m-0 pl-4">
              {noteIds.map((id) => (
                <li key={id}>
                  <Link className={textLink} href={`/admin/notes/${id}`}>
                    {id}
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        )}
      </Wrapped>
    );
  }
  return t.rich(log.detail === 'admin' ? 'action.promoted' : 'action.demoted', target);
}
