import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import type { UsageDistribution, UsageSearches, UsageUnit } from './api';
import type { UsageFeature } from './usage-display';

const DAY = { month: 'numeric', day: 'numeric' } as const;
const SHORT_DAY = { month: 'short', day: 'numeric' } as const;

/** 日付の書き方。日だけの値（2026-10-05）を UTC の始まりとして読むので、書くのも UTC にする */
const dateFormats = (locale: Locale, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(locale === 'ja' ? 'ja-JP' : 'en-US', { ...options, timeZone: 'UTC' });

const formats = {
  ja: {
    day: dateFormats('ja', DAY),
    fullDay: dateFormats('ja', { ...DAY, year: 'numeric' }),
    month: dateFormats('ja', { month: 'long' }),
    yearMonth: dateFormats('ja', { month: 'long', year: 'numeric' }),
  },
  en: {
    day: dateFormats('en', SHORT_DAY),
    fullDay: dateFormats('en', { ...SHORT_DAY, year: 'numeric' }),
    month: dateFormats('en', { month: 'short' }),
    yearMonth: dateFormats('en', { month: 'short', year: 'numeric' }),
  },
} satisfies Record<Locale, Record<string, Intl.DateTimeFormat>>;

const yearOf = (day: string) => Number(day.slice(0, 4));

type Bin = { min: number; max: number | null };

/** 使った日数の分布の、区切りごとの使い方の言い換え。文言（UsageWords の daysUsed）の名前 */
const DAYS_USED_NOTES = {
  0: 'never',
  1: 'once',
  2: 'fewDaysAYear',
  6: 'everyTwoMonths',
  12: 'monthly',
  50: 'weekly',
  150: 'almostDaily',
} as const;

/** 直近 28 日の分け方の名前。文言（UsageWords の segment）の名前 */
const SEGMENTS = { 15: 'often', 4: 'weekly', 1: 'sometimes', 0: 'never' } as const;

type Entrance = NonNullable<UsageDistribution['recent']['segments'][number]['topEntrance']>;

/** 見ていた時間の長さを、1 分より短ければ秒で、長ければ分で書く */
const minutesOrSeconds = (seconds: number) =>
  seconds < 60
    ? ({ n: seconds, unit: 'sec' } as const)
    : ({ n: seconds / 60, unit: 'min' } as const);

/**
 * 管理画面の利用状況（/admin/usage）での、統計の値の名前。画面の言語の言葉と日付の書き方で返す。
 * 部品では useUsageWords（async の部品では getUsageWords）で取る
 */
export function usageWords(t: Words<'UsageWords'>, locale: Locale) {
  const format = formats[locale];
  /** 日の範囲の名前（日本語は 2026/10/5〜12/27、英語は Oct 5 – Dec 27, 2026）。同じ年なら、年は 1 回だけ書く */
  function rangeLabel({ from, to }: { from: string; to: string }): string {
    const [start, end] = [new Date(from), new Date(to)];
    const sameYear = yearOf(from) === yearOf(to);
    if (locale === 'ja') {
      return t('range', {
        from: format.fullDay.format(start),
        to: (sameYear ? format.day : format.fullDay).format(end),
      });
    }
    return t('range', {
      from: (sameYear ? format.day : format.fullDay).format(start),
      to: format.fullDay.format(end),
    });
  }
  return {
    /** 推移の単位の名前 */
    unitLabel: (unit: UsageUnit): string => t(`unit.${unit}`),

    /** グラフの軸に出す、期間の短い名前。月は、年が変わるところと最初では年も添える */
    periodLabel(unit: UsageUnit, from: string, previous?: string): string {
      const date = new Date(from);
      switch (unit) {
        case 'day':
        case 'week':
          return format.day.format(date);
        case 'month':
          return previous === undefined || yearOf(previous) !== yearOf(from)
            ? format.yearMonth.format(date)
            : format.month.format(date);
        case 'fiscal_year':
          return t('fiscalYear', { year: String(yearOf(from)) });
        case 'year':
          return t('year', { year: String(yearOf(from)) });
      }
    },

    rangeLabel,
    noDistribution(to: string, since: string | null) {
      if (since === null) return t('noRecords');
      return t('noDistribution', {
        to: format.fullDay.format(new Date(to)),
        since: format.fullDay.format(new Date(since)),
      });
    },
    fixedPeriod(range: { from: string; to: string }, recordedSince?: string) {
      const period = rangeLabel(range);
      if (recordedSince === undefined || recordedSince <= range.from) return t('fixed', { period });
      const since = format.fullDay.format(new Date(recordedSince));
      return t(recordedSince > range.to ? 'unrecorded' : 'partial', { period, since });
    },

    binLabel({ min, max }: Bin, unit: 'days' | 'times' | 'notes' | 'people'): string {
      if (max === null) return t(`bin.${unit}.atLeast`, { min });
      return min === max
        ? t(`bin.${unit}.exactly`, { min })
        : t(`bin.${unit}.between`, { min, max });
    },

    daysUsedNote({ min }: Bin): string | undefined {
      const name = DAYS_USED_NOTES[min as keyof typeof DAYS_USED_NOTES];
      return name && t(`daysUsed.${name}`);
    },

    segmentName({ min }: Bin): string {
      const name = SEGMENTS[min as keyof typeof SEGMENTS];
      return name === undefined ? '' : t(`segment.${name}`);
    },

    /** ノートを開いた入口の名前 */
    entranceLabel: (entrance: Entrance): string => t(`entrance.${entrance}`),

    /** 見ていた時間の区切りの名前。max は次の区切りの 1 秒前なので、次の始まりで書く */
    secondsLabel({ min, max }: Bin): string {
      const from = minutesOrSeconds(min);
      const fromText = t(`seconds.${from.unit}`, { n: from.n });
      if (max === null) return t('seconds.atLeast', { from: fromText });
      const to = minutesOrSeconds(max + 1);
      const toText = t(`seconds.${to.unit}`, { n: to.n });
      if (min === 0) return t('seconds.lessThan', { to: toText });
      return t('seconds.between', {
        from: from.unit === to.unit ? String(from.n) : fromText,
        to: toText,
      });
    },

    /** 見つからずに終わった言葉の、終わり方の多いほう */
    unfoundEnd: ({ notOpened, noResults }: UsageSearches['quests']): string =>
      t(noResults >= notOpened ? 'unfound.noResults' : 'unfound.notOpened'),

    /** 公開から最初の反応までの区切りの名前。min と max は過ぎた日数なので、何日目かで書く */
    reactionLabel({ min, max }: Bin): string {
      if (max === null) return t('reaction.from', { day: min + 1 });
      return min === 0
        ? t('reaction.within', { days: max + 1 })
        : t('reaction.between', { from: min + 1, to: max + 1 });
    },

    featureLabel: (feature: UsageFeature): string => t(`feature.${feature}`),

    /** つまずきの、起きたことと、そのわけ。文言のない操作とわけは、種類をそのまま出す */
    stumbleText({ operation, code }: { operation: string | null; code: string }): {
      what: string;
      why?: string;
    } {
      const find = (name: string) => {
        const key = name as Parameters<typeof t.has>[0];
        return t.has(key) ? (t as (key: string) => string)(key) : undefined;
      };
      if (operation === null) {
        return {
          what: find(`page.${code}`) ?? code,
          ...(code === 'FILE_TOO_LARGE' && { why: t('why.PAYLOAD_TOO_LARGE') }),
        };
      }
      return {
        what: find(`operation.${operation}`) ?? t('otherOperation', { operation }),
        why: find(`why.${code}`) ?? code,
      };
    },
  };
}

export type UsageWords = ReturnType<typeof usageWords>;
