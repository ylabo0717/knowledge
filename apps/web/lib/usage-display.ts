import type { Words } from '../i18n/words';
import type {
  UsageContent,
  UsageDistribution,
  UsageReading,
  UsageRetention,
  UsageSearches,
  UsageSeries,
  UsageUnit,
  UsageWriting,
} from './api';

/** 管理画面の利用状況（/admin/usage）での、利用の統計の計算。値の名前は usage-words.ts、期間と URL は usage-period.ts */

/** 推移の単位。並べる順 */
export const USAGE_UNITS: readonly UsageUnit[] = ['day', 'week', 'month', 'fiscal_year', 'year'];

/** 利用状況の画面と、文言（UsageParts の page）での名前。並べる順 */
export const USAGE_PAGES = [
  ['/admin/usage', 'all'],
  ['/admin/usage/read', 'read'],
  ['/admin/usage/write', 'write'],
  ['/admin/usage/notes', 'notes'],
] as const;

export type UsagePage = (typeof USAGE_PAGES)[number][0];

/**
 * 画面の上に並ぶ数字と、押すと推移に出る指標。並べる順で、はじめのものは選ばなくても推移に出る。
 * read_notes は、指標 reads のうちの読まれたノートの数
 */
export const PAGE_TRENDS = {
  '/admin/usage': ['active_users', 'readers', 'publishers', 'frequency'],
  '/admin/usage/read': ['readers', 'viewing_time', 'quests', 'stumbled_readers'],
  '/admin/usage/write': ['publishers', 'published_notes', 'publish_checks', 'well_read_notes'],
  '/admin/usage/notes': ['read_notes', 'reads', 'likes'],
} as const satisfies Record<UsagePage, readonly (UsageSeries['metric'] | 'read_notes')[]>;

export type Trend = (typeof PAGE_TRENDS)[UsagePage][number];

/** 推移の 1 つの期間。どの指標にもある項目だけ */
export type Period = Pick<
  UsageSeries['points'][number],
  'from' | 'to' | 'complete' | 'recordsMissing'
>;

/** ほかの期間と比べられない理由。recordsMissing は、はじめのほうの記録が残っていない（終わっていても、まだ途中でも）。
 * beyondRange は、端の週や月が、選んだ期間の外の日まで含む（上の数字と合わない） */
export type PartialReason = 'ongoing' | 'recordsMissing' | 'beyondRange';

export function partialReason(
  { from, to, complete, recordsMissing }: Period,
  range: { from: string; to: string },
): PartialReason | undefined {
  if (!complete) return recordsMissing ? 'recordsMissing' : 'ongoing';
  return from < range.from || to > range.to ? 'beyondRange' : undefined;
}

/** 割合を整数の % にする。割る数が 0 なら「−」 */
export function percent(part: number, whole: number): string {
  return whole === 0 ? '−' : `${Math.round((part / whole) * 100)}%`;
}

/** 縦の軸の上の端。いちばん大きい値以上で、半分の目盛りも整数になる切りのよい数（2・4・10 と、その 10 倍、100 倍…） */
export function axisMax(values: number[]): number {
  const top = Math.max(0, ...values);
  for (let scale = 1; ; scale *= 10) {
    for (const step of [2, 4, 10]) if (top <= step * scale) return step * scale;
  }
}

/** 使った日数での分け方をまとめた、使った人・読んだ人・公開した人 */
export function recentTotals({ people, recent }: UsageDistribution) {
  const used = recent.segments.filter((s) => s.group !== 'never');
  const sum = (of: (s: (typeof used)[number]) => number) => used.reduce((n, s) => n + of(s), 0);
  return {
    people,
    used: sum((s) => s.people),
    readers: sum((s) => s.readers),
    publishers: sum((s) => s.publishers),
    reads: sum((s) => s.reads),
  };
}

/** 差に符号を付ける */
export const signed = (n: number): string => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '±0');

/** 定着率の表の濃さ */
export function heatLevel(rate: number): 1 | 2 | 3 | 4 {
  if (rate < 0.25) return 1;
  if (rate < 0.5) return 2;
  return rate < 0.75 ? 3 : 4;
}

/** 翌月も使った割合が分かる月を、新しい順に 2 つまで */
export function nextMonthReturns(cohorts: UsageRetention['cohorts']) {
  return cohorts
    .flatMap(({ month, people, returned: [next] }) =>
      next === undefined ? [] : [{ month, people, returned: next }],
    )
    .toReversed()
    .slice(0, 2);
}

/** 秒数を「1 分 48 秒」のように書く */
export function duration(seconds: number, t: Words<'UsageTable'>): string {
  const total = Math.round(seconds);
  const [min, sec] = [Math.floor(total / 60), total % 60];
  return min === 0
    ? t('duration.sec', { rest: sec })
    : t('duration.minSec', { minutes: min, rest: sec });
}

/** 探しものの数と、見つかった数・見つからずに終わった数 */
export function questTotals({ direct, retried, notOpened, noResults }: UsageSearches['quests']) {
  const found = direct + retried;
  const unfound = notOpened + noResults;
  return { found, unfound, all: found + unfound };
}

/** 終わり方ごとの探しものの数。言葉が残っていないと、言葉を変えて見つかったのかは分からないので、見つかった分をまとめる */
export function questRows(quests: UsageSearches['quests'], wordsKept: boolean) {
  const { direct, retried, notOpened, noResults } = quests;
  const found = wordsKept
    ? ([
        ['direct', direct],
        ['retried', retried],
      ] as const)
    : ([['found', direct + retried]] as const);
  return [...found, ['notOpened', notOpened], ['noResults', noResults]] as const;
}

/** 公開の確認を開いたノートの数と、公開まで進んだ数 */
export function checkTotals({ direct, reopened, unpublished }: UsageWriting['followed']['checks']) {
  const published = direct + reopened;
  return { published, all: published + unpublished };
}

/** min 人以上に読まれたノートの数 */
export const notesReadBy = (min: number, { readers }: UsageWriting['followed']): number =>
  readers.filter((bin) => bin.min >= min).reduce((n, bin) => n + bin.notes, 0);

export type UsageFeature = (UsageReading | UsageWriting)['features'][number]['feature'];

/** 増やすとよいタグとして出す、書いた人の数の上限 */
export const FEW_WRITERS = 3;

/** 1 記事あたり全体の平均より読まれているのに、書いた人が少ないタグ。1 記事あたりの多い順 */
export function tagsToGrow({ published, reads, tags }: UsageContent) {
  return tags.items
    .map((tag) => ({ ...tag, perNote: tag.reads / tag.notes }))
    .filter((tag) => tag.writers <= FEW_WRITERS && tag.perNote > reads / published)
    .toSorted((a, b) => b.perNote - a.perNote);
}

/** タグの表の 1 行。契約のタグに、画面で計算した値を足したもの */
export type Theme = UsageContent['tags']['items'][number] & {
  /** 終わった期間ごとの読まれた数。古い順 */
  trend: number[];
  /** 前の期間との差。比べられなければ null */
  change: number | null;
  perNote: number;
};

/** タグの表を並べ替えられる列 */
export type ThemeSortKey = Exclude<keyof Theme, 'tag' | 'trend'>;

/** key の多い順。同じ値は読まれた数の多い順で、値のないタグは最後 */
export function sortThemes(themes: Theme[], key: ThemeSortKey): Theme[] {
  const value = (theme: Theme) => theme[key] ?? Number.NEGATIVE_INFINITY;
  return themes.toSorted((a, b) => value(b) - value(a) || b.reads - a.reads);
}
