import {
  type ActiveDay,
  type ActiveUserCounts,
  type ContentSummary,
  type DayRange,
  type NoteReception,
  PERSON_ACTS,
  type PersonAct,
  type PublishCheckOutcome,
  periodStart,
  type QuestOutcome,
  RECENT_DAYS,
  type ReadCounts,
  type Registration,
  type RetriedWord,
  type SearchSummary,
  type SearchWord,
  sameWord,
  shiftDay,
  shiftPeriod,
  type TallyCount,
  type TallyMetric,
  tagKey,
  tagKeyText,
  type UsageEntrance,
  type UsageFeature,
  type UsageOverlap,
  type UsageStatsRepository,
  type UsageUnit,
  type VisitSource,
  WELL_READ_BY,
} from '@knowledge/core';

/** 統計のもとになる事実 */
export interface UsageFacts {
  registrations: Registration[];
  activeDays: ActiveDay[];
  /** ノートを新しく公開した日。「使った日」を消しても残る */
  shared: { userId: string; day: string }[];
  /** 記事を開いた記録。own は自分のノート */
  openings: { userId: string; day: string; from: UsageEntrance; seconds?: number; own?: boolean }[];
  /** 探しもの。first ははじめの言葉、last は最後の言葉で、残さなかったら null */
  quests: {
    userId: string;
    day: string;
    first: string | null;
    last: string | null;
    outcome: QuestOutcome;
  }[];
  stumbles: { userId: string | null; day: string; operation: string | null; code: string }[];
  /** 機能を使ったこと。1 回 1 件 */
  uses: { userId: string; day: string; feature: UsageFeature }[];
  /** このサービスを開いた回数。数えないものを除いたあとの数 */
  visits: { userId: string; day: string; from: VisitSource; count: number }[];
  /** 公開の確認を開いた、まだ公開していなかったノート。1 つのノートで 1 件 */
  checks: { day: string; outcome: PublishCheckOutcome }[];
  /** 新しく公開したノート */
  notes: (NoteReception & { day: string })[];
  /** 公開中の記事と、日ごとの読まれ方。seconds は開いた 1 回ごとの見ていた秒数 */
  articles: {
    id: string;
    title: string;
    ownerId: string;
    tags: string[];
    characters: number;
    days: { day: string; reads: number; likes: number; seconds: number[] }[];
  }[];
  /** ownerId のノートに、byId が付けたいいねとコメント */
  reactions: { ownerId: string; byId: string; day: string }[];
}

const inRange = (day: string, { from, to }: DayRange) => day >= from && day <= to;

/** 月曜が 1、日曜が 7 */
const isoWeekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

const average = (values: number[]) => (values.length === 0 ? null : sum(values) / values.length);

type Quest = UsageFacts['quests'][number];

const peopleOf = (quests: Quest[]) => new Set(quests.map((q) => q.userId)).size;

function outcomesOf(quests: Quest[]): Record<QuestOutcome, number> {
  const of = (outcome: QuestOutcome) => quests.filter((q) => q.outcome === outcome).length;
  return {
    direct: of('direct'),
    retried: of('retried'),
    notOpened: of('notOpened'),
    noResults: of('noResults'),
  };
}

/** いちばん多い表記。同じ数なら文字の順 */
function mostUsed(words: (string | null)[]): string {
  const counts = new Map<string, number>();
  for (const w of words) if (w !== null) counts.set(w, (counts.get(w) ?? 0) + 1);
  const [top] = [...counts].toSorted(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
  return top?.[0] ?? '';
}

function wordsOf(quests: Quest[], limit: number): SearchSummary['words'] {
  const words = new Map<string, Quest[]>();
  for (const quest of quests) {
    if (quest.last === null) continue;
    const key = sameWord(quest.last);
    words.set(key, [...(words.get(key) ?? []), quest]);
  }
  const unfound = (q: Quest) => q.outcome === 'notOpened' || q.outcome === 'noResults';
  const sorted = [...words].toSorted(
    ([a, x], [b, y]) =>
      y.filter(unfound).length - x.filter(unfound).length ||
      y.length - x.length ||
      (a < b ? -1 : 1),
  );
  return {
    total: sorted.length,
    items: sorted.slice(0, limit).map(
      ([, quests]): SearchWord => ({
        q: mostUsed(quests.map((q) => q.last)),
        quests: outcomesOf(quests),
        people: peopleOf(quests),
        unfoundPeople: peopleOf(quests.filter(unfound)),
      }),
    ),
  };
}

function retriedOf(quests: Quest[], limit: number): SearchSummary['retried'] {
  const pairs = new Map<string, Quest[]>();
  for (const quest of quests) {
    const { first, last, outcome } = quest;
    if (outcome !== 'retried' || first === null || last === null) continue;
    if (sameWord(first) === sameWord(last)) continue;
    const key = `${sameWord(first)}\n${sameWord(last)}`;
    pairs.set(key, [...(pairs.get(key) ?? []), quest]);
  }
  const sorted = [...pairs].toSorted(
    ([a, x], [b, y]) => peopleOf(y) - peopleOf(x) || y.length - x.length || (a < b ? -1 : 1),
  );
  return {
    total: sorted.length,
    items: sorted.slice(0, limit).map(
      ([, quests]): RetriedWord => ({
        first: mostUsed(quests.map((q) => q.first)),
        found: mostUsed(quests.map((q) => q.last)),
        count: quests.length,
        people: peopleOf(quests),
      }),
    ),
  };
}

/** メモリーに持つ利用の統計。テストや手元の試行で使う。もとの表は持たず、作ったあとの「使った日」を facts で受け取る */
export class MemoryUsageStatsRepository implements UsageStatsRepository {
  constructor(
    readonly facts: UsageFacts = {
      registrations: [],
      activeDays: [],
      shared: [],
      openings: [],
      quests: [],
      stumbles: [],
      uses: [],
      visits: [],
      checks: [],
      notes: [],
      articles: [],
      reactions: [],
    },
  ) {}

  /** 「使った日」は facts のものをそのまま使うので、何もしない */
  async rollup(): Promise<void> {}

  async deleteActiveDaysBefore(day: string): Promise<number> {
    const { activeDays } = this.facts;
    this.facts.activeDays = activeDays.filter((d) => d.day >= day);
    this.facts.visits = this.facts.visits.filter((v) => v.day >= day);
    return activeDays.length - this.facts.activeDays.length;
  }

  async activeRange(): Promise<DayRange | null> {
    const days = this.facts.activeDays.map((d) => d.day).toSorted();
    const [from, to] = [days[0], days.at(-1)];
    return from !== undefined && to !== undefined ? { from, to } : null;
  }

  async firstEventDay(): Promise<string | null> {
    return this.facts.openings.map((o) => o.day).toSorted()[0] ?? null;
  }

  async firstSharedDay(): Promise<string | null> {
    const { shared, notes } = this.facts;
    return [...shared, ...notes].map((d) => d.day).toSorted()[0] ?? null;
  }

  async activeUsers(unit: UsageUnit, range: DayRange) {
    const { from = '' } = (await this.activeRange()) ?? {};
    const registered = this.facts.registrations.filter((r) => r.day < from);
    return this.countPeople(this.facts.activeDays, registered, unit, range);
  }

  async publishers(unit: UsageUnit, range: DayRange) {
    return this.countPeople(
      this.facts.activeDays.filter((d) => d.published > 0),
      this.facts.shared,
      unit,
      range,
    );
  }

  /** days の人を、期間ごとに数える。known は、days に残っていなくても分かる、前に使った日 */
  private countPeople(
    days: ActiveDay[],
    known: { userId: string; day: string }[],
    unit: UsageUnit,
    range: DayRange,
  ): Map<string, ActiveUserCounts> {
    const periodsOf = new Map<string, Set<string>>();
    for (const { userId, day } of days) {
      const periods = periodsOf.get(userId) ?? new Set();
      periodsOf.set(userId, periods.add(periodStart(unit, day)));
    }
    const counts = new Map<string, ActiveUserCounts>();
    for (const [userId, periods] of periodsOf) {
      const first = [...periods].filter((p) => inRange(p, range)).toSorted()[0];
      if (first === undefined) continue;
      const last = known
        .filter((k) => k.userId === userId && k.day < first)
        .map((k) => periodStart(unit, k.day))
        .toSorted()
        .at(-1);
      const seen = new Set(last === undefined ? periods : [...periods, last]);
      for (const period of periods) {
        if (!inRange(period, range)) continue;
        const c = counts.get(period) ?? { continuing: 0, returning: 0, first: 0 };
        if (seen.has(shiftPeriod(unit, period, -1))) c.continuing++;
        else if ([...seen].some((p) => p < period)) c.returning++;
        else c.first++;
        counts.set(period, c);
      }
    }
    return counts;
  }

  async overlaps(days: string[]): Promise<Map<string, UsageOverlap>> {
    const overlaps = new Map<string, UsageOverlap>();
    for (const end of days) {
      const used = this.facts.activeDays.filter((d) =>
        inRange(d.day, { from: shiftDay(end, -(RECENT_DAYS - 1)), to: end }),
      );
      if (used.length === 0) continue;
      const weekdays = used.filter((d) => isoWeekday(d.day) <= 5);
      const weekOf = (day: string) =>
        [0, 1, 2, 3].find((week) => day > shiftDay(end, -(week + 1) * 7));
      overlaps.set(end, {
        users: new Set(used.map((d) => d.userId)).size,
        userWeeks: new Set(used.map((d) => `${d.userId} ${weekOf(d.day)}`)).size,
        weekdayUsers: new Set(weekdays.map((d) => d.userId)).size,
        weekdayUserDays: weekdays.length,
      });
    }
    return overlaps;
  }

  async questCounts(unit: UsageUnit, range: DayRange) {
    const counts = new Map<string, { quests: number; found: number }>();
    for (const { day, quests, found } of this.facts.activeDays) {
      if (!inRange(day, range)) continue;
      const period = periodStart(unit, day);
      const c = counts.get(period) ?? { quests: 0, found: 0 };
      counts.set(period, { quests: c.quests + quests, found: c.found + found });
    }
    return counts;
  }

  async totals(range: DayRange) {
    const totals = new Map<string, Omit<ActiveDay, 'day'> & { days: number }>();
    const zero = { days: 0, reads: 0, published: 0, quests: 0, found: 0 };
    for (const { userId, day, ...d } of this.facts.activeDays) {
      if (!inRange(day, range)) continue;
      const t = totals.get(userId) ?? { userId, ...zero };
      totals.set(userId, {
        userId,
        days: t.days + 1,
        reads: t.reads + d.reads,
        published: t.published + d.published,
        quests: t.quests + d.quests,
        found: t.found + d.found,
      });
    }
    return [...totals.values()];
  }

  async actors({ from, to }: DayRange) {
    const { activeDays, shared, uses } = this.facts;
    const since = (await this.activeRange())?.from ?? '';
    const daysOf = (act: PersonAct) => {
      if (act === 'read') return activeDays.filter((d) => d.reads > 0);
      if (act !== 'publish') return uses.filter((u) => u.feature === act);
      // 期間の中は、上の数字と同じ「使った日」で数える。期間か記録の始まりより前は、ノートに残っている
      const before = shared.filter((d) => d.day < from || d.day < since);
      return [...activeDays.filter((d) => d.published > 0), ...before];
    };
    return PERSON_ACTS.flatMap((act) => {
      const days = daysOf(act).filter((d) => d.day <= to);
      return [...new Set(days.map((d) => d.userId))].map((userId) => ({
        ...{ userId, act },
        during: days.some((d) => d.userId === userId && d.day >= from),
      }));
    });
  }

  async visitors(range: DayRange) {
    const counts = new Map<string, { userId: string } & Record<VisitSource, number>>();
    for (const { userId, day, from, count } of this.facts.visits) {
      if (!inRange(day, range)) continue;
      const c = counts.get(userId) ?? { userId, direct: 0, mail: 0, link: 0 };
      counts.set(userId, { ...c, [from]: c[from] + count });
    }
    return [...counts.values()];
  }

  async visitCounts(unit: UsageUnit, range: DayRange) {
    const counts = new Map<string, Record<VisitSource, number>>();
    for (const { day, from, count } of this.facts.visits) {
      if (!inRange(day, range)) continue;
      const period = periodStart(unit, day);
      const c = counts.get(period) ?? { direct: 0, mail: 0, link: 0 };
      counts.set(period, { ...c, [from]: c[from] + count });
    }
    return counts;
  }

  async firstVisitDay(): Promise<string | null> {
    return this.facts.visits.map((v) => v.day).toSorted()[0] ?? null;
  }

  async searches(range: DayRange, limit: number): Promise<SearchSummary> {
    const quests = this.facts.quests.filter((q) => inRange(q.day, range));
    return {
      quests: outcomesOf(quests),
      words: wordsOf(quests, limit),
      retried: retriedOf(quests, limit),
    };
  }

  async viewingSeconds(range: DayRange) {
    const counts = new Map<number, number>();
    for (const { day, seconds = 0, own } of this.facts.openings) {
      if (!own && inRange(day, range)) counts.set(seconds, (counts.get(seconds) ?? 0) + 1);
    }
    return [...counts].map(([seconds, count]) => ({ seconds, count }));
  }

  async stumbles(range: DayRange) {
    const counts = new Map<
      string,
      { userId: string | null; operation: string | null; code: string; count: number }
    >();
    for (const { day, ...stumble } of this.facts.stumbles) {
      if (!inRange(day, range)) continue;
      const key = JSON.stringify([stumble.userId, stumble.operation, stumble.code]);
      counts.set(key, { ...stumble, count: (counts.get(key)?.count ?? 0) + 1 });
    }
    return [...counts.values()];
  }

  async featureDays(range: DayRange, features: readonly UsageFeature[]) {
    const days = new Map<string, { userId: string; feature: UsageFeature; on: Set<string> }>();
    for (const { userId, day, feature } of this.facts.uses) {
      if (!inRange(day, range) || !features.includes(feature)) continue;
      const key = `${userId} ${feature}`;
      const used = days.get(key) ?? { userId, feature, on: new Set() };
      used.on.add(day);
      days.set(key, used);
    }
    return [...days.values()].map(({ on, ...used }) => ({ ...used, days: on.size }));
  }

  async publishChecks(range: DayRange) {
    const checks = this.facts.checks.filter((c) => inRange(c.day, range));
    const of = (outcome: PublishCheckOutcome) => checks.filter((c) => c.outcome === outcome).length;
    return { direct: of('direct'), reopened: of('reopened'), unpublished: of('unpublished') };
  }

  async publishedNotes(range: DayRange): Promise<NoteReception[]> {
    return this.facts.notes
      .filter((n) => inRange(n.day, range))
      .map(({ day: _, ...reception }) => reception);
  }

  async entrances(range: DayRange) {
    const counts = new Map<string, { userId: string; from: UsageEntrance; count: number }>();
    for (const { userId, day, from, own } of this.facts.openings) {
      if (own || !inRange(day, range)) continue;
      const key = `${userId} ${from}`;
      counts.set(key, { userId, from, count: (counts.get(key)?.count ?? 0) + 1 });
    }
    return [...counts.values()];
  }

  async registrations(): Promise<Registration[]> {
    return this.facts.registrations;
  }

  async activeDays(userIds: string[], since: string): Promise<ActiveDay[]> {
    return this.facts.activeDays.filter((d) => userIds.includes(d.userId) && d.day >= since);
  }

  async activeMonths(userIds: string[], since: string) {
    return this.monthsOf(await this.activeDays(userIds, since));
  }

  async content(range: DayRange, limit: number): Promise<ContentSummary> {
    const articles = this.facts.articles.map(({ days, ...article }) => {
      const within = days.filter((d) => inRange(d.day, range));
      return {
        ...article,
        reads: sum(within.map((d) => d.reads)),
        likes: sum(within.map((d) => d.likes)),
        seconds: within.flatMap((d) => d.seconds),
      };
    });
    const tags = [...new Set(articles.flatMap((a) => a.tags.map(tagKey)))].map((key) => {
      const tagged = articles.filter((a) => a.tags.some((name) => tagKey(name) === key));
      return {
        key,
        reads: sum(tagged.map((a) => a.reads)),
        notes: tagged.length,
        writers: new Set(tagged.map((a) => a.ownerId)).size,
        averageSeconds: average(tagged.flatMap((a) => a.seconds)),
      };
    });
    const read = articles.filter((a) => a.reads > 0);
    const first = <T extends { reads: number }>(items: T[], keyOf: (item: T) => string) =>
      items.toSorted((a, b) => b.reads - a.reads || (keyOf(a) < keyOf(b) ? -1 : 1)).slice(0, limit);
    return {
      published: articles.length,
      readNotes: read.length,
      reads: sum(read.map((a) => a.reads)),
      likes: sum(articles.map((a) => a.likes)),
      averageSeconds: average(articles.flatMap((a) => a.seconds)),
      tags: { total: tags.length, items: first(tags, (t) => tagKeyText(t.key)) },
      notes: {
        total: read.length,
        items: first(read, (a) => a.id).map(({ id, title, reads, likes, seconds, characters }) => ({
          ...{ id, title, reads, likes, characters },
          averageSeconds: average(seconds),
        })),
      },
    };
  }

  async readCounts(unit: UsageUnit, range: DayRange): Promise<Map<string, ReadCounts>> {
    const counts = new Map<string, ReadCounts>();
    for (const { tags, days } of this.facts.articles) {
      const readIn = new Set<string>();
      for (const { day, reads } of days) {
        if (!inRange(day, range) || reads === 0) continue;
        const period = periodStart(unit, day);
        const c = counts.get(period) ?? { reads: 0, notes: 0, tags: [] };
        counts.set(period, c);
        c.reads += reads;
        if (!readIn.has(period)) c.notes++;
        readIn.add(period);
        for (const key of tags.map(tagKey)) {
          const known = c.tags.find((t) => t.key === key);
          if (known) known.reads += reads;
          else c.tags.push({ key, reads });
        }
      }
    }
    return counts;
  }

  async tally(metric: TallyMetric, unit: UsageUnit, range: DayRange) {
    const counts = new Map<string, TallyCount>();
    for (const { day, count, of } of this.tallied(metric, unit)) {
      if (!inRange(day, range)) continue;
      const period = periodStart(unit, day);
      const c = counts.get(period) ?? { count: 0, of: 0 };
      counts.set(period, { count: c.count + count, of: c.of + of });
    }
    return counts;
  }

  /** 指標のもとになる 1 件ずつ */
  private tallied(metric: TallyMetric, unit: UsageUnit): (TallyCount & { day: string })[] {
    const { activeDays, articles, openings, checks, notes } = this.facts;
    switch (metric) {
      case 'readers': {
        const read = activeDays.filter((d) => d.reads > 0);
        const people = new Map(
          read.map((d) => [`${d.userId} ${periodStart(unit, d.day)}`, periodStart(unit, d.day)]),
        );
        return [...people.values()].map((day) => ({ day, count: 1, of: 0 }));
      }
      case 'published_notes':
        return activeDays.map(({ day, published }) => ({ day, count: published, of: 0 }));
      case 'likes':
        return articles.flatMap((a) =>
          a.days.map(({ day, likes }) => ({ day, count: likes, of: 0 })),
        );
      case 'viewing_time':
        return openings
          .filter((o) => !o.own)
          .map(({ day, seconds = 0 }) => ({ day, count: seconds, of: 1 }));
      case 'publish_checks':
        return checks.map(({ day, outcome }) => ({
          ...{ day, count: outcome === 'unpublished' ? 0 : 1, of: 1 },
        }));
      case 'well_read_notes':
        return notes.map(({ day, readers }) => ({
          ...{ day, count: readers >= WELL_READ_BY ? 1 : 0, of: 1 },
        }));
    }
  }

  async stumbled(unit: UsageUnit, range: DayRange) {
    const people = new Map(
      this.facts.stumbles.flatMap(({ day, userId, operation, code }) => {
        if (userId === null || !inRange(day, range)) return [];
        const row = { period: periodStart(unit, day), userId, operation, code };
        return [[JSON.stringify(row), row] as const];
      }),
    );
    return [...people.values()];
  }

  async publishedMonths() {
    return this.monthsOf([
      ...this.facts.activeDays.filter((d) => d.published > 0),
      ...this.facts.shared,
    ]);
  }

  private monthsOf(days: { userId: string; day: string }[]) {
    const months = new Map(
      days.map(({ userId, day }) => {
        const month = periodStart('month', day);
        return [`${userId} ${month}`, { userId, month }];
      }),
    );
    return [...months.values()];
  }

  async firstReactions(userIds: string[]): Promise<Map<string, string>> {
    const first = new Map<string, string>();
    for (const { ownerId, byId, day } of this.facts.reactions) {
      if (ownerId === byId || !userIds.includes(ownerId)) continue;
      const earlier = first.get(ownerId);
      if (earlier === undefined || day < earlier) first.set(ownerId, day);
    }
    return first;
  }
}
