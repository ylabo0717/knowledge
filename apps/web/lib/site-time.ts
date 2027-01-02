import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';

/**
 * 画面に出す日時と「今日」の時間帯。正本は全体設定の timeZone で、画面の部品は next-intl の時間帯（i18n/request.ts）から受け取る。
 * 端末やサーバーの時間帯は使わない。だれが見ても同じ日時にし、API の日ごとの数とも日をそろえる
 */

/** 全体設定を読めないとき（ログインする前など）の時間帯。全体設定の初期値と同じ */
export const DEFAULT_TIME_ZONE = 'Asia/Tokyo';

const DAY = 24 * 60 * 60_000;

/** 作るのに時間がかかるので、同じ書き方なら使い回す */
const formats = new Map<string, Intl.DateTimeFormat>();

/** 画面の言語と時間帯での、日時の書き方 */
export function dateFormat(
  locale: Locale | 'sv-SE',
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = JSON.stringify([locale, timeZone, options]);
  const kept = formats.get(key);
  if (kept) return kept;
  const format = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : locale, {
    ...options,
    timeZone,
  });
  formats.set(key, format);
  return format;
}

/** at の、timeZone の時計での日時（YYYY-MM-DDTHH:mm。datetime-local の欄の形） */
export const localTime = (at: Date, timeZone: string): string =>
  dateFormat('sv-SE', timeZone, { dateStyle: 'short', timeStyle: 'short' })
    .format(at)
    .replace(' ', 'T');

/** at が timeZone で何日か（YYYY-MM-DD） */
export const dayIn = (at: Date, timeZone: string): string => localTime(at, timeZone).slice(0, 10);

/** at が timeZone で何年か（YYYY） */
export const yearIn = (at: Date, timeZone: string): string => dayIn(at, timeZone).slice(0, 4);

/**
 * local（YYYY-MM-DDTHH:mm）を timeZone の時計が指す時刻。時計を戻す日に 2 回指すなら早いほう、進める日に飛ばして指さないなら、
 * 飛んだ直後から同じだけ進めた時刻（packages/core の timeAt と同じ。画面は core を読み込めない）。読めない日時なら、不正な日時を返す
 */
export function timeAt(local: string, timeZone: string): Date {
  const wanted = Date.parse(`${local}:00Z`);
  const clockAt = (at: number) => Date.parse(`${localTime(new Date(at), timeZone)}Z`);
  // 前後の日の、UTC との差。切り替わりが近ければ 2 つが違い、どちらかで読んだ時刻が正しい
  const times = [-DAY, DAY].map((near) => {
    const at = wanted + near;
    return wanted - (clockAt(at) - at);
  });
  // 年が 4 桁にならない所の時計は読めず、数（NaN）にならない
  const reached = times.filter((at) => Number.isFinite(at) && clockAt(at) >= wanted);
  return new Date(Math.min(...reached));
}

/** day（YYYY-MM-DD）の n 日後（負なら前）の日 */
export const shiftDay = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** at の次に、timeZone で日付が変わる時刻 */
export const nextDayStart = (at: Date, timeZone: string): Date =>
  timeAt(`${shiftDay(dayIn(at, timeZone), 1)}T00:00`, timeZone);

/** 短い日付（12月21日）。今年でなければ年も書く */
export const shortDate = (at: Date, now: Date, locale: Locale, timeZone: string): string =>
  dateFormat(
    locale,
    timeZone,
    yearIn(at, timeZone) === yearIn(now, timeZone)
      ? { month: 'long', day: 'numeric' }
      : { dateStyle: 'long' },
  ).format(at);

/** options の書き方の日時に、どこの時計の時刻かの印を添える */
export const markedTime = (
  at: Date,
  locale: Locale,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): string => `${dateFormat(locale, timeZone, options).format(at)} ${zoneMark(at, timeZone)}`;

const zoneNameIn = (format: Intl.DateTimeFormat, at: Date, timeZone: string) =>
  format.formatToParts(at).find(({ type }) => type === 'timeZoneName')?.value ?? timeZone;

/** 英語の書き方に略称がなく（GMT+9 になる）、日本語の「日本標準時」も見慣れないので、印と名前を決めておく */
const JAPAN = 'Asia/Tokyo';

/** 名前を決める日。地域の属する時間帯は変わってきたので、古い日（1970 年など）では、いまと違う名前になる */
const NAMED_AT = new Date('2026-01-01T00:00:00Z');

/** 時刻のうしろに付ける、時間帯の印（JST・EST・GMT+1）。夏時間で変わるので、その時刻のものを返す */
export const zoneMark = (at: Date, timeZone: string): string =>
  timeZone === JAPAN
    ? 'JST'
    : zoneNameIn(dateFormat('en', timeZone, { timeZoneName: 'short' }), at, timeZone);

/** 調べた名前。設定の一覧で 400 を超える時間帯の名前を出すので、大きい書き方（dateFormat）は残さず、名前だけを使い回す */
const names = new Map<string, string>();

/** 文の中に書く、時間帯の名前（日本時間・米国東部時間）。夏時間でも同じ名前にする */
export function zoneName(timeZone: string, locale: Locale, t: Words<'NoteWords'>): string {
  if (timeZone === JAPAN) return t('japanTime');
  if (timeZone === 'UTC') return 'UTC';
  const key = `${locale} ${timeZone}`;
  const kept = names.get(key);
  if (kept !== undefined) return kept;
  const format = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'longGeneric' });
  const name = zoneNameIn(format, NAMED_AT, timeZone);
  names.set(key, name);
  return name;
}

/** 時間帯の一覧に出す名前。地域の名前でも、ふだんの呼び名でも探せるようにする */
export const zoneLabel = (timeZone: string, locale: Locale, t: Words<'NoteWords'>): string => {
  const name = zoneName(timeZone, locale, t);
  return name === timeZone ? timeZone : t('zoneLabel', { zone: timeZone, name });
};
