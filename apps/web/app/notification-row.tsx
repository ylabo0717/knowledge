'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { CompareIcon, HeartIcon, PriceTagIcon } from '../components/ui/icons';
import {
  followNewsBreakdown,
  isUnread,
  type NotificationLine,
  notificationPath,
  notificationText,
} from '../lib/notification-display';
import { readNotifications } from '../lib/notification-reads';
import { useNoteWords } from '../lib/use-note-words';
import { RelativeTime } from './relative-time';
import { UserAvatar } from './user-avatar';

/**
 * 通知の 1 行。行のどこを押してもノートを開く。左に、した人のアイコン（だれかを見せないものは、いいねならハート、修正提案の結果なら見比べる印）、
 * 右に文・コメントの先頭（本文のメンションなら呼んだ所の一文）・日時を出し、ノートの本文の文を選んで書いたコメントなら、選んだ文も引用にして出す。
 * 既読でないものは太字と青い点で示す。
 * フォロー中の新着は 1 行にまとめ、押すとトップの「フォロー中」を開く。
 * フォロー中の新着は移動先で既読にし、それ以外は押した行だけを既読にする
 */
export function NotificationRow({
  item,
  className,
  onOpen,
}: {
  item: NotificationLine;
  className: string;
  onOpen?: () => void;
}) {
  const t = useTranslations('Notifications');
  const words = useNoteWords();
  const withExcerpt = 'excerpt' in item && (item.kind !== 'like' || item.onComment);
  const read = !isUnread(item);
  const open = () => {
    if (item.kind !== 'followed' && !item.read) readNotifications({ notificationId: item.id });
    onOpen?.();
  };
  return (
    // 1 行に縮めるコメントの長さで、並べる側の列（grid）を広げない
    <li className={`group relative flex min-w-0 items-start gap-3 ${className}`}>
      {item.kind === 'like' ? (
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-full bg-danger-bg text-danger"
        >
          <HeartIcon className="fill-current" />
        </span>
      ) : item.kind === 'followed' ? (
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-full bg-subtle-bg text-accent"
        >
          <PriceTagIcon />
        </span>
      ) : item.kind === 'suggestion_decided' ? (
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-full bg-subtle-bg text-accent"
        >
          <CompareIcon />
        </span>
      ) : (
        <UserAvatar user={item.actor} size="medium" />
      )}
      <div className="min-w-0 grow">
        <Link
          href={notificationPath(item)}
          onClick={open}
          onAuxClick={(event) => {
            if (event.button === 1) open();
          }}
          // リンクを ::after で行全体に広げる。フォーカスの枠も行全体に出す
          className={`wrap-anywhere text-fg leading-snug no-underline outline-none after:absolute after:inset-0 after:rounded-card hover:no-underline group-hover:text-accent focus-visible:after:outline-2 focus-visible:after:outline-accent ${read ? '' : 'font-bold'}`}
        >
          {!read && <span className="sr-only">{t('unread')} </span>}
          {notificationText(item, words, t)}
          {withExcerpt && (
            <span className="sr-only">
              {' '}
              {item.excerpt} {words.formatDateTime(item.at)}
            </span>
          )}
        </Link>
        {'quoteExcerpt' in item && item.quoteExcerpt !== null && (
          <blockquote className="m-0 mt-0.5 truncate border-l-2 border-border-strong pl-2 text-meta text-muted">
            {item.quoteExcerpt}
          </blockquote>
        )}
        {'excerpt' in item && item.excerpt !== '' && (
          <p aria-hidden={withExcerpt} className="m-0 mt-0.5 truncate text-meta text-muted">
            {item.excerpt}
          </p>
        )}
        {item.kind === 'followed' && (
          <p className="m-0 mt-0.5 truncate text-meta text-muted">
            {followNewsBreakdown(item, words, t)}
          </p>
        )}
        <p aria-hidden={withExcerpt} className="m-0 mt-0.5 text-label text-muted">
          <RelativeTime iso={item.at} />
        </p>
      </div>
      {!read && (
        <span
          aria-hidden="true"
          className="mt-1.5 size-2 shrink-0 rounded-full bg-primary forced-color-adjust-none"
        />
      )}
    </li>
  );
}
