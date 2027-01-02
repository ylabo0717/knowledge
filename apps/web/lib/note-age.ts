import type { NoteSummary } from './api';
import { dayIn } from './site-time';

/**
 * 日時から何年たったか。全体設定の時間帯の暦の日付で数え、満ちた年だけを数える（1 年に満たなければ 0）。
 * いまの時刻は呼ぶ側が渡す。時計のずれで未来の日時になっても 0 とする
 */
export function yearsSince(iso: string, now: Date, timeZone: string): number {
  // 年月日を並べた 8 桁の数（20251220）の差は、月日が来ていなければ 1 万に届かないので、1 万で割った商が満ちた年数になる
  const years = dateNumber(now, timeZone) - dateNumber(new Date(iso), timeZone);
  return Math.max(0, Math.floor(years / 10_000));
}

export type AgeNotice = { kind: 'outdated' } | { kind: 'stale'; staleYears: number };

/**
 * 読む画面の本文の上に出す、古さの知らせ。書いた人が古いとしていれば、年数より確かなのでそれだけを出し、
 * そうでなければ公開中の版を公開した日時から 1 年以上たったときに年数を出す。どちらでもなければ null
 */
export function ageNotice(
  { status, updatedAt }: Pick<NoteSummary, 'status' | 'updatedAt'>,
  now: Date,
  timeZone: string,
): AgeNotice | null {
  if (status === 'outdated') return { kind: 'outdated' };
  const staleYears = yearsSince(updatedAt, now, timeZone);
  return staleYears >= 1 ? { kind: 'stale', staleYears } : null;
}

const dateNumber = (date: Date, timeZone: string) =>
  Number(dayIn(date, timeZone).replaceAll('-', ''));
