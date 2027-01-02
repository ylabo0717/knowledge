import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import { shortDate } from './site-time';

/**
 * 一覧のカードに出す、いまからどれだけ前かの短い言い方。7 日より前は全体設定の時間帯の日付にする（今年なら年を省く）。
 * いまの時刻は呼ぶ側が渡す（画面は表示した時点の時計、テストは決めた時刻）。
 * 時計のずれで少し先の日時になっても「たった今」とする
 */
export function relativeTime(
  iso: string,
  now: Date,
  t: Words<'NoteWords'>,
  locale: Locale,
  timeZone: string,
): string {
  const elapsed = now.getTime() - new Date(iso).getTime();
  if (elapsed < MINUTE) return t('justNow');
  if (elapsed < HOUR) return t('minutesAgo', { count: Math.floor(elapsed / MINUTE) });
  if (elapsed < DAY) return t('hoursAgo', { count: Math.floor(elapsed / HOUR) });
  if (elapsed < 7 * DAY) return t('daysAgo', { count: Math.floor(elapsed / DAY) });
  return shortDate(new Date(iso), now, locale, timeZone);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
