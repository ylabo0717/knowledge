import { shiftDay } from '../domain/day.js';
import { rollupDays } from '../domain/insights.js';
import type { Viewer } from '../domain/note.js';
import { tagKeyText } from '../domain/tag.js';
import type { UsageEntrance, VisitSource } from '../domain/usage.js';
import {
  COHORT_FOLLOW_MONTHS,
  COHORT_MONTHS,
  type CountBin,
  DAYS_USED_BINS,
  type DayRange,
  DEFAULT_PERIODS,
  daysIn,
  earlierDay,
  FOLLOW_WEEKS,
  inBin,
  isReadingStumble,
  KEPT_WITH_NOTES,
  lastDays,
  laterDay,
  monthStart,
  NOTE_FOLLOW_DAYS,
  PUBLISHED_BINS,
  periodStart,
  periodsBetween,
  READS_BINS,
  RECENT_DAYS,
  REGISTRATION_WEEKS,
  shiftPeriod,
  TALLIES,
  type TallyMetric,
  type UsageGroup,
  type UsageUnit,
  usageGroups,
  YEAR_DAYS,
} from '../domain/usage-stats.js';
import type {
  ActiveUserCounts,
  Registration,
  UsageOverlap,
  UsageStatsRepository,
} from '../ports/index.js';
import { type SiteDayDeps, siteToday } from './site-day.js';
import { sharedNames, type TagNameDeps } from './tag-names.js';
import { canReadUsage, type RangeQuery, rangeOf } from './usage-parts.js';

/*
 * 利用の統計。読めるのは管理者と usage:read のトークンだけで、返すのは人数と割合だけ。
 * だれのものかは返さない
 */

export interface UsageStatsDeps extends SiteDayDeps {
  stats: UsageStatsRepository;
}

/**
 * 「使った日」の集計のジョブ（10 分ごと）。昨日と今日を作り直す。ジョブが止まっていたか、まだ一度も集計していなければ、
 * 抜けた日（最後に集計した日、なければ記録を始めた日）からまとめて作る。何度動かしても、記録が同じなら同じ結果になる
 */
export async function rollupUsage(deps: UsageStatsDeps): Promise<void> {
  const [yesterday, today] = rollupDays((await siteToday(deps)).today);
  const active = await deps.stats.activeRange();
  const resume = active?.to ?? (await deps.stats.firstEventDay()) ?? yesterday;
  await deps.stats.rollup({ from: earlierDay(resume, yesterday), to: today });
}

/**
 * 期間ごとの数。complete が false の期間は、まだ途中か、数えるのに要る記録の一部が残っていない（recordsMissing）ので、
 * ほかの期間とは比べられない
 */
export type UsagePoint<T> = DayRange & { complete: boolean; recordsMissing: boolean } & T;

export type UsageSeries = {
  unit: UsageUnit;
  /**
   * 残っている記録のいちばん古い日（記録を始めた日か、保存期間の始まり）。KEPT_WITH_NOTES の指標では、初めてノートを見せた日が
   * それより古ければその日、visits では、きっかけを記録し始めた日。これより前の期間は返さない。まだ何も記録がなければ null
   */
  recordedSince: string | null;
  /** 続けて前と後の期間を読むときの to。前の記録がないか、後の期間がまだ来ていなければ null */
  previousTo: string | null;
  nextTo: string | null;
} & (
  | { metric: 'active_users'; points: UsagePoint<ActiveUserCounts & { users: number }>[] }
  /** ノートを新しく公開した人 */
  | { metric: 'publishers'; points: UsagePoint<ActiveUserCounts & { users: number }>[] }
  | { metric: 'frequency'; points: UsagePoint<UsageFrequency>[] }
  /** 画面での探しものの数と、そのうち見つかった数 */
  | { metric: 'quests'; points: UsagePoint<{ quests: number; found: number }>[] }
  /** このサービスを開いた回数を、きっかけごとに */
  | { metric: 'visits'; points: UsagePoint<Record<VisitSource, number>>[] }
  /** 記事が読まれた数 */
  | {
      metric: 'reads';
      points: UsagePoint<{
        reads: number;
        notes: number;
        tags: { tag: string; reads: number }[];
      }>[];
    }
  /**
   * 1 つの値の推移。値は件数か人数、of があれば of で割った割合か平均で、割る数が 0 の期間は null。
   * 7 日追う指標の期間は、終わってから 7 日たつまで complete が false
   */
  | {
      metric: TallyMetric | 'stumbled_readers';
      points: UsagePoint<{ value: number | null; of: number | null }>[];
    }
);

/**
 * 期間の終わり（途中の期間なら昨日）までの RECENT_DAYS 日に、使った人がどのくらいの頻度で使ったか。
 * 記録が RECENT_DAYS 日分ないか、使った人がいなければ null
 */
export interface UsageFrequency {
  /** 週ごとの使った人の平均を、RECENT_DAYS 日に使った人で割ったもの（WAU/MAU） */
  weekly: number | null;
  /** 平日の 1 日ごとの使った人の平均を、平日に使った人で割ったもの（DAU/MAU） */
  daily: number | null;
}

/**
 * 残っている記録のいちばん古い日と、初めてノートを見せた日。なければ null。recordedSince より前は、ノートと一緒に残るもの
 * （読まれた数・いいね）だけが分かる
 */
export async function getUsageRecordedSince(
  deps: Pick<UsageStatsDeps, 'stats'>,
  viewer: Viewer,
): Promise<{ recordedSince: string | null; notesSince: string | null } | 'forbidden'> {
  if (!canReadUsage(viewer)) return 'forbidden';
  const [active, notesSince] = await Promise.all([
    deps.stats.activeRange(),
    deps.stats.firstSharedDay(),
  ]);
  return { recordedSince: active?.from ?? null, notesSince };
}

/**
 * 推移（GET /usage/series）。from と to は、それぞれを含む期間に広げる。to を省けば今日まで、from を省けば to から DEFAULT_PERIODS の数だけ。
 * recordedSince より前と、今日より後は返さない
 */
export async function getUsageSeries(
  deps: UsageStatsDeps & TagNameDeps,
  viewer: Viewer,
  query: {
    metric: UsageSeries['metric'];
    unit: UsageUnit;
    from?: string | undefined;
    to?: string | undefined;
  },
): Promise<UsageSeries | 'forbidden'> {
  if (!canReadUsage(viewer)) return 'forbidden';
  const { metric, unit } = query;
  const { today } = await siteToday(deps);
  const since =
    metric === 'visits'
      ? [await deps.stats.firstVisitDay()]
      : [
          (await deps.stats.activeRange())?.from,
          KEPT_WITH_NOTES.has(metric) ? await deps.stats.firstSharedDay() : null,
        ];
  const recordedSince = since.filter((day) => day != null).toSorted()[0] ?? null;
  const none = { unit, recordedSince, previousTo: null, nextTo: null };
  if (recordedSince === null) return { ...none, metric, points: [] };
  const to = earlierDay(query.to ?? today, today);
  const count = DEFAULT_PERIODS[unit];
  const from =
    query.from ??
    (count === null ? recordedSince : shiftPeriod(unit, periodStart(unit, to), 1 - count));
  const periods = periodsBetween(unit, { from: laterDay(from, recordedSince), to });
  const [first, last] = [periods[0], periods.at(-1)];
  if (first === undefined || last === undefined) return { ...none, metric, points: [] };
  const ended = (period: DayRange) => period.to < today;
  const base = {
    unit,
    recordedSince,
    previousTo: first.from > recordedSince ? shiftDay(first.from, -1) : null,
    // from を省いて読むと、次の期間からちょうど count 個並ぶところ。日数で進めると、うるう年などでずれる
    nextTo:
      count !== null && ended(last) ? shiftDay(shiftPeriod(unit, last.from, count + 1), -1) : null,
  };
  /** countedFrom は、期間の数に使う記録の最初の日 */
  const point = <T>(
    period: DayRange,
    values: T,
    { countedFrom = period.from, countedTo = period.to } = {},
  ) => {
    const recordsMissing = countedFrom < recordedSince;
    return { ...period, complete: countedTo < today && !recordsMissing, recordsMissing, ...values };
  };

  if (metric === 'active_users' || metric === 'publishers') {
    const range = { from: first.from, to: last.to };
    const counts = await (metric === 'active_users'
      ? deps.stats.activeUsers(unit, range)
      : deps.stats.publishers(unit, range));
    return {
      ...base,
      metric,
      points: periods.map((period) => {
        const c = counts.get(period.from) ?? { continuing: 0, returning: 0, first: 0 };
        return point(period, { users: c.continuing + c.returning + c.first, ...c });
      }),
    };
  }

  if (metric === 'quests') {
    const counts = await deps.stats.questCounts(unit, { from: first.from, to: last.to });
    return {
      ...base,
      metric,
      points: periods.map((period) =>
        point(period, counts.get(period.from) ?? { quests: 0, found: 0 }),
      ),
    };
  }

  if (metric === 'visits') {
    const counts = await deps.stats.visitCounts(unit, { from: first.from, to: last.to });
    return {
      ...base,
      metric,
      points: periods.map((period) =>
        point(period, counts.get(period.from) ?? { direct: 0, mail: 0, link: 0 }),
      ),
    };
  }

  if (metric === 'reads') {
    const [counts, names] = await Promise.all([
      deps.stats.readCounts(unit, { from: first.from, to: last.to }),
      sharedNames(deps, viewer),
    ]);
    return {
      ...base,
      metric,
      points: periods.map((period) => {
        const { reads, notes, tags } = counts.get(period.from) ?? { reads: 0, notes: 0, tags: [] };
        return point(period, {
          reads,
          notes,
          tags: tags.map((t) => ({ tag: names.get(t.key) ?? tagKeyText(t.key), reads: t.reads })),
        });
      }),
    };
  }

  if (metric === 'stumbled_readers') {
    const stumbled = await deps.stats.stumbled(unit, { from: first.from, to: last.to });
    const people = groupBy(stumbled.filter(isReadingStumble), (s) => s.period);
    return {
      ...base,
      metric,
      points: periods.map((period) => {
        const users = new Set((people.get(period.from) ?? []).map((s) => s.userId));
        return point(period, { value: users.size, of: null });
      }),
    };
  }

  if (metric !== 'frequency') {
    const counts = await deps.stats.tally(metric, unit, { from: first.from, to: last.to });
    const { of: divided, followed } = TALLIES[metric];
    return {
      ...base,
      metric,
      points: periods.map((period) => {
        const { count, of } = counts.get(period.from) ?? { count: 0, of: 0 };
        const value = !divided ? count : of === 0 ? null : count / of;
        const countedTo = followed ? shiftDay(period.to, NOTE_FOLLOW_DAYS) : period.to;
        return point(period, { value, of: divided ? of : null }, { countedTo });
      }),
    };
  }

  const yesterday = shiftDay(today, -1);
  const endOf = (period: DayRange) => earlierDay(period.to, yesterday);
  const countedFrom = (period: DayRange) => lastDays(endOf(period), RECENT_DAYS).from;
  const enough = (period: DayRange) => countedFrom(period) >= recordedSince;
  const overlaps = await deps.stats.overlaps([...new Set(periods.filter(enough).map(endOf))]);
  return {
    ...base,
    metric,
    points: periods.map((period) =>
      point(period, frequencyOf(overlaps.get(endOf(period))), {
        countedFrom: countedFrom(period),
      }),
    ),
  };
}

const RECENT_WEEKS = RECENT_DAYS / 7;

function frequencyOf(o: UsageOverlap | undefined): UsageFrequency {
  const ratio = (sum: number, n: number, users: number) => (users === 0 ? null : sum / n / users);
  return {
    weekly: o ? ratio(o.userWeeks, RECENT_WEEKS, o.users) : null,
    daily: o ? ratio(o.weekdayUserDays, RECENT_WEEKS * 5, o.weekdayUsers) : null,
  };
}

/** 使った日数の分布の 1 つの区切り。登録から 1 年たたない人は日数が少なくて当然なので、分けて数える */
export interface DaysUsedBin extends CountBin {
  registeredBefore: number;
  registeredWithin: number;
}

/** 使った日数で分けた人の、使い方の違い */
export interface UsageSegment extends CountBin {
  group: UsageGroup;
  people: number;
  readers: number;
  publishers: number;
  /** 読んだ数の合計 */
  reads: number;
  /** 記事を開いた回数がいちばん多い入口。開いていなければ null */
  topEntrance: UsageEntrance | null;
  /** 画面での探しものの数と、そのうち見つかった数 */
  quests: number;
  found: number;
  /** 登録から 90 日以内の人 */
  newcomers: number;
}

export interface UsageDistribution {
  recordedSince: string | null;
  /** 分布と分け方で数えた人（登録していて、無効でない人） */
  people: number;
  /** to までの YEAR_DAYS 日の、使った日数ごとの人数。記録がそれより短ければ、recordedSince から数える */
  daysUsed: DayRange & { bins: DaysUsedBin[] };
  /**
   * 頼まれた期間（from を省けば daysUsed と同じ）の、読んだ回数ごとの人数。topTenth は、いちばん多く読む 1 割の人が読んだ回数の、全体に占める割合（0〜1）。
   * だれも読んでいなければ null
   */
  reads: DayRange & { bins: (CountBin & { people: number })[]; topTenth: number | null };
  /**
   * reads と同じ期間の、新しく公開したノートの数ごとの人数。topTenth は reads と違い、公開した人のうちの 1 割で数える
   * （公開する人は少ないので、全員の 1 割では公開した人のほとんどが入ってしまう）。だれも公開していなければ null
   */
  published: DayRange & { bins: (CountBin & { people: number })[]; topTenth: number | null };
  /** 頼まれた期間（from を省けば to までの RECENT_DAYS 日）の、使った日数で分けた人 */
  recent: DayRange & { segments: UsageSegment[] };
}

/** 新しい人とみなす、登録からの日数 */
const NEWCOMER_DAYS = 90;

/**
 * 人数の分布（GET /usage/distribution）。to を省けば昨日まで。今日より後と今日は、まだ途中なので昨日にする。
 * daysUsed だけは「週に 1 日ほど」のように 1 年での使い方を見る区切りなので、from によらず 1 年で数える
 */
export async function getUsageDistribution(
  deps: UsageStatsDeps,
  viewer: Viewer,
  query: RangeQuery,
): Promise<UsageDistribution | 'forbidden'> {
  if (!canReadUsage(viewer)) return 'forbidden';
  const { from, to } = await rangeOf(query, deps);
  const recordedSince = (await deps.stats.activeRange())?.from ?? null;
  const year = lastDays(to, YEAR_DAYS);
  // 記録を始めた日が to より後なら、期間は to の 1 日だけ
  const since = earlierDay(recordedSince ?? to, to);
  const recorded = (from: string) => ({ from: laterDay(since, from), to });
  const counted = recorded(year.from);
  const chosen = query.from === undefined ? null : recorded(from);
  const recent = chosen ?? lastDays(to, RECENT_DAYS);
  const yearly = deps.stats.totals(counted);
  const [registrations, yearTotals, recentTotals, entrances] = await Promise.all([
    deps.stats.registrations(),
    yearly,
    recent.from === counted.from ? yearly : deps.stats.totals(recent),
    deps.stats.entrances(recent),
  ]);

  const people = registrations.filter((r) => !r.disabled && r.day <= to);
  const inYear = new Map(yearTotals.map((t) => [t.userId, t]));
  const recentOf = new Map(recentTotals.map((t) => [t.userId, t]));
  const [perPerson, totalOf] = chosen === null ? [counted, inYear] : [chosen, recentOf];
  const reads = people.map((p) => totalOf.get(p.userId)?.reads ?? 0);
  const published = people.map((p) => totalOf.get(p.userId)?.published ?? 0);
  const newcomerSince = shiftDay(to, -NEWCOMER_DAYS);

  return {
    recordedSince,
    people: people.length,
    daysUsed: {
      ...counted,
      bins: DAYS_USED_BINS.map((bin) => {
        const inside = people.filter((p) => inBin(bin, inYear.get(p.userId)?.days ?? 0));
        const within = inside.filter((p) => p.day > year.from).length;
        return { ...bin, registeredBefore: inside.length - within, registeredWithin: within };
      }),
    },
    reads: {
      ...perPerson,
      bins: peoplePerBin(READS_BINS, reads),
      topTenth: topTenth(reads),
    },
    published: {
      ...perPerson,
      bins: peoplePerBin(PUBLISHED_BINS, published),
      topTenth: topTenth(published.filter((n) => n > 0)),
    },
    recent: {
      ...recent,
      segments: usageGroups(daysIn(recent)).map((bin) => {
        const inside = people.filter((p) => inBin(bin, recentOf.get(p.userId)?.days ?? 0));
        const ids = new Set(inside.map((p) => p.userId));
        const totals = recentTotals.filter((t) => ids.has(t.userId));
        return {
          ...bin,
          people: inside.length,
          readers: totals.filter((t) => t.reads > 0).length,
          publishers: totals.filter((t) => t.published > 0).length,
          reads: totals.reduce((sum, t) => sum + t.reads, 0),
          quests: totals.reduce((sum, t) => sum + t.quests, 0),
          found: totals.reduce((sum, t) => sum + t.found, 0),
          topEntrance: topEntrance(entrances.filter((e) => ids.has(e.userId))),
          newcomers: inside.filter((p) => p.day >= newcomerSince).length,
        };
      }),
    },
  };
}

const peoplePerBin = (bins: readonly CountBin[], counts: number[]) =>
  bins.map((bin) => ({ ...bin, people: counts.filter((n) => inBin(bin, n)).length }));

/** 多いほうから 1 割の人（端数は切り上げ）の分が、全体に占める割合 */
function topTenth(counts: number[]): number | null {
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const all = sum(counts);
  if (all === 0) return null;
  return sum(counts.toSorted((a, b) => b - a).slice(0, Math.ceil(counts.length / 10))) / all;
}

function topEntrance(opened: { from: UsageEntrance; count: number }[]): UsageEntrance | null {
  const counts = new Map<UsageEntrance, number>();
  for (const { from, count } of opened) counts.set(from, (counts.get(from) ?? 0) + count);
  // 同じ回数なら名前の順にして、読むたびに変わらないようにする
  const [top] = [...counts].toSorted(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
  return top?.[0] ?? null;
}

/** はじめた月が同じ人と、そのあとの月に続けた人の数 */
export interface Cohort {
  month: string;
  people: number;
  returned: number[];
}

export interface UsageRetention {
  recordedSince: string | null;
  /**
   * 登録した月ごとの、そのあとの月にも使った人の数。月の古い順。returned[i] は i + 1 か月後で、まだ終わっていない月は含めない。
   * 登録した人のいない月と、1 か月後がまだ終わっていない月は含めない
   */
  cohorts: Cohort[];
  /** はじめて公開した月ごとの、そのあとの月にも新しく公開した人の数。並べ方は cohorts と同じ */
  publishers: Cohort[];
  /** 登録から FOLLOW_WEEKS 週たった人（最近の REGISTRATION_WEEKS 週分）の、1 週後から順に、その週にも使った人の数 */
  weekly: { people: number; returned: number[] };
  /** 登録から RECENT_DAYS 日たった人（最近の REGISTRATION_WEEKS 週分）のうち、その日数のうちにそこまで進んだ人の数 */
  steps: {
    people: number;
    read: number;
    published: number;
    reacted: number;
    publishedTwice: number;
  };
}

/**
 * 登録したあとの継続（GET /usage/retention）。使ったかが分かるのは記録が残っている日からなので、
 * その日以降に登録した人だけを数える。publishers だけは、公開の記録から数えるので、登録した日によらない
 */
export async function getUsageRetention(
  deps: UsageStatsDeps,
  viewer: Viewer,
): Promise<UsageRetention | 'forbidden'> {
  if (!canReadUsage(viewer)) return 'forbidden';
  const { today } = await siteToday(deps);
  const recordedSince = (await deps.stats.activeRange())?.from ?? null;
  const registered =
    recordedSince === null
      ? []
      : (await deps.stats.registrations()).filter((r) => r.day >= recordedSince);
  const [cohorts, publishers, weekly, steps] = await Promise.all([
    registeredCohorts(deps.stats, registered, today),
    publisherCohorts(deps.stats, today),
    weeklyReturns(deps.stats, registered, today),
    firstSteps(deps.stats, registered, today),
  ]);
  return { recordedSince, cohorts, publishers, weekly, steps };
}

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  return groups;
}

const idsOf = (people: Registration[]) => people.map((p) => p.userId);

/** 人と月（月の最初の日）の組 */
type UserMonth = { userId: string; month: string };

async function registeredCohorts(
  stats: UsageStatsRepository,
  registered: Registration[],
  today: string,
): Promise<Cohort[]> {
  const months = new Set(cohortMonths(today));
  const started = registered
    .map(({ userId, day }) => ({ userId, month: periodStart('month', day) }))
    .filter(({ month }) => months.has(month));
  const used = await stats.activeMonths(
    started.map((s) => s.userId),
    monthStart(today, -COHORT_MONTHS),
  );
  return cohortsOf(started, used, today);
}

async function publisherCohorts(stats: UsageStatsRepository, today: string): Promise<Cohort[]> {
  const published = await stats.publishedMonths();
  const first = new Map<string, string>();
  for (const { userId, month } of published) {
    first.set(userId, earlierDay(first.get(userId) ?? month, month));
  }
  const started = [...first].map(([userId, month]) => ({ userId, month }));
  return cohortsOf(started, published, today);
}

/** 続けたかを追う、はじめた月。いちばん新しいのは、1 か月後が先月（終わったばかりの月）になる先々月 */
const cohortMonths = (today: string) =>
  Array.from({ length: COHORT_MONTHS }, (_, i) => monthStart(today, i - COHORT_MONTHS - 1));

/** はじめた月ごとに、そのあとの終わった月にも続けた人を数える */
function cohortsOf(started: UserMonth[], continued: UserMonth[], today: string): Cohort[] {
  const byMonth = groupBy(started, (s) => s.month);
  const used = new Set(continued.map(({ userId, month }) => `${userId} ${month}`));
  return cohortMonths(today).flatMap((month) => {
    const people = byMonth.get(month) ?? [];
    if (people.length === 0) return [];
    const followed = Array.from({ length: COHORT_FOLLOW_MONTHS }, (_, i) =>
      monthStart(month, i + 1),
    ).filter((m) => m < monthStart(today));
    const returned = followed.map((m) => people.filter((p) => used.has(`${p.userId} ${m}`)).length);
    return [{ month, people: people.length, returned }];
  });
}

/** 登録した日を含めて days 日がもう終わった人のうち、最近の REGISTRATION_WEEKS 週に登録した人 */
function registeredFor(days: number, registered: Registration[], today: string): Registration[] {
  const { from, to } = lastDays(shiftDay(today, -days), REGISTRATION_WEEKS * 7);
  return registered.filter((r) => r.day >= from && r.day <= to);
}

async function weeklyReturns(
  stats: UsageStatsRepository,
  registered: Registration[],
  today: string,
): Promise<UsageRetention['weekly']> {
  // 登録した週（0 週目）の 7 日のあとに、FOLLOW_WEEKS 週
  const people = registeredFor((FOLLOW_WEEKS + 1) * 7, registered, today);
  const days = await activeDaysOf(stats, people);
  const returned = Array.from({ length: FOLLOW_WEEKS }, (_, i) => {
    return people.filter((p) => {
      const from = shiftDay(p.day, (i + 1) * 7);
      const to = shiftDay(from, 6);
      return (days.get(p.userId) ?? []).some((d) => d.day >= from && d.day <= to);
    }).length;
  });
  return { people: people.length, returned };
}

async function firstSteps(
  stats: UsageStatsRepository,
  registered: Registration[],
  today: string,
): Promise<UsageRetention['steps']> {
  const people = registeredFor(RECENT_DAYS, registered, today);
  const [days, reactions] = await Promise.all([
    activeDaysOf(stats, people),
    stats.firstReactions(idsOf(people)),
  ]);
  const progress = people.map((p) => {
    const end = shiftDay(p.day, RECENT_DAYS - 1);
    const within = (days.get(p.userId) ?? []).filter((d) => d.day <= end);
    const reactedOn = reactions.get(p.userId);
    return {
      read: within.some((d) => d.reads > 0),
      published: within.reduce((sum, d) => sum + d.published, 0),
      reacted: reactedOn !== undefined && reactedOn <= end,
    };
  });
  return {
    people: people.length,
    read: progress.filter((p) => p.read).length,
    published: progress.filter((p) => p.published >= 1).length,
    reacted: progress.filter((p) => p.reacted).length,
    publishedTwice: progress.filter((p) => p.published >= 2).length,
  };
}

/** people の使った日を、人ごとにまとめる */
async function activeDaysOf(stats: UsageStatsRepository, people: Registration[]) {
  const since = people.map((p) => p.day).reduce(earlierDay, people[0]?.day ?? '');
  const days = people.length === 0 ? [] : await stats.activeDays(idsOf(people), since);
  return groupBy(days, (d) => d.userId);
}
