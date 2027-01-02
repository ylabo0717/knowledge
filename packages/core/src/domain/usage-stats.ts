/**
 * 利用の統計の決まり。計測のモジュールのもの。
 * 日はすべて Asia/Tokyo の暦の日（YYYY-MM-DD）で、期間は両端を含む
 */

import { shiftDay } from './insights.js';
import type { VisitSource } from './usage.js';

/** 推移の単位。週は月曜から、年度は 4 月から */
export type UsageUnit = 'day' | 'week' | 'month' | 'fiscal_year' | 'year';

/** 日の範囲（両端を含む） */
export interface DayRange {
  from: string;
  to: string;
}

/** 推移で、期間の始まりを頼まれなかったときに並べる期間の数。null なら残っている記録のすべて */
export const DEFAULT_PERIODS: Record<UsageUnit, number | null> = {
  day: 28,
  week: 12,
  month: 12,
  fiscal_year: null,
  year: null,
};

/** 使う頻度と、人の分け方で数える日数。4 週ちょうどにして、曜日の偏りをなくす */
export const RECENT_DAYS = 28;

/** 使った日数の分布で数える日数。きのうまでの 1 年 */
export const YEAR_DAYS = 365;

/** 登録した月ごとの定着率で、並べる月の数と、何か月後まで追うか */
export const COHORT_MONTHS = 12;
export const COHORT_FOLLOW_MONTHS = 6;

/** 登録からの週ごとの継続を、何週後まで追うか */
export const FOLLOW_WEEKS = 8;

/** 登録からの歩みと継続で、何週分の登録した人をまとめて数えるか。少ないと 1 人で割合が大きく動く */
export const REGISTRATION_WEEKS = 12;

/** 使った日数の分布の区切り。等間隔では左端に集まるので、使い方の違いで分ける。max が null なら上限なし */
export const DAYS_USED_BINS: readonly CountBin[] = [
  { min: 0, max: 0 },
  { min: 1, max: 1 },
  { min: 2, max: 5 },
  { min: 6, max: 11 },
  { min: 12, max: 49 },
  { min: 50, max: 149 },
  { min: 150, max: null },
];

/** 使った日数での人の分け方。よく使う（28 日のうち 15 日と同じ割合以上の日）・週に 1 日ほど・ときどき・使っていない */
export type UsageGroup = 'often' | 'weekly' | 'sometimes' | 'never';

/**
 * days 日の期間での、使った日数による人の分け方。どの長さでも同じ意味になるよう、区切りを日数に合わせて動かす。
 * 短い期間では「週に 1 日ほど」と「ときどき」を分けられないので、当てはまる日数のない分け方は除く
 */
export function usageGroups(days: number): (CountBin & { group: UsageGroup })[] {
  const often = Math.ceil((days * 15) / RECENT_DAYS);
  const weekly = Math.max(1, Math.round(days / 7));
  return [
    { group: 'often' as const, min: often, max: null },
    { group: 'weekly' as const, min: weekly, max: often - 1 },
    { group: 'sometimes' as const, min: 1, max: weekly - 1 },
    { group: 'never' as const, min: 0, max: 0 },
  ].filter(({ min, max }) => max === null || min <= max);
}

/** 読んだ回数の分布の区切り */
export const READS_BINS: readonly CountBin[] = [
  { min: 0, max: 0 },
  { min: 1, max: 1 },
  { min: 2, max: 9 },
  { min: 10, max: 49 },
  { min: 50, max: 199 },
  { min: 200, max: null },
];

/** 公開したノートの数の分布の区切り */
export const PUBLISHED_BINS: readonly CountBin[] = [
  { min: 0, max: 0 },
  { min: 1, max: 1 },
  { min: 2, max: 4 },
  { min: 5, max: 11 },
  { min: 12, max: 49 },
  { min: 50, max: null },
];

/** 公開の確認を開いてから公開するまでと、公開してから読まれるまでを、何日追うか */
export const NOTE_FOLLOW_DAYS = 7;

/** よく読まれたとみなす、公開から NOTE_FOLLOW_DAYS 日のうちに読んだ人の数 */
export const WELL_READ_BY = 3;

/**
 * 期間ごとに 1 つの値になる指標。of は、値が割合か平均なら true（割る数が 0 の期間は値がない）、件数や人数なら false。
 * followed は、起きてから NOTE_FOLLOW_DAYS 日あとまで追って数えるもの
 */
export const TALLIES = {
  readers: { of: false, followed: false },
  published_notes: { of: false, followed: false },
  likes: { of: false, followed: false },
  viewing_time: { of: true, followed: false },
  publish_checks: { of: true, followed: true },
  well_read_notes: { of: true, followed: true },
} as const;
export type TallyMetric = keyof typeof TALLIES;

/** ノートと一緒に残るもので数える指標。「使った日」の記録を始める前も、保存期間を過ぎたあとも数えられる */
export const KEPT_WITH_NOTES: ReadonlySet<string> = new Set(['reads', 'likes', 'well_read_notes']);

/** したことがあるかを、人ごとに見る行い。並べる順 */
export const PERSON_ACTS = ['read', 'publish', 'like', 'comment', 'bookmark'] as const;
export type PersonAct = (typeof PERSON_ACTS)[number];

/** 開いたきっかけ。並べる順 */
export const VISIT_SOURCES = ['direct', 'mail', 'link'] as const satisfies readonly VisitSource[];

/**
 * 画面は、続けて使っている途中で読み込み直しても direct の visit を送る。前に開く・探すなどしてからこの分数までのものは、開き直しとみなして数えない。
 * 編集やコメントは見ないので、書き続けたあとの開き直しは 1 回になる。
 * メールとほかのサイトのリンクは、途中でも新しいきっかけなので、いつも数える
 */
export const VISIT_GAP_MINUTES = 30;
/** 開いた画面が visit と一緒に送る記録（記事を開いたなど）が visit より先に届いても、前の操作と取り違えないための分数 */
export const VISIT_SETTLE_MINUTES = 1;

/** 公開から NOTE_FOLLOW_DAYS 日のうちに読んだ人の数の区切り */
export const NOTE_READERS_BINS: readonly CountBin[] = [
  { min: 0, max: 0 },
  { min: 1, max: 2 },
  { min: 3, max: 9 },
  { min: 10, max: null },
];

/** 公開から最初の反応までの、過ぎた日数（24 時間ごと）の区切り。1 日のうち・7 日のうち・そのあと */
export const REACTION_DAYS_BINS: readonly CountBin[] = [
  { min: 0, max: 0 },
  { min: 1, max: 6 },
  { min: 7, max: null },
];

/** 記事を見ていた秒数の分布の区切り。10 秒・1 分・3 分・10 分で分ける */
export const SECONDS_BINS: readonly CountBin[] = [
  { min: 0, max: 9 },
  { min: 10, max: 59 },
  { min: 60, max: 179 },
  { min: 180, max: 599 },
  { min: 600, max: null },
];

/** 同じ人が、この時間のうちに続けて探した分を、1 件の探しものとみなす */
export const QUEST_GAP_MINUTES = 5;

/**
 * 探しものの終わり方。すぐ見つかった・言葉を変えて見つかった・開かずに終わった・0 件のまま終わった。
 * 最後に結果を開いていれば、見つかったとみなす
 */
export type QuestOutcome = 'direct' | 'retried' | 'notOpened' | 'noResults';

/** 言葉の表記の違い（全角と半角、大文字と小文字、空白）をならす。同じ言葉として数えるため */
export const sameWord = (q: string): string =>
  q.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** 読んだあとに使う機能 */
export const READER_FEATURES = ['like', 'bookmark', 'comment', 'follow'] as const;
export type ReaderFeature = (typeof READER_FEATURES)[number];

/** 書くときに使う機能。添付、タグ、今日のメモ、AI での書き込み */
export const WRITER_FEATURES = ['attachment', 'tag', 'daily_note', 'ai'] as const;
export type WriterFeature = (typeof WRITER_FEATURES)[number];

export type UsageFeature = ReaderFeature | WriterFeature;

/**
 * 公開の確認を開いた、まだ公開していないノートの進み方。一度で公開した・確認を開き直してから公開した・
 * NOTE_FOLLOW_DAYS 日のうちには公開しなかった
 */
export type PublishCheckOutcome = 'direct' | 'reopened' | 'unpublished';

/** 書く人の操作。つまずきを、読む人のものと分けるのに使う */
const WRITING_OPERATIONS = new Set([
  'notes.create',
  'notes.update',
  'notes.editDraft',
  'notes.publish',
  'notes.changeVisibility',
  'notes.changeAcceptsComments',
  'notes.trash',
  'notes.restore',
  'notes.purge',
  'notes.pin',
  'notes.unpin',
  'notes.hideRelation',
  'notes.showRelation',
  'notes.changeStatus',
  'revisions.restore',
  'me.tokens.revert',
  'attachments.upload',
]);

/** 操作の名前（画面が出したものなら null）と、エラーの種類 */
interface Stumble {
  operation: string | null;
  code: string;
}

/** 書く人のつまずきか */
export const isWritingStumble = ({ operation, code }: Stumble): boolean =>
  operation === null ? code === 'FILE_TOO_LARGE' : WRITING_OPERATIONS.has(operation);

/** 読む人のつまずきか。書く操作と管理者の操作のほかは、すべて読む人のものとする */
export const isReadingStumble = (stumble: Stumble): boolean =>
  !isWritingStumble(stumble) && !stumble.operation?.startsWith('admin.');

export interface CountBin {
  min: number;
  max: number | null;
}

export const inBin = ({ min, max }: CountBin, count: number): boolean =>
  count >= min && (max === null || count <= max);

const monthOf = (day: string) => [Number(day.slice(0, 4)), Number(day.slice(5, 7))] as const;

/** 年と月（1 から。12 を超えても 0 以下でもよい）の 1 日 */
const firstOf = (year: number, month: number) =>
  new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10);

/** day を含む月の n か月後（負なら前）の月の 1 日 */
export function monthStart(day: string, n = 0): string {
  const [year, month] = monthOf(day);
  return firstOf(year, month + n);
}

/** day を含む期間の最初の日 */
export function periodStart(unit: UsageUnit, day: string): string {
  const [year, month] = monthOf(day);
  switch (unit) {
    case 'day':
      return day;
    case 'week':
      // getUTCDay は日曜が 0。月曜からの日数だけ戻す
      return shiftDay(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
    case 'month':
      return firstOf(year, month);
    case 'fiscal_year':
      return firstOf(month >= 4 ? year : year - 1, 4);
    case 'year':
      return firstOf(year, 1);
  }
}

/** start から始まる期間の n 個後（負なら前）の期間の最初の日 */
export function shiftPeriod(unit: UsageUnit, start: string, n: number): string {
  switch (unit) {
    case 'day':
      return shiftDay(start, n);
    case 'week':
      return shiftDay(start, n * 7);
    case 'month':
      return monthStart(start, n);
    case 'fiscal_year':
    case 'year':
      return monthStart(start, n * 12);
  }
}

/** from を含む期間から to を含む期間まで、古い順に。to が from より前なら空 */
export function periodsBetween(unit: UsageUnit, { from, to }: DayRange): DayRange[] {
  const periods: DayRange[] = [];
  for (let start = periodStart(unit, from); start <= to; ) {
    const next = shiftPeriod(unit, start, 1);
    periods.push({ from: start, to: shiftDay(next, -1) });
    start = next;
  }
  return periods;
}

/** 2 つの日の、早いほう */
export const earlierDay = (a: string, b: string): string => (a <= b ? a : b);

/** 2 つの日の、遅いほう */
export const laterDay = (a: string, b: string): string => (a <= b ? b : a);

/** 両端を含む日数 */
export const daysIn = ({ from, to }: DayRange): number =>
  (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;

/** to までの days 日 */
export const lastDays = (to: string, days: number): DayRange => ({
  from: shiftDay(to, -(days - 1)),
  to,
});
