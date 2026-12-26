import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { SettingsIcon } from '../../components/ui/icons';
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
import { actionLink, card } from '../styles';
import { ReadAllButton } from './read-all-button';

type SearchParams = Promise<{ cursor?: string | string[] }>;

export const generateMetadata = headingTitle('NotificationsPage');

/** 自分への通知の一覧。ヘッダーのベルの「すべての通知を見る」から開く。開くと見たことになり、ベルの数が消える。ログインが要る */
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

const pathOf = (cursor?: string) =>
  cursor === undefined ? '/notifications' : `/notifications?cursor=${encodeURIComponent(cursor)}`;

async function Notifications({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('NotificationsPage');
  const { cursor: raw } = await searchParams;
  const cursor = typeof raw === 'string' ? raw : undefined;
  const api = await serverApi();
  const data = await forPage(pathOf(cursor), sectionData(api.notifications.list({ cursor })));
  // 続きのページでは、いちばん新しい通知を取り直し、そこまでを既読にする。続きのページの先頭までにすると、それより新しい通知が残る
  const newest =
    cursor === undefined
      ? data
      : await forPage(pathOf(cursor), sectionData(api.notifications.list({ limit: 1 })));
  const shown = newest === null ? undefined : shownThrough(newest);
  const lines = data && notificationLines(data);
  return (
    <>
      {/* 続きのページを開いても、先頭のページの通知は見ていない */}
      {shown && cursor === undefined && <NotificationsSeen shown={shown} />}
      {shown && lines?.some(isUnread) && (
        <div className="mb-3 flex justify-end">
          <ReadAllButton shown={shown} headingId="notifications-title" />
        </div>
      )}
      <PagedList
        page={listPage(cursor, data && lines && { items: lines, nextCursor: data.nextCursor })}
        words={{ label: t('title'), more: t('more'), end: t('end') }}
        firstPath={pathOf()}
        nextPath={pathOf}
        none={<EmptyState>{t('none')}</EmptyState>}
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
