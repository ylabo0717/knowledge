import type {
  ActiveDay,
  ActiveUserCounts,
  ContentSummary,
  DayRange,
  NoteReception,
  PersonAct,
  PublishCheckOutcome,
  ReadCounts,
  Registration,
  SearchSummary,
  TallyMetric,
  UsageEntrance,
  UsageFeature,
  UsageOverlap,
  UsageStatsRepository,
  UsageUnit,
  VisitSource,
} from '@knowledge/core';
import {
  NOTE_FOLLOW_DAYS,
  QUEST_GAP_MINUTES,
  RECENT_DAYS,
  VISIT_GAP_MINUTES,
  VISIT_SETTLE_MINUTES,
  VISIT_SOURCES,
  WELL_READ_BY,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, asc, count, desc, eq, gte, inArray, lt, ne, type SQL, sql } from 'drizzle-orm';
import { dayIn, SITE_TIME_ZONE } from '../day-sql.js';

const { userActiveDays, usageEvents, users } = schema;

/** 日時の列の、全体設定の時間帯の日 */
const siteDay = (at: SQL) => dayIn(at, SITE_TIME_ZONE);

/**
 * 日時の列の、全体設定の時間帯の日が range に入るか。前の 2 つの条件は、索引で読む行を減らすためのもの。
 * 午前 0 時が 2 回ある日の始まりに、DB は 2 回目を選ぶので、時差の動く幅（2 時間まで）を広げて読み、日で確かめる
 */
const duringDays =
  ({ from, to }: DayRange) =>
  (at: SQL) =>
    sql`${at} >= (${from}::date)::timestamp at time zone ${SITE_TIME_ZONE} - interval '2 hours'
      and ${at} < (${to}::date + 1)::timestamp at time zone ${SITE_TIME_ZONE} + interval '2 hours'
      and ${siteDay(at)} between ${from} and ${to}`;

/** 期間の長さ */
const LENGTH: Record<UsageUnit, SQL> = {
  day: sql`interval '1 day'`,
  week: sql`interval '1 week'`,
  month: sql`interval '1 month'`,
  fiscal_year: sql`interval '1 year'`,
  year: sql`interval '1 year'`,
};

/** 日を含む期間の最初の日（中核の periodStart と同じ）。date_trunc の週は月曜から */
function periodOf(unit: UsageUnit, day: SQL): SQL {
  if (unit === 'fiscal_year') {
    return sql`(date_trunc('year', ${day} - interval '3 months') + interval '3 months')::date`;
  }
  return sql`date_trunc(${sql.raw(`'${unit}'`)}, ${day})::date`;
}

/** 探した言葉の、表記の違いをならしたもの（中核の sameWord と同じ） */
const SAME_WORD = sql`trim(regexp_replace(lower(normalize(s.detail ->> 'q', NFKC)), '\\s+', ' ', 'g')) collate "C"`;

/**
 * range の画面での探しもの。1 件 1 行で、
 * user_id・day・first_q（はじめの言葉）・last_q（最後の言葉）・表記の違いをならした first_word と last_word・outcome を持つ。
 * 最後の言葉は、最後に探したか、最後に結果を開いた検索のもの。同じタブで前の結果に戻って開くと、前の検索の記録につながる
 */
const quests = ({ from, to }: DayRange) => sql`(
  with opened as (
    -- 開いた時刻は、日をまたいで開いたものも拾う
    select search_id, max(created_at) as at from usage_events
    where kind = 'search_open' and day between ${from}::date and ${to}::date + 1
    group by search_id
  ),
  searched as (
    select s.user_id, s.day, s.created_at as at, (s.detail ->> 'q') collate "C" as q,
      ${SAME_WORD} as word,
      (s.detail ->> 'results')::int as results, o.at as opened_at,
      s.created_at - lag(s.created_at) over (partition by s.user_id, s.day order by s.created_at)
        <= ${minutes(QUEST_GAP_MINUTES)} as continued
    from usage_events s left join opened o on o.search_id = s.id
    where s.kind = 'search' and s.channel = 'web' and s.user_id is not null
      and s.day between ${from} and ${to}
  ),
  numbered as (
    select *, count(*) filter (where continued is not true)
      over (partition by user_id, day order by at) as quest
    from searched
  ),
  ended as (
    select user_id, day,
      (array_agg(q order by at))[1] as first_q,
      (array_agg(word order by at))[1] as first_word,
      (array_agg(q order by greatest(at, opened_at) desc, at desc))[1] as last_q,
      (array_agg(word order by greatest(at, opened_at) desc, at desc))[1] as last_word,
      (array_agg(results order by greatest(at, opened_at) desc, at desc))[1] as results,
      (array_agg(opened_at is not null order by greatest(at, opened_at) desc, at desc))[1] as found,
      min(coalesce(word, '')) <> max(coalesce(word, '')) as reworded
    from numbered group by user_id, day, quest
  )
  select user_id, day, first_q, first_word, last_q, last_word,
    case when found then case when reworded then 'retried' else 'direct' end
      when results = 0 then 'noResults' else 'notOpened' end as outcome
  from ended
)`;

/** 終わり方ごとの数。json_build_object に渡す */
const OUTCOME_COUNTS = sql.join(
  (['direct', 'retried', 'notOpened', 'noResults'] as const).map(
    (outcome) =>
      sql`${sql.raw(`'${outcome}'`)}, count(*) filter (where outcome = ${sql.raw(`'${outcome}'`)})`,
  ),
  sql`, `,
);

/** ノートを書き、公開した人。引き継いだノートでは、最初の持ち主 */
const NOTE_AUTHOR = sql`coalesce(n.original_owner_id, n.owner_id)`;

/** 人が、ノートを初めてほかの人に見せた日。「使った日」の published のもと */
const SHARED_DAYS = sql`select ${NOTE_AUTHOR}, ${siteDay(sql`first_shared_at`)}
  from notes n where first_shared_at is not null`;

/** 記事を開いた記録のうち、ほかの人のノートのもの。完全に消したノートは、だれのものか分からないので含める */
const OPENED_OTHERS = sql`usage_events e left join notes n on n.id = e.note_id
  where e.kind = 'note_open' and e.user_id is not null and ${NOTE_AUTHOR} is distinct from e.user_id`;

/**
 * 機能を使った記録。user_id と created_at を持つ。取り消したものと、削除したコメントは含めない。
 * タグは、タグを付けたノートの版を作った日を、今日のメモは、日付を指定してノートを作った日を、使った日とする
 */
const FEATURE_USES: Record<UsageFeature, SQL> = {
  like: sql`select user_id, created_at from likes
    union all select user_id, created_at from comment_likes`,
  bookmark: sql`select user_id, created_at from bookmarks`,
  comment: sql`select author_id, created_at from comments
    where author_type = 'human' and deleted_at is null`,
  follow: sql`select user_id, created_at from tag_follows where not muted
    union all select user_id, created_at from author_follows where not muted`,
  attachment: sql`select uploader_id, created_at from attachments`,
  tag: sql`select author_id, created_at from note_revisions
    where author_type = 'human' and tags <> '{}'`,
  daily_note: sql`select ${NOTE_AUTHOR}, created_at from notes n
    where created_by_type = 'human' and created_as_daily_note`,
  ai: sql`select author_id, created_at from note_revisions where author_type = 'agent'`,
};

/** 使ったとみなす記録。つまずきと公開の確認だけでは、使ったことにしない */
const USING = sql`kind in ('visit', 'search', 'search_open', 'note_open')`;

const minutes = (n: number) => sql`${n} * interval '1 minute'`;

/**
 * range にこのサービスを開いたことのうち、数えるもの（VISIT_GAP_MINUTES・VISIT_SETTLE_MINUTES）。1 回 1 行で、user_id・day・source を持つ。
 * 日をまたいで使い続けた分を見分けられるよう、前の日の記録から見る
 */
const visits = ({ from, to }: DayRange) => sql`(
  select user_id, day, source from (
    select user_id, day, kind, detail ->> 'from' as source,
      created_at - lag(created_at) over (partition by user_id, kind order by created_at, id)
        <= ${minutes(VISIT_GAP_MINUTES)} as reopened,
      count(*) over (partition by user_id order by created_at
        range between ${minutes(VISIT_GAP_MINUTES)} preceding
          and ${minutes(VISIT_SETTLE_MINUTES)} preceding) > 0 as continued
    from usage_events
    where user_id is not null and channel = 'web' and ${USING}
      and day between ${from}::date - 1 and ${to}::date
  ) e
  where kind = 'visit' and day >= ${from}::date
    and (source <> 'direct' or (reopened is not true and not continued))
)`;

/** 「使った日」の、きっかけごとに開いた回数の列 */
const VISIT_COLUMNS: Record<VisitSource, SQL> = {
  direct: sql`direct_visits`,
  mail: sql`mail_visits`,
  link: sql`link_visits`,
};

/** きっかけごとに開いた回数の合計を、きっかけの名前の列で返す */
const VISIT_SUMS = sql.join(
  VISIT_SOURCES.map((from) => sql`sum(${VISIT_COLUMNS[from]})::int as ${sql.identifier(from)}`),
  sql`, `,
);

/** 公開中の公開ノート（記事の統計で数えるもの） */
const PUBLISHED_NOTES = sql`select id, ${NOTE_AUTHOR} as author_id, published_revision_id from notes n
  where visibility = 'public' and published_revision_id is not null and deleted_at is null`;

/**
 * range に公開の確認を初めて開いた、まだ公開していなかったノート。1 つ 1 行で、day（確認を開いた日）と outcome（進み方）を持つ。
 * 期間より前に初めて開いたノートを除けるよう、確認は期間の始まりで絞らない。開いた回数は、公開するまでを数える
 */
const checkedNotes = (range: DayRange) => sql`(
  with opened as (
    select note_id, created_at as at from usage_events
    where kind = 'publish_check' and day <= ${range.to}::date + ${NOTE_FOLLOW_DAYS}::int
  ),
  checked as (
    select note_id, min(at) as at from opened
    group by note_id having ${duringDays(range)(sql`min(at)`)}
  ),
  followed as (
    select k.note_id, k.at, min(c.at) as published_at
    from checked k left join note_changes c on c.note_id = k.note_id and c.kind = 'publish'
      and c.at < k.at + ${NOTE_FOLLOW_DAYS} * interval '1 day'
    group by k.note_id, k.at
    -- 確認より前に公開していれば、公開し直しの確認
    having min(c.at) is null or min(c.at) >= k.at
  )
  select ${siteDay(sql`f.at`)} as day,
    case when f.published_at is null then 'unpublished'
      when count(o.at) = 1 then 'direct' else 'reopened' end as outcome
  from followed f left join opened o on o.note_id = f.note_id and o.at <= f.published_at
  group by f.note_id, f.at, f.published_at
)`;

/** range に初めてほかの人に見せた、いまも公開でゴミ箱にないノート。at は見せた日時、day はその日 */
const sharedNotes = (range: DayRange) => sql`(
  select id as note_id, ${NOTE_AUTHOR} as author_id, first_shared_at as at,
    ${siteDay(sql`first_shared_at`)} as day
  from notes n where visibility = 'public' and deleted_at is null
    and ${duringDays(range)(sql`first_shared_at`)}
)`;

/** sharedNotes の p を、公開した日から NOTE_FOLLOW_DAYS 日のうちに読んだ人の数 */
const READERS_FOLLOWED = sql`(select coalesce(sum(s.first_readers), 0) from note_daily_stats s
  where s.note_id = p.note_id and s.day between p.day and p.day + ${NOTE_FOLLOW_DAYS - 1}::int)::int`;

/** 指標ごとの、期間・数・割る数（なければ 0）の行。periodOf は、日を含む期間の最初の日 */
const TALLIED: Record<TallyMetric, (periodOf: (day: SQL) => SQL, range: DayRange) => SQL> = {
  readers: (periodOf, { from, to }) => sql`
    select period, count(*), 0 from (
      select distinct user_id, ${periodOf(sql`day`)} as period from user_active_days
      where day between ${from} and ${to} and reads > 0
    ) r group by period`,
  published_notes: (periodOf, { from, to }) => sql`
    select ${periodOf(sql`day`)}, sum(published), 0 from user_active_days
    where day between ${from} and ${to} and published > 0 group by 1`,
  likes: (periodOf, range) => sql`
    select ${periodOf(siteDay(sql`l.created_at`))}, count(*), 0
    from likes l join (${PUBLISHED_NOTES}) p on p.id = l.note_id
    where l.user_id <> p.author_id and ${duringDays(range)(sql`l.created_at`)} group by 1`,
  viewing_time: (periodOf, { from, to }) => sql`
    select ${periodOf(sql`e.day`)}, sum(coalesce(e.seconds, 0)), count(*)
    from ${OPENED_OTHERS} and e.day between ${from} and ${to} group by 1`,
  publish_checks: (periodOf, range) => sql`
    select ${periodOf(sql`day`)}, count(*) filter (where outcome <> 'unpublished'), count(*)
    from ${checkedNotes(range)} checked group by 1`,
  well_read_notes: (periodOf, range) => sql`
    select ${periodOf(sql`day`)}, count(*) filter (where readers >= ${WELL_READ_BY}), count(*)
    from (select p.day, ${READERS_FOLLOWED} as readers from ${sharedNotes(range)} p) n group by 1`,
};

/**
 * 利用の統計。書くのは user_active_days だけ。計測のモジュールは使った人を数えるために、ほかのモジュールの表も読む
 */
export class PostgresUsageStatsRepository implements UsageStatsRepository {
  constructor(private readonly db: Db) {}

  async rollup({ from, to }: DayRange): Promise<void> {
    const during = duringDays({ from, to });
    /** 日時の列を持つ表から、したことを 1 件 1 行にする */
    const acted = (table: string, user: string, at = sql`created_at`) =>
      sql`select ${sql.raw(user)}, ${siteDay(at)}, 0, 0, 0, 0, null from ${sql.raw(table)} where ${during(at)}`;
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`delete from user_active_days where day between ${from} and ${to}`);
      await tx.execute(sql`
        insert into user_active_days (user_id, day, reads, published, quests, found,
          direct_visits, mail_visits, link_visits)
        select user_id, day, sum(reads), sum(published), sum(quests), sum(found),
          count(*) filter (where visited = 'direct'), count(*) filter (where visited = 'mail'),
          count(*) filter (where visited = 'link')
        from (
          select viewer_id as user_id, day, (channel = 'web')::int as reads, 0 as published,
            0 as quests, 0 as found, null as visited
          from note_views where day between ${from} and ${to}
          union all
          select user_id, day, 0, 0, 0, 0, null from usage_events
          where day between ${from} and ${to} and user_id is not null and ${USING}
          union all
          select user_id, day, 0, 0, 1, (outcome in ('direct', 'retried'))::int, null
          from ${quests({ from, to })} q
          union all
          select user_id, day, 0, 0, 0, 0, source from ${visits({ from, to })} v
          union all ${acted('note_revisions', 'author_id')}
          union all ${acted('likes', 'user_id')}
          union all ${acted('comment_likes', 'user_id')}
          union all ${acted('bookmarks', 'user_id')}
          union all ${acted('comments', 'author_id')}
          union all
          -- あとで非公開にしても、見せた日の数は変えない（集計し直すのは直近の日だけなので、変えると作り直した日で数が違う）
          select ${NOTE_AUTHOR}, ${siteDay(sql`first_shared_at`)}, 0, 1, 0, 0, null
          from notes n where ${during(sql`first_shared_at`)}
        ) acts
        group by user_id, day
        on conflict (user_id, day) do update
          set reads = excluded.reads, published = excluded.published,
            quests = excluded.quests, found = excluded.found,
            direct_visits = excluded.direct_visits, mail_visits = excluded.mail_visits,
            link_visits = excluded.link_visits`);
    });
  }

  async deleteActiveDaysBefore(day: string): Promise<number> {
    const { count } = await this.db.delete(userActiveDays).where(lt(userActiveDays.day, day));
    return count;
  }

  async activeRange(): Promise<DayRange | null> {
    const day = { day: userActiveDays.day };
    const [first] = await this.db
      .select(day)
      .from(userActiveDays)
      .orderBy(asc(userActiveDays.day))
      .limit(1);
    const [last] = await this.db
      .select(day)
      .from(userActiveDays)
      .orderBy(desc(userActiveDays.day))
      .limit(1);
    return first && last ? { from: first.day, to: last.day } : null;
  }

  async firstEventDay(): Promise<string | null> {
    const [first] = await this.db
      .select({ day: usageEvents.day })
      .from(usageEvents)
      .orderBy(asc(usageEvents.day))
      .limit(1);
    return first?.day ?? null;
  }

  async firstSharedDay(): Promise<string | null> {
    const [first] = await this.db.execute<{ day: string | null }>(
      sql`select ${siteDay(sql`min(first_shared_at)`)}::text as day from notes`,
    );
    return first?.day ?? null;
  }

  async activeUsers(unit: UsageUnit, range: DayRange) {
    // 「使った日」の記録が始まるより前に登録した人は、そのときに使っている（古い「使った日」は、保存期間を過ぎると消える）
    const registered = sql`select id, ${siteDay(sql`created_at`)} from users
      where ${siteDay(sql`created_at`)} < (select min(day) from user_active_days)`;
    return this.countPeople(unit, range, sql`true`, registered);
  }

  async publishers(unit: UsageUnit, range: DayRange) {
    return this.countPeople(unit, range, sql`published > 0`, SHARED_DAYS);
  }

  /**
   * 「使った日」のうち counted に当てはまる日だけを使った日とみなして、期間ごとの人数を数える。
   * known（人と日の組）は、「使った日」に残っていなくても分かる、前に使った日。初めての人を見分けるのにだけ使う
   */
  private async countPeople(
    unit: UsageUnit,
    range: DayRange,
    counted: SQL,
    known: SQL,
  ): Promise<Map<string, ActiveUserCounts>> {
    // 範囲の中では 1 つ前に使った期間を並べて見つけ、人ごとに最初の期間だけ、範囲より前を索引で引く。
    // known は範囲で切らない。保存期間が範囲の途中から始まると、消えた日が範囲の中にもあるため
    const rows = await this.db.execute<{ period: string } & Record<keyof ActiveUserCounts, number>>(
      sql`
        with used as (
          select user_id, ${periodOf(unit, sql`day`)} as period
          from user_active_days where day between ${range.from} and ${range.to} and ${counted}
          group by 1, 2
        ),
        ordered as (
          select user_id, period, lag(period) over (partition by user_id order by period) as previous
          from used
        ),
        known as (
          select k.user_id, max(k.day) as day
          from (${known}) k(user_id, day) join ordered using (user_id)
          where previous is null and k.day < period group by k.user_id
        ),
        resolved as (
          select period, coalesce(previous, ${periodOf(
            unit,
            sql`greatest(known.day, (
              select max(e.day) from user_active_days e
              where e.user_id = ordered.user_id and e.day < ${range.from} and ${counted}
            ))`,
          )}) as previous
          from ordered left join known using (user_id)
        )
        select period::text,
          (count(*) filter (where previous = period - ${LENGTH[unit]}))::int as continuing,
          (count(*) filter (where previous < period - ${LENGTH[unit]}))::int as returning,
          (count(*) filter (where previous is null))::int as first
        from resolved group by period`,
    );
    return new Map(rows.map(({ period, ...counts }) => [period, { ...counts }]));
  }

  async overlaps(days: string[]): Promise<Map<string, UsageOverlap>> {
    if (days.length === 0) return new Map();
    // 人ごとに 1 行にまとめてから数える（重なりを除く数え方だと、人が多いときに並べ替えで遅くなる）。使った週は 1 週を 1 ビットにする
    const rows = await this.db.execute<{ day: string } & Record<keyof UsageOverlap, number>>(sql`
      with people as (
        select e.day, a.user_id,
          bit_or(1 << ((e.day - a.day) / 7)) as weeks,
          count(*) filter (where extract(isodow from a.day) <= 5) as weekdays
        from (values ${sql.join(
          days.map((day) => sql`(${day}::date)`),
          sql`, `,
        )}) e(day)
        join user_active_days a on a.day between e.day - ${RECENT_DAYS - 1}::int and e.day
        group by e.day, a.user_id
      )
      select day::text,
        count(*)::int as "users",
        sum(bit_count(weeks::bit(8)))::int as "userWeeks",
        (count(*) filter (where weekdays > 0))::int as "weekdayUsers",
        sum(weekdays)::int as "weekdayUserDays"
      from people group by day`);
    return new Map(rows.map(({ day, ...overlap }) => [day, { ...overlap }]));
  }

  async questCounts(unit: UsageUnit, range: DayRange) {
    const rows = await this.db.execute<{ period: string; quests: number; found: number }>(sql`
      select ${periodOf(unit, sql`day`)}::text as period,
        sum(quests)::int as quests, sum(found)::int as found
      from user_active_days where day between ${range.from} and ${range.to}
      group by 1`);
    return new Map(rows.map(({ period, quests, found }) => [period, { quests, found }]));
  }

  async totals(range: DayRange) {
    return this.db
      .select({
        userId: userActiveDays.userId,
        days: count(),
        reads: sql<number>`sum(${userActiveDays.reads})::int`,
        published: sql<number>`sum(${userActiveDays.published})::int`,
        quests: sql<number>`sum(${userActiveDays.quests})::int`,
        found: sql<number>`sum(${userActiveDays.found})::int`,
      })
      .from(userActiveDays)
      .where(within(userActiveDays.day, range))
      .groupBy(userActiveDays.userId);
  }

  async actors({ from, to }: DayRange) {
    const day = siteDay(sql`created_at`);
    const uses = (['like', 'comment', 'bookmark'] as const).map(
      (act) =>
        sql`select ${act}, user_id, ${day} from (${FEATURE_USES[act]}) u(user_id, created_at)`,
    );
    const rows = await this.db.execute<{ userId: string; act: PersonAct; during: boolean }>(sql`
      select act, user_id as "userId", bool_or(day >= ${from}) as during from (
        select 'read', user_id, day from user_active_days where reads > 0
        -- 期間の中は、上の数字と同じ「使った日」で数える。期間か記録の始まりより前は、ノートに残っている
        union all select 'publish', user_id, day from user_active_days where published > 0
        union all select 'publish', s.* from (${SHARED_DAYS}) s(user_id, day) where s.day < ${from}
          or s.day < (select min(day) from user_active_days)
        union all ${sql.join(uses, sql` union all `)}
      ) a(act, user_id, day)
      where day <= ${to} group by act, user_id`);
    return rows.map((row) => ({ ...row }));
  }

  async visitors(range: DayRange) {
    const rows = await this.db.execute<{ userId: string } & Record<VisitSource, number>>(sql`
      select user_id as "userId", ${VISIT_SUMS} from user_active_days
      where day between ${range.from} and ${range.to}
        and direct_visits + mail_visits + link_visits > 0
      group by user_id`);
    return rows.map((row) => ({ ...row }));
  }

  async visitCounts(unit: UsageUnit, range: DayRange) {
    const rows = await this.db.execute<{ period: string } & Record<VisitSource, number>>(sql`
      select ${periodOf(unit, sql`day`)}::text as period, ${VISIT_SUMS}
      from user_active_days where day between ${range.from} and ${range.to}
      group by 1`);
    return new Map(rows.map(({ period, ...counts }) => [period, { ...counts }]));
  }

  async firstVisitDay(): Promise<string | null> {
    const [first] = await this.db.execute<{ day: string | null }>(sql`
      select min(day)::text as day from user_active_days
      where direct_visits + mail_visits + link_visits > 0`);
    return first?.day ?? null;
  }

  async searches(range: DayRange, limit: number): Promise<SearchSummary> {
    // 探しものをまとめるのが重いので、1 回だけまとめて、そこから 3 つを数える
    const [found] = await this.db.execute<{ [K in keyof SearchSummary]: SearchSummary[K] }>(sql`
      with q as materialized (select * from ${quests(range)} made),
      words as (
        select mode() within group (order by last_q) as q,
          json_build_object(${OUTCOME_COUNTS}) as quests,
          count(distinct user_id) as people,
          count(distinct user_id) filter (where outcome in ('notOpened', 'noResults'))
            as "unfoundPeople",
          row_number() over (order by
            count(*) filter (where outcome in ('notOpened', 'noResults')) desc, count(*) desc,
            last_word) as rank
        from q where last_q is not null group by last_word
      ),
      retried as (
        select mode() within group (order by first_q) as first,
          mode() within group (order by last_q) as found,
          count(*) as count, count(distinct user_id) as people,
          row_number() over (order by count(distinct user_id) desc, count(*) desc,
            first_word, last_word) as rank
        from q where outcome = 'retried' and first_word <> last_word
        group by first_word, last_word
      )
      select
        (select json_build_object(${OUTCOME_COUNTS}) from q) as quests,
        (select json_build_object('total', count(*), 'items', coalesce(json_agg(
          json_build_object('q', q, 'quests', quests, 'people', people,
            'unfoundPeople', "unfoundPeople") order by rank
        ) filter (where rank <= ${limit}), '[]')) from words) as words,
        (select json_build_object('total', count(*), 'items', coalesce(json_agg(
          json_build_object('first', first, 'found', found, 'count', count, 'people', people)
          order by rank
        ) filter (where rank <= ${limit}), '[]')) from retried) as retried`);
    if (found === undefined) throw new Error('探しものの集計が 1 行も返らなかった');
    return { ...found };
  }

  async viewingSeconds(range: DayRange) {
    const rows = await this.db.execute<{ seconds: number; count: number }>(sql`
      select coalesce(e.seconds, 0) as seconds, count(*)::int as count
      from ${OPENED_OTHERS} and e.day between ${range.from} and ${range.to}
      group by 1`);
    return rows.map((row) => ({ ...row }));
  }

  async entrances(range: DayRange) {
    const rows = await this.db.execute<{ userId: string; from: UsageEntrance; count: number }>(sql`
      select e.user_id as "userId", e.detail ->> 'from' as "from", count(*)::int as count
      from ${OPENED_OTHERS} and e.day between ${range.from} and ${range.to}
      group by 1, 2`);
    return rows.map((row) => ({ ...row }));
  }

  async stumbles(range: DayRange) {
    const operation = sql<string | null>`${usageEvents.detail} ->> 'operation'`;
    const code = sql<string>`${usageEvents.detail} ->> 'code'`;
    return this.db
      .select({ userId: usageEvents.userId, operation, code, count: count() })
      .from(usageEvents)
      .where(and(within(usageEvents.day, range), eq(usageEvents.kind, 'stumble')))
      .groupBy(usageEvents.userId, operation, code);
  }

  async featureDays(range: DayRange, features: readonly UsageFeature[]) {
    const uses = features.map(
      (feature) => sql`select ${feature} as feature, user_id, created_at
        from (${FEATURE_USES[feature]}) u(user_id, created_at)
        where ${duringDays(range)(sql`created_at`)}`,
    );
    const rows = await this.db.execute<{ userId: string; feature: UsageFeature; days: number }>(sql`
      select user_id as "userId", feature, count(distinct ${siteDay(sql`created_at`)})::int as days
      from (${sql.join(uses, sql` union all `)}) uses
      group by 1, 2`);
    return rows.map((row) => ({ ...row }));
  }

  async publishChecks(range: DayRange): Promise<Record<PublishCheckOutcome, number>> {
    const [found] = await this.db.execute<Record<PublishCheckOutcome, number>>(sql`
      select
        (count(*) filter (where outcome = 'direct'))::int as direct,
        (count(*) filter (where outcome = 'reopened'))::int as reopened,
        (count(*) filter (where outcome = 'unpublished'))::int as unpublished
      from ${checkedNotes(range)} checked`);
    if (found === undefined) throw new Error('公開の確認の集計が 1 行も返らなかった');
    return { ...found };
  }

  async publishedNotes(range: DayRange): Promise<NoteReception[]> {
    const rows = await this.db.execute<{ readers: number; reactedAfterDays: number | null }>(sql`
      select ${READERS_FOLLOWED} as readers,
        floor(extract(epoch from (
          select min(r.created_at) from (
            select user_id, created_at from likes where note_id = p.note_id
            union all select author_id, created_at from comments where note_id = p.note_id
          ) r where r.user_id <> p.author_id and r.created_at >= p.at
        ) - p.at) / 86400)::int as "reactedAfterDays"
      from ${sharedNotes(range)} p`);
    return rows.map((row) => ({ ...row }));
  }

  async tally(metric: TallyMetric, unit: UsageUnit, range: DayRange) {
    const rows = await this.db.execute<{ period: string; count: number; of: number }>(sql`
      select period::text, count::int, "of"::int from (${TALLIED[metric](
        (day) => periodOf(unit, day),
        range,
      )}) t(period, count, "of")`);
    return new Map(rows.map(({ period, ...counts }) => [period, { ...counts }]));
  }

  async stumbled(unit: UsageUnit, range: DayRange) {
    const rows = await this.db.execute<{
      period: string;
      userId: string;
      operation: string | null;
      code: string;
    }>(sql`
      select distinct ${periodOf(unit, sql`day`)}::text as period, user_id as "userId",
        detail ->> 'operation' as operation, detail ->> 'code' as code
      from usage_events
      where kind = 'stumble' and user_id is not null and day between ${range.from} and ${range.to}`);
    return rows.map((row) => ({ ...row }));
  }

  async registrations(): Promise<Registration[]> {
    return this.db
      .select({
        userId: users.id,
        day: sql<string>`${siteDay(sql`${users.createdAt}`)}::text`,
        disabled: sql<boolean>`${users.status} = 'disabled'`,
      })
      .from(users)
      .where(ne(users.status, 'pending'));
  }

  async activeDays(userIds: string[], since: string): Promise<ActiveDay[]> {
    if (userIds.length === 0) return [];
    const { userId, day, reads, published, quests, found } = userActiveDays;
    return this.db
      .select({ userId, day, reads, published, quests, found })
      .from(userActiveDays)
      .where(and(inArray(userId, userIds), gte(day, since)));
  }

  async content(range: DayRange, limit: number): Promise<ContentSummary> {
    const average = sql`sum(seconds)::float8 / nullif(sum(openings), 0)`;
    const [found] = await this.db.execute<{ [K in keyof ContentSummary]: ContentSummary[K] }>(sql`
      with opened as (
        select e.note_id, count(*) as openings, sum(e.seconds) as seconds
        from ${OPENED_OTHERS} and e.day between ${range.from} and ${range.to}
        group by e.note_id
      ),
      liked as (
        select note_id, user_id from likes where ${duringDays(range)(sql`created_at`)}
      ),
      counted as materialized (
        select p.id, p.author_id, p.published_revision_id,
          coalesce(r.reads, 0) as reads, coalesce(l.likes, 0) as likes, o.openings, o.seconds
        from (${PUBLISHED_NOTES}) p
        left join (
          select note_id, sum(first_readers) as reads from note_daily_stats
          where day between ${range.from} and ${range.to} group by note_id
        ) r on r.note_id = p.id
        left join (
          select n.id, count(*) as likes from liked join notes n on n.id = liked.note_id
          where liked.user_id <> ${NOTE_AUTHOR} group by n.id
        ) l on l.id = p.id
        left join opened o on o.note_id = p.id
      ),
      tagged as (
        select t.key, sum(c.reads) as reads, count(*) as notes,
          count(distinct c.author_id) as writers, ${average} as "averageSeconds",
          row_number() over (order by sum(c.reads) desc, t.key collate "C") as rank
        from counted c join note_tags nt on nt.note_id = c.id join tags t on t.id = nt.tag_id
        group by t.id
      ),
      ranked as (
        select *, row_number() over (order by reads desc, id) as rank from counted where reads > 0
      )
      select
        (select count(*)::int from counted) as published,
        (select count(*)::int from ranked) as "readNotes",
        (select coalesce(sum(reads), 0)::int from counted) as reads,
        (select coalesce(sum(likes), 0)::int from counted) as likes,
        (select ${average} from counted) as "averageSeconds",
        (select json_build_object('total', count(*), 'items', coalesce(json_agg(
          json_build_object('key', key, 'reads', reads, 'notes', notes, 'writers', writers,
            'averageSeconds', "averageSeconds") order by rank
        ) filter (where rank <= ${limit}), '[]')) from tagged) as tags,
        json_build_object('total', (select count(*) from ranked), 'items', (
          select coalesce(json_agg(json_build_object('id', k.id, 'title', v.title, 'reads', k.reads,
            'likes', k.likes, 'averageSeconds', k.seconds::float8 / k.openings,
            'characters', char_length(v.body)) order by k.rank), '[]')
          from ranked k join note_revisions v on v.id = k.published_revision_id
          where k.rank <= ${limit}
        )) as notes`);
    if (found === undefined) throw new Error('記事の集計が 1 行も返らなかった');
    return { ...found };
  }

  async readCounts(unit: UsageUnit, range: DayRange): Promise<Map<string, ReadCounts>> {
    const rows = await this.db.execute<{
      period: string;
      reads: number;
      notes: number;
      tags: ReadCounts['tags'];
    }>(sql`
      with read as (
        select ${periodOf(unit, sql`s.day`)} as period, s.note_id, sum(s.first_readers) as reads
        from note_daily_stats s join (${PUBLISHED_NOTES}) p on p.id = s.note_id
        where s.day between ${range.from} and ${range.to} and s.first_readers > 0
        group by 1, 2
      ),
      tagged as (
        select r.period, t.key, sum(r.reads) as reads
        from read r join note_tags nt on nt.note_id = r.note_id join tags t on t.id = nt.tag_id
        group by r.period, t.id
      )
      select r.period::text, r.reads::int, r.notes::int, coalesce(t.tags, '[]') as tags
      from (select period, sum(reads) as reads, count(*) as notes from read group by period) r
      left join (
        select period, json_agg(json_build_object('key', key, 'reads', reads)) as tags
        from tagged group by period
      ) t on t.period = r.period`);
    return new Map(rows.map(({ period, ...counts }) => [period, { ...counts }]));
  }

  async publishedMonths() {
    // 消したノートの分は「使った日」に、保存期間を過ぎた分はノートに残っている
    const rows = await this.db.execute<{ userId: string; month: string }>(sql`
      select user_id as "userId", ${periodOf('month', sql`day`)}::text as month
      from user_active_days where published > 0
      union
      select user_id, ${periodOf('month', sql`day`)}::text from (${SHARED_DAYS}) s(user_id, day)`);
    return rows.map((row) => ({ ...row }));
  }

  async activeMonths(userIds: string[], since: string) {
    if (userIds.length === 0) return [];
    return this.db
      .selectDistinct({
        userId: userActiveDays.userId,
        month: sql<string>`${periodOf('month', sql`${userActiveDays.day}`)}::text`,
      })
      .from(userActiveDays)
      .where(and(inArray(userActiveDays.userId, userIds), gte(userActiveDays.day, since)));
  }

  async firstReactions(userIds: string[]): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const owners = sql.join(
      userIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const rows = await this.db.execute<{ userId: string; day: string }>(sql`
      select ${NOTE_AUTHOR} as "userId", min(${siteDay(sql`r.created_at`)})::text as day
      from notes n
      join (
        select note_id, user_id, created_at from likes
        union all
        select note_id, author_id, created_at from comments
      ) r on r.note_id = n.id and r.user_id <> ${NOTE_AUTHOR}
      where ${NOTE_AUTHOR} in (${owners})
      group by 1`);
    return new Map(rows.map(({ userId, day }) => [userId, day]));
  }
}

const within = (
  day: typeof userActiveDays.day | typeof usageEvents.day,
  { from, to }: DayRange,
): SQL => sql`${day} between ${from} and ${to}`;
