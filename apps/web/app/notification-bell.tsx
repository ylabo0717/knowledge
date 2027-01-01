'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '../components/ui/button';
import { ArrowRightIcon, BellIcon } from '../components/ui/icons';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '../components/ui/popover';
import { browserApi, type ShownNotifications, type WaitingRequest } from '../lib/api';
import { newestRead } from '../lib/newest-read';
import {
  isUnread,
  type NotificationLine,
  notificationLines,
  shownThrough,
  unseenBadge,
} from '../lib/notification-display';
import { onNotificationsRead, readNotifications } from '../lib/notification-reads';
import { unseenNotifications } from '../lib/unseen-notifications';
import { usageFrom } from '../lib/usage';
import { useNoteWords } from '../lib/use-note-words';
import { afterVisibleFor, whileVisible } from '../lib/visible-time';
import { waitingRequests } from '../lib/waiting-requests';
import { Failure } from './failure-message';
import { NotificationRow } from './notification-row';
import { hint, linkButton } from './styles';
import { useReadAll } from './use-read-all';

/** ベルに並べる数。残りは「すべての通知を見る」（/notifications）で読む */
const BELL_LIMIT = 8;
/** 画面が見えている間、数を数え直す間隔 */
export const RECOUNT_MS = 60_000;

const NO_REQUESTS: readonly WaitingRequest[] = [];

type Items =
  | { kind: 'loading' }
  | { kind: 'shown'; lines: NotificationLine[]; shown: ShownNotifications | undefined }
  | { kind: 'failed' };

/** ベルの名前。待っている依頼があればその数と一緒に、なければ未読の数を、どちらもなければ新着の点の意味を読み上げる */
function bellName(
  t: ReturnType<typeof useTranslations<'Notifications'>>,
  { unread, requests, dot }: { unread: string | null; requests: number; dot: boolean },
) {
  if (requests > 0) return t('bellRequests', { unread: unread ?? 'none', requests });
  if (unread !== null) return t('bellUnread', { badge: unread });
  return dot ? t('bellFollowed') : t('title');
}

/**
 * ヘッダーのベル。未読の通知の数を（フォロー中の新着だけなら青い点を）重ね、押すと新しい通知を並べる。通知を選ぶか「すべて既読にする」まで数を残す。
 * 通知はポインターを載せたときとフォーカスしたときに先に読み始め、開くたびに読み直す（ヘッダーのメニューと同じ）。
 * AI からの依頼が本人の実行を待っていれば、その数も足し、一覧の上に並べる。「すべて既読にする」では消えず、実行か取り消しを終えるか、期限が切れると消える。
 * ログインしていなければ（数えられなければ）出さない。数えるまでは場所だけを取り、出たときに並びをずらさない
 */
export function NotificationBell() {
  const t = useTranslations('Notifications');
  const unseen = useUnseen();
  const waiting = useSyncExternalStore(
    waitingRequests.subscribe,
    waitingRequests.get,
    () => NO_REQUESTS,
  );
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Items>({ kind: 'loading' });
  const [load] = useState(() =>
    newestRead(
      () => browserApi.notifications.list({ limit: BELL_LIMIT }),
      (page) =>
        setList({ kind: 'shown', lines: notificationLines(page), shown: shownThrough(page) }),
      () => setList({ kind: 'failed' }),
    ),
  );
  const { error, clearError, readAll } = useReadAll();
  useEffect(
    () =>
      onNotificationsRead(() => {
        unseenNotifications.track(browserApi.notifications.count());
        if (open) load();
      }),
    [open, load],
  );
  const shown = list.kind === 'shown' ? list.shown : undefined;
  useSeen(open ? shown : undefined);

  if (unseen === 'unavailable') return null;
  const unread = unseen === 'loading' ? null : unseenBadge(unseen.unread);
  const badge = unseen === 'loading' ? null : unseenBadge(unseen.unread + waiting.length);
  // 自分宛てではないので数にせず、自分宛ての通知がないときだけ点で示す
  const dot = badge === null && unseen !== 'loading' && unseen.followed;

  return (
    <div className={`relative shrink-0 ${unseen === 'loading' ? 'invisible' : ''}`}>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          clearError();
          if (!next) return;
          load();
          waitingRequests.reload();
        }}
      >
        <PopoverTrigger
          tone="ghost"
          size="icon"
          aria-label={bellName(t, { unread, requests: waiting.length, dot })}
          onPointerEnter={load}
          onFocus={load}
        >
          <BellIcon className="size-5" />
        </PopoverTrigger>
        <PopoverContent
          align="end"
          sideOffset={8}
          // 読み込み中は押せるものが最後の「すべての通知を見る」しかないので、面そのものに置いて、届いた通知を上から読めるようにする
          initialFocus={list.kind === 'loading' ? 'content' : 'auto'}
        >
          <div {...usageFrom('notifications')} className="grid min-w-0 grid-cols-1 gap-2">
            {waiting.length > 0 && (
              <WaitingRequests requests={waiting} onOpen={() => setOpen(false)} />
            )}
            <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
              <PopoverTitle>
                {unread === null ? t('title') : t('bellUnread', { badge: unread })}
              </PopoverTitle>
              {shown !== undefined &&
                list.kind === 'shown' &&
                (unread !== null || list.lines.some(isUnread)) && (
                  <Button
                    tone="ghost"
                    size="small"
                    className="-mr-3.5"
                    onClick={() => readAll(shown)}
                  >
                    {t('readAll')}
                  </Button>
                )}
            </div>
            {error && <Failure className="m-0">{error}</Failure>}
            {list.kind === 'loading' && (
              <p role="status" className={`${hint} m-0`}>
                {t('loading')}
              </p>
            )}
            {list.kind === 'failed' && (
              <p role="status" className={`${hint} m-0`}>
                {t('failed')}
              </p>
            )}
            {list.kind === 'shown' && list.lines.length === 0 && (
              <p className={`${hint} m-0`}>{t('none')}</p>
            )}
            {list.kind === 'shown' && list.lines.length > 0 && (
              <ul className="-mx-2 my-0 grid list-none grid-cols-1 p-0">
                {list.lines.map((item) => (
                  <NotificationRow
                    key={item.id}
                    item={item}
                    className="rounded-card p-2 hover:bg-subtle-bg"
                    onOpen={() => setOpen(false)}
                  />
                ))}
              </ul>
            )}
            <Link
              href="/notifications"
              onClick={() => setOpen(false)}
              className={`${linkButton('default', 'small')} justify-self-center`}
            >
              <span>{t('viewAll')}</span>
              <ArrowRightIcon />
            </Link>
          </div>
        </PopoverContent>
      </Popover>
      {dot && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1.5 right-1.5 size-2.5 rounded-full bg-primary forced-color-adjust-none"
        />
      )}
      {badge !== null && (
        // 数はボタンの名前で伝えるので、読み上げでは飛ばす。ボタンを押すのを邪魔しない
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-1 -right-1 box-border grid h-5 min-w-5 place-items-center rounded-full bg-danger forced-color-adjust-none px-1 font-bold text-label text-on-primary leading-none tabular-nums"
        >
          {badge}
        </span>
      )}
    </div>
  );
}

/** 本人の実行を待っている AI からの依頼。30 分ほどで期限が切れるので、通知より上に出す */
function WaitingRequests({
  requests,
  onOpen,
}: {
  requests: readonly WaitingRequest[];
  onOpen: () => void;
}) {
  const t = useTranslations('Notifications');
  const tOperation = useTranslations('OperationNames');
  const { displayTitle, formatDateTime } = useNoteWords();
  return (
    <section aria-labelledby="waiting-requests" className="mb-2 grid min-w-0 grid-cols-1 gap-1">
      <h2 id="waiting-requests" className="m-0 text-body">
        {t('requests')}
      </h2>
      {/* 依頼が多いときは、この中だけを送って見る。下の通知を押し出さない。はみ出した所は切れるので、フォーカスの枠は行の内側に引く */}
      <ul className="-mx-2 my-0 grid max-h-60 list-none grid-cols-1 overflow-y-auto p-0">
        {requests.map(({ id, operation, note, tokenName, expiresAt }) => (
          <li key={id}>
            <Link
              href={`/requests/${encodeURIComponent(id)}`}
              onClick={onOpen}
              className="-outline-offset-2 grid rounded-card p-2 text-fg no-underline hover:bg-subtle-bg hover:no-underline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <span className="wrap-anywhere font-bold">{tOperation(operation)}</span>
              {note && (
                <span className="wrap-anywhere">
                  #{note.number} {displayTitle(note.title)}
                </span>
              )}
              <span className={`${hint} wrap-anywhere`}>
                {t('requestUntil', { name: tokenName, at: formatDateTime(expiresAt) })}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** ベルの数。開いたときと、タブに戻ったときと、タブが見えている間は 1 分ごとに数え直す */
function useUnseen() {
  useEffect(
    () =>
      whileVisible(document, RECOUNT_MS, () => {
        unseenNotifications.track(browserApi.notifications.count());
        waitingRequests.reload();
      }),
    [],
  );
  return useSyncExternalStore(
    unseenNotifications.subscribe,
    unseenNotifications.get,
    () => 'loading' as const,
  );
}

/** 画面に出したところまでを、1 回だけ見たことにする。出していなければ undefined */
function useSeen(shown: ShownNotifications | undefined) {
  const last = useRef<string>(undefined);
  const { through, followedThrough } = shown ?? {};
  useEffect(() => {
    if (through === undefined && followedThrough === undefined) return;
    const key = `${through} ${followedThrough}`;
    if (key === last.current) return;
    last.current = key;
    unseenNotifications.track(browserApi.notifications.seen({ through, followedThrough }));
  }, [through, followedThrough]);
}

/** 通知のページ（/notifications）に置き、並べたところまでを見たことにする。何も描かない */
export function NotificationsSeen({ shown }: { shown: ShownNotifications }) {
  useSeen(shown);
  return null;
}

/** トップの「フォロー中」に置き、見えたら、フォロー中の新着を through まで既読にする。ベルから開かなくても同じ。何も描かない */
export function FollowNewsReader({ through }: { through: number }) {
  useEffect(
    () =>
      afterVisibleFor(document, 0, () => {
        readNotifications({ followedThrough: through });
      }),
    [through],
  );
  return null;
}
