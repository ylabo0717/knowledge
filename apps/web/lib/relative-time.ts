import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';

/**
 * 一覧のカードに出す、いまからどれだけ前かの短い言い方。7 日より前は日本時間の日付にする（今年なら年を省く）。
 * いまの時刻は呼ぶ側が渡す（画面は表示した時点の時計、テストは決めた時刻）。
 * 時計のずれで少し先の日時になっても「たった今」とする
 */
export function relativeTime(
  iso: string,
  now: Date,
  t: Words<'NoteWords'>,
  locale: Locale,
): string {
  const elapsed = now.getTime() - new Date(iso).getTime();
  if (elapsed < MINUTE) return t('justNow');
  if (elapsed < HOUR) return t('minutesAgo', { count: Math.floor(elapsed / MINUTE) });
  if (elapsed < DAY) return t('hoursAgo', { count: Math.floor(elapsed / HOUR) });
  if (elapsed < 7 * DAY) return t('daysAgo', { count: Math.floor(elapsed / DAY) });
  const date = new Date(iso);
  const { monthDay, fullDate } = formats[locale];
  return yearOf(date) === yearOf(now) ? monthDay.format(date) : fullDate.format(date);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// サーバーの時間帯によらず日本時間で出す（note-display.ts の日時と同じ）
const timeZone = 'Asia/Tokyo';
const dates = (tag: string) => ({
  monthDay: new Intl.DateTimeFormat(tag, { month: 'long', day: 'numeric', timeZone }),
  fullDate: new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone }),
});
const formats = { ja: dates('ja-JP'), en: dates('en-US') } satisfies Record<Locale, unknown>;
const year = new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone });
export const yearOf = (date: Date) => year.format(date);
