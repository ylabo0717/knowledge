import type { Words } from '../i18n/words';
import type { FollowNews, Notification, ShownNotifications } from './api';
import { commentLinkPath } from './comment-link';
import { homeListPath } from './home-lists';
import type { NoteWords } from './note-display';

/** 通知の一覧の 1 行。フォロー中の新着は、何件あっても 1 行にまとめる */
export type NotificationLine = Notification | (FollowNews & { kind: 'followed'; id: string });

interface NotificationPage {
  items: Notification[];
  followed: FollowNews | null;
}

/** 一覧に並べる行。フォロー中の新着のまとめを、通知の間の日時の順の所に入れる */
export function notificationLines({ items, followed }: NotificationPage): NotificationLine[] {
  if (followed === null) return items;
  const at = Date.parse(followed.at);
  const older = items.findIndex((item) => Date.parse(item.at) < at);
  const place = older === -1 ? items.length : older;
  return [
    ...items.slice(0, place),
    { ...followed, kind: 'followed', id: 'followed' },
    ...items.slice(place),
  ];
}

/** まだ読んでいない行か。フォロー中の新着のまとめは、読むと一覧から消える */
export const isUnread = (line: NotificationLine): boolean => line.kind === 'followed' || !line.read;

/** 一覧を出したときに、見たことにするところ。何も並べていなければ undefined */
export function shownThrough({
  items,
  followed,
}: NotificationPage): ShownNotifications | undefined {
  const newest = items[0];
  if (newest === undefined && followed === null) return undefined;
  return {
    ...(newest && { through: newest.id }),
    ...(followed && { followedThrough: followed.through }),
  };
}

/**
 * トップの「フォロー中」を開いて、フォロー中の新着を既読にするところ。list は一覧、page は通知の一覧の先頭のページ（どちらも読み込めなければ null）。
 * 一覧を読み込めなかったときはまだ読んでいないので、既読にしない（既読にすると戻らない）
 */
export function followNewsReadThrough(
  list: object | null,
  page: Pick<NotificationPage, 'followed'> | null,
): number | undefined {
  return list === null ? undefined : page?.followed?.through;
}

/** まとめに添える内訳の数 */
const BREAKDOWN_MAX = 3;

/** フォロー中の新着の内訳。当たったノートの多いタグと人から並べ、残りは「ほか」とする */
export function followNewsBreakdown(
  { tags, authors }: Pick<FollowNews, 'tags' | 'authors'>,
  { authorName }: Pick<NoteWords, 'authorName'>,
  t: Words<'Notifications'>,
): string {
  const parts = [
    ...tags.map(({ name, count }) => ({ name, count })),
    ...authors.map(({ author, count }) => ({
      name: t('author', { author: authorName(author) }),
      count,
    })),
  ].toSorted((a, b) => b.count - a.count);
  const shown = parts.slice(0, BREAKDOWN_MAX).map((part) => t('followedCount', part));
  return [...shown, ...(parts.length > BREAKDOWN_MAX ? [t('andMore')] : [])].reduce(
    (first, second) => t('joinBreakdown', { first, second }),
  );
}

/** 通知の文。いいねは、だれが押したかを見せないので数だけを書く */
export function notificationText(
  item: NotificationLine,
  { authorName, displayTitle }: Pick<NoteWords, 'authorName' | 'displayTitle'>,
  t: Words<'Notifications'>,
): string {
  const quoted = ({ title }: { title: string }) => t('quoted', { title: displayTitle(title) });
  if (item.kind === 'followed') return t('followed', { count: item.count });
  const note = quoted(item.note);
  if (item.kind === 'like') {
    return t(item.onComment ? 'likeComment' : 'like', { note, count: item.count });
  }
  if (item.kind === 'suggestion_decided') {
    return t('suggestionDecided', { note, outcome: item.outcome });
  }
  const actor = t('actorType' in item && item.actorType === 'agent' ? 'actorAgent' : 'actor', {
    actor: authorName(item.actor),
  });
  if (item.kind === 'link') {
    const linked = item.links
      .map(quoted)
      .reduce((first, second) => t('joinLinks', { first, second }));
    return t('link', { actor, note, linked });
  }
  return t(item.kind, { actor, note });
}

/**
 * 通知を押したときに開く所。コメントに付いた通知は共有リンクでその発言へ。届いた修正提案は、確かめて決められる編集画面へ。
 * フォロー中の新着はトップの「フォロー中」へ
 */
export function notificationPath(item: NotificationLine): string {
  if (item.kind === 'followed') return homeListPath('following');
  return 'commentId' in item && item.commentId !== null
    ? commentLinkPath(item.note.id, item.commentId)
    : `/notes/${encodeURIComponent(item.note.id)}${item.kind === 'suggested' ? '/edit' : ''}`;
}

/** ベルに重ねる数。まだ見ていない通知がなければ null */
export function unseenBadge(unseen: number): string | null {
  if (unseen === 0) return null;
  return unseen > 99 ? '99+' : String(unseen);
}
