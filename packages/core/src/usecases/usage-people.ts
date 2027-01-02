import type { Viewer } from '../domain/note.js';
import type { VisitSource } from '../domain/usage.js';
import {
  type DayRange,
  PERSON_ACTS,
  type PersonAct,
  VISIT_SOURCES,
} from '../domain/usage-stats.js';
import { canReadUsage, type RangeQuery, rangeOf, sumOf } from './usage-parts.js';
import type { UsageStatsDeps } from './usage-stats.js';

/** 人の内訳と、開いたきっかけの統計。返すのは人数と回数だけで、だれのものかは返さない */

export interface UsagePeople extends DayRange {
  recordedSince: string | null;
  /** 数えた人。to までに登録していて、無効でない人 */
  people: number;
  /** 期間に使った人を、したことで 1 人 1 つに分けたもの。足すと使った人の数になる */
  used: {
    /** ノートを新しく公開した人。読んだ人も含む */
    published: number;
    /** ほかの人のノートを読んだが、公開はしていない人 */
    readOnly: number;
    /** どちらもしていない人 */
    neither: number;
  };
  /** 行いごとに、people を、期間にした・前にだけした・したことがない、に分けたもの */
  acts: { act: PersonAct; during: number; before: number; never: number }[];
  visits: {
    /** きっかけの記録が残っている、いちばん古い日。ほかの記録より後に始まった。1 つもなければ null */
    recordedSince: string | null;
    /** きっかけごとの、開いた人と回数。1 人がいくつものきっかけに入る */
    sources: { from: VisitSource; people: number; count: number }[];
    /** 通知メールからだけ開いた人 */
    mailOnly: number;
  };
}

/** 人の内訳と、開いたきっかけ（GET /usage/people） */
export async function getUsagePeople(
  deps: UsageStatsDeps,
  viewer: Viewer,
  query: RangeQuery,
): Promise<UsagePeople | 'forbidden'> {
  if (!canReadUsage(viewer)) return 'forbidden';
  const range = await rangeOf(query, deps);
  const [active, visitsSince, registrations, totals, actors, visitors] = await Promise.all([
    deps.stats.activeRange(),
    deps.stats.firstVisitDay(),
    deps.stats.registrations(),
    deps.stats.totals(range),
    deps.stats.actors(range),
    deps.stats.visitors(range),
  ]);
  const people = new Set(
    registrations.filter((r) => !r.disabled && r.day <= range.to).map((r) => r.userId),
  );
  const counted = <T extends { userId: string }>(rows: T[]) =>
    rows.filter((row) => people.has(row.userId));
  const used = counted(totals);
  const published = used.filter((u) => u.published > 0).length;
  const readOnly = used.filter((u) => u.published === 0 && u.reads > 0).length;
  const did = counted(actors);
  const visits = counted(visitors);
  return {
    ...range,
    recordedSince: active?.from ?? null,
    people: people.size,
    used: { published, readOnly, neither: used.length - published - readOnly },
    acts: PERSON_ACTS.map((act) => {
      // 人と行いの組で 1 行なので、行の数が人数になる
      const ever = did.filter((d) => d.act === act);
      const during = ever.filter((d) => d.during).length;
      return { act, during, before: ever.length - during, never: people.size - ever.length };
    }),
    visits: {
      recordedSince: visitsSince,
      sources: VISIT_SOURCES.map((from) => ({
        from,
        people: visits.filter((v) => v[from] > 0).length,
        count: sumOf(visits, (v) => v[from]),
      })),
      mailOnly: visits.filter((v) => v.mail > 0 && v.direct === 0 && v.link === 0).length,
    },
  };
}
