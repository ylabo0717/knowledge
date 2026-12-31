import { adminUserFilter } from '@knowledge/contract';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import {
  EyeIcon,
  HistoryIcon,
  ImageIcon,
  SendIcon,
  SettingsIcon,
  SyncIcon,
} from '../../components/ui/icons';
import { ClientMessages } from '../../i18n/client-messages';
import { type AdminUsersQuery, adminUsersPath, adminUsersQuery } from '../../lib/admin-users';
import { type AdminUser, API_PREFIX } from '../../lib/api';
import { forAdminPage, serverApi } from '../../lib/api-server';
import { HELP_PATH, helpSectionId } from '../../lib/help';
import { refusedText, userPath } from '../../lib/note-display';
import { headingTitle } from '../../lib/page-title';
import { useNoteWords } from '../../lib/use-note-words';
import { EmptyState } from '../empty-state';
import { ListForm, ListLink, ListStart } from '../list-start';
import { PageHeader } from '../page-header';
import { Pager } from '../paged-list';
import { QueryTooLong } from '../refused-query';
import { ScrollArea } from '../scroll-area';
import { SearchField } from '../search-form';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import {
  actionLink,
  badge,
  card,
  columnHeader,
  currentTab,
  dataCell,
  otherTab,
  rowHeader,
  table,
  textLink,
} from '../styles';
import { ApproveButton } from './approve-button';
import { DisableButton } from './disable-button';
import { OpenNoteForm } from './open-note-form';
import { RefusalNotice } from './refusal-notice';
import { RevokeAccessButton } from './revoke-access-button';
import { RoleButton } from './role-button';
import { TransferNotesButton } from './transfer-notes-button';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export const generateMetadata = headingTitle('Admin');

/**
 * 管理画面のユーザーの一覧。名前やメールアドレスで探し、承認待ちなどで絞り、役割（一般 / 管理者）を変え、無効にするか有効に戻す。変えた記録は監査ログに残る。
 * 管理者だけが開ける（ほかの人には 404 の画面を出す）
 */
export default async function AdminPage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Admin');
  return (
    <main>
      <PageHeader title={t('title')} />
      <AdminLinks />
      <p>
        {t.rich('help', {
          a: (text) => (
            <Link href={`${HELP_PATH}#${helpSectionId('admin')}`} className={textLink}>
              {text}
            </Link>
          ),
        })}
      </p>
      <section aria-labelledby="read-note">
        <h2 id="read-note">{t('readNote')}</h2>
        <p>{t('readNoteGuide')}</p>
        <ClientMessages names={['OpenNote']}>
          <OpenNoteForm />
        </ClientMessages>
      </section>
      <SkeletonWhenSlow kind="page" content={Users({ searchParams })} />
    </main>
  );
}

/** 管理画面のほかの画面と、名前と説明（Admin の links）のキー */
const links = [
  { key: 'usage', href: '/admin/usage', Icon: EyeIcon },
  { key: 'settings', href: '/admin/settings', Icon: SettingsIcon },
  { key: 'audit', href: '/admin/audit-logs', Icon: HistoryIcon },
  { key: 'deliveries', href: '/admin/deliveries', Icon: SyncIcon },
  { key: 'attachments', href: '/admin/attachments', Icon: ImageIcon },
  { key: 'webhooks', href: '/admin/webhooks', Icon: SendIcon },
] as const;

function AdminLinks() {
  const t = useTranslations('Admin');
  return (
    <nav aria-label={t('screens')}>
      <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2">
        {links.map(({ key, href, Icon }) => (
          <li key={key} className={`relative transition-colors hover:border-accent/50 ${card}`}>
            {/* リンクを ::after でカード全体に広げる。フォーカスの枠もカード全体に出す */}
            <Link
              href={href}
              className="inline-flex items-center gap-2 font-semibold no-underline outline-none after:absolute after:inset-0 after:rounded-card hover:no-underline focus-visible:after:outline-2 focus-visible:after:outline-accent"
            >
              <Icon />
              {t(`links.${key}.name`)}
            </Link>
            <p className="mt-1 mb-0 text-meta text-muted">{t(`links.${key}.guide`)}</p>
          </li>
        ))}
      </ul>
    </nav>
  );
}

async function Users({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Admin');
  const query = adminUsersQuery(await searchParams);
  const { cursor: _, ...first } = query;
  const here = adminUsersPath(query);
  const tooLong = query.q !== undefined && refusedText(query.q, 'literal') === 'tooLong';
  const api = await serverApi();
  const [me, { version }, { users, nextCursor }] = await Promise.all([
    forAdminPage(here, api.me.get()),
    forAdminPage(here, api.admin.version()),
    // 長すぎる言葉は API が断るので、言葉を除いて管理者かだけを確かめる
    forAdminPage(here, api.admin.users.list(tooLong ? { limit: 1 } : { ...query, limit: 100 })),
  ]);
  return (
    <>
      <section aria-labelledby="export-public-notes">
        <h2 id="export-public-notes">{t('export')}</h2>
        <p>{t('exportGuide')}</p>
        <a href={`${API_PREFIX}/notes.zip`} download className={actionLink}>
          {t('downloadNotes')}
        </a>
      </section>
      <section aria-labelledby="users">
        <h2 id="users" tabIndex={-1}>
          {t('users')}
        </h2>
        <p>{t('usersGuide')}</p>
        <UserSearch query={first} />
        <UserFilters query={first} />
        <ListStart at={here} label={t('users')}>
          {tooLong ? (
            <QueryTooLong />
          ) : (
            <>
              {query.q !== undefined && (
                <p className="wrap-anywhere mt-0">
                  {t.rich('containing', {
                    q: query.q,
                    a: (text) => (
                      <ListLink
                        href={adminUsersPath({ ...first, q: undefined })}
                        className={textLink}
                      >
                        {text}
                      </ListLink>
                    ),
                  })}
                </p>
              )}
              <ClientMessages
                names={[
                  'ApproveUser',
                  'ChangeRole',
                  'DisableUser',
                  'RevokeAccess',
                  'PeoplePicker',
                  'RefusalNotice',
                  'TransferNotes',
                ]}
              >
                <RefusalNotice key={here}>
                  {users.length === 0 ? (
                    <EmptyState>{t(query.cursor === undefined ? 'noMatch' : 'end')}</EmptyState>
                  ) : (
                    <UserTable users={users} me={me} />
                  )}
                </RefusalNotice>
              </ClientMessages>
              <Pager
                more={t('next')}
                next={nextCursor && adminUsersPath({ ...first, cursor: nextCursor })}
                continued={query.cursor !== undefined}
                firstPath={adminUsersPath(first)}
              />
            </>
          )}
        </ListStart>
      </section>
      {/* 「使い方」はユーザーの欄をまるごと撮るので、版が写らないよう欄の外に置く */}
      <p className="mt-8 mb-0 text-meta text-muted">
        {t.rich('version', {
          version,
          a: (text) => (
            <a
              href="https://github.com/ylabo0717/knowledge/releases"
              target="_blank"
              className={textLink}
              rel="noopener"
            >
              {text}
            </a>
          ),
        })}
      </p>
    </>
  );
}

/** 名前・ユーザー名・メールアドレスでの検索欄。選んでいる絞り込みは保ち、先頭から探す */
function UserSearch({ query: { q, filter } }: { query: AdminUsersQuery }) {
  const t = useTranslations('Admin');
  return (
    // 言葉が替わったら欄を作り直す（言葉を外したのに欄に残らないように）
    <ListForm key={q} action="/admin" role="search" className="mb-3 max-w-120">
      <SearchField q={q ?? ''} label={t('search')} />
      {filter !== undefined && <input type="hidden" name="filter" value={filter} />}
    </ListForm>
  );
}

/** すべて・承認待ち・無効・管理者の切り替え。検索の言葉は保つ */
function UserFilters({ query }: { query: AdminUsersQuery }) {
  const t = useTranslations('Admin');
  return (
    <nav aria-label={t('filters')} className="mb-4">
      <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
        {([undefined, ...adminUserFilter.options] as const).map((filter) => (
          <li key={filter ?? 'all'}>
            <Link
              href={adminUsersPath({ ...query, filter })}
              scroll={false}
              aria-current={query.filter === filter ? 'true' : undefined}
              className={query.filter === filter ? currentTab : otherTab}
            >
              {t(`filter.${filter ?? 'all'}`)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function UserTable({
  users,
  me,
}: {
  users: AdminUser[];
  me: Pick<AdminUser, 'id' | 'handle' | 'displayName'>;
}) {
  const { formatDateTime } = useNoteWords();
  const t = useTranslations('Admin');
  const tRole = useTranslations('UserRole');
  return (
    <ScrollArea label={t('userTable')}>
      <table className={table}>
        <thead>
          <tr>
            <th scope="col" className={columnHeader}>
              {t('name')}
            </th>
            <th scope="col" className={columnHeader}>
              {t('handle')}
            </th>
            <th scope="col" className={columnHeader}>
              {t('role')}
            </th>
            <th scope="col" className={columnHeader}>
              {t('lastLogin')}
            </th>
            <th scope="col" className={columnHeader}>
              {t('actions')}
            </th>
          </tr>
        </thead>
        <tbody>
          {users.map((user) => (
            <tr key={user.id}>
              <th scope="row" className={rowHeader}>
                {user.displayName}
                {user.disabled && <span className={`${badge} ml-2`}>{t('disabled')}</span>}
                {user.pending && (
                  <span className={`${badge} ml-2 whitespace-nowrap`}>{t('pending')}</span>
                )}
                <span className="block font-normal text-muted">{user.email}</span>
              </th>
              <td className={dataCell}>
                <Link href={userPath(user.handle)}>@{user.handle}</Link>
              </td>
              <td className={dataCell}>{tRole(user.role)}</td>
              <td className={dataCell}>
                {user.lastLoginAt === null ? (
                  t('never')
                ) : (
                  <time dateTime={user.lastLoginAt}>{formatDateTime(user.lastLoginAt)}</time>
                )}
              </td>
              <td className={dataCell}>
                <span className="mb-1 block font-semibold md:hidden">@{user.handle}</span>
                <div className="flex flex-wrap items-center gap-2">
                  {user.id === me.id ? (
                    <span className="text-muted">{t('you')}</span>
                  ) : (
                    <>
                      {user.pending && <ApproveButton user={user} headingId="users" />}
                      <RoleButton user={user} headingId="users" />
                      <DisableButton user={user} headingId="users" />
                    </>
                  )}
                  {!user.pending && <RevokeAccessButton user={user} headingId="users" />}
                  {user.disabled && <TransferNotesButton user={user} me={me} />}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollArea>
  );
}
