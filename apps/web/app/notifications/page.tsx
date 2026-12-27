import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { CheckIcon, SettingsIcon } from '../../components/ui/icons';
import { forPage, serverApi } from '../../lib/api-server';
import { listPage } from '../../lib/list-page';
import { isUnread, notificationLines, shownThrough } from '../../lib/notification-display';
import { sectionData } from '../../lib/page-failure';
import { headingTitle } from '../../lib/page-title';
import { EmptyState } from '../empty-state';
import { NotificationsSeen } from '../notification-bell';
import { NotificationRow } from '../notification-row';
import { PagedList } from '../paged-list';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import { actionLink, card, linkButton } from '../styles';
import { ReadAllButton } from './read-all-button';
import { RefreshNotifications } from './refresh-notifications';

type SearchParams = Promise<Partial<Record<'cursor' | 'unread' | 'comments', string | string[]>>>;

export const generateMetadata = headingTitle('NotificationsPage');

/** 自分への通知の一覧。ヘッダーのベルの「すべての通知を見る」から開く。ログインが要る */
export default function NotificationsPage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('NotificationsPage');
  return (
    <main data-layout="list">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h1 id="notifications-title" tabIndex={-1} className="wrap-anywhere">
          {t('title')}
        </h1>
        <Link href="/settings#notification-mails" className={actionLink}>
          <SettingsIcon />
          {t('mailSettings')}
        </Link>
      </div>
      <SkeletonWhenSlow kind="list" content={Notifications({ searchParams })} />
    </main>
  );
}

function notificationsPath(unread: boolean, comments: boolean, cursor?: string) {
  const params = new URLSearchParams();
  if (unread) params.set('unread', 'true');
  if (comments) params.set('comments', 'true');
  if (cursor !== undefined) params.set('cursor', cursor);
  return params.size === 0 ? '/notifications' : `/notifications?${params}`;
}

async function Notifications({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('NotificationsPage');
  const query = await searchParams;
  const cursor = typeof query.cursor === 'string' ? query.cursor : undefined;
  const unread = query.unread === 'true';
  const comments = query.comments === 'true';
  const filtered = unread || comments;
  const pathOf = (after?: string) => notificationsPath(unread, comments, after);
  const api = await serverApi();
  const data = await forPage(
    pathOf(cursor),
    sectionData(
      api.notifications.list({
        cursor,
        unread: unread ? 'true' : undefined,
        comments: comments ? 'true' : undefined,
      }),
    ),
  );
  // 絞り込んだ一覧から、条件の外まで一括で既読・確認済みにはしない
  const newest =
    cursor === undefined || filtered
      ? data
      : await forPage(pathOf(cursor), sectionData(api.notifications.list({ limit: 1 })));
  const shown = filtered || newest === null ? undefined : shownThrough(newest);
  const lines = data && notificationLines(data);
  return (
    <>
      <RefreshNotifications key={pathOf(cursor)} />
      {shown && cursor === undefined && <NotificationsSeen shown={shown} />}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Link
          href={notificationsPath(!unread, comments)}
          scroll={false}
          aria-current={unread || undefined}
          className={linkButton(unread ? 'primary' : 'default', 'small')}
        >
          {unread && <CheckIcon />}
          {t('unread')}
        </Link>
        <Link
          href={notificationsPath(unread, !comments)}
          scroll={false}
          aria-current={comments || undefined}
          className={linkButton(comments ? 'primary' : 'default', 'small')}
        >
          {comments && <CheckIcon />}
          {t('comments')}
        </Link>
        {shown && lines && (
          <div className="ml-auto">
            <ReadAllButton
              unreadOnPage={lines.some(isUnread)}
              shown={shown}
              headingId="notifications-title"
            />
          </div>
        )}
      </div>
      <PagedList
        page={listPage(cursor, data && lines && { items: lines, nextCursor: data.nextCursor })}
        words={{ label: t('title'), more: t('more'), end: t('end') }}
        firstPath={pathOf()}
        nextPath={pathOf}
        none={<EmptyState>{t(filtered ? 'noMatches' : 'none')}</EmptyState>}
      >
        {(items) =>
          items.map((item) => (
            <NotificationRow
              key={item.id}
              item={item}
              className={`transition-colors hover:border-accent/50 ${card}`}
            />
          ))
        }
      </PagedList>
    </>
  );
}
