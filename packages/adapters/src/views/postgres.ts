import type {
  DailyViewTotals,
  DayPeriod,
  NoteRollup,
  NoteView,
  NoteViewRepository,
  PeriodViewTotals,
  ReadNote,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  and,
  between,
  countDistinct,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  sql,
} from 'drizzle-orm';

const { noteViews, noteDailyStats, noteReads, lastViewRollup } = schema;

/**
 * 選んだ閲覧の記録から数える列（日ごとの集計・ownerDailyTotals・periodTotals）。記録は経路ごとに閲覧者で 1 つなので、トークンでの取得はノート・閲覧者・日・経路の組で 1 回。
 * count は bigint なので int に戻す。insert … select の列の名前は note_daily_stats に合わせる
 */
const readersOfRows = sql<number>`(count(distinct ${noteViews.viewerId}) filter (where ${noteViews.channel} = 'web'))::int`;
/** その日に初めて画面で読んだ人の数。前の日までに記録がない人を数える。副問い合わせの外の行は、列の名前にテーブルの名前を付けて指す */
const firstReadersOfDay = sql<number>`(count(distinct ${noteViews.viewerId}) filter (where ${noteViews.channel} = 'web' and not exists (
  select 1 from ${noteViews} earlier
  where earlier.note_id = note_views.note_id and earlier.viewer_id = note_views.viewer_id
    and earlier.channel = 'web' and earlier.day < note_views.day
)))::int`;
/** その日に画面で読んだ回数。sum は bigint なので int に戻す */
const viewsOfDay = sql<number>`coalesce(sum(${noteViews.times}) filter (where ${noteViews.channel} = 'web'), 0)::int`;
const aiReferencesOfRows = sql<number>`(count(*) filter (where ${noteViews.channel} <> 'web'))::int`;

/** 持ち主が自分で読んだ記録を除く。持ち主の閲覧は記録しないが、引き継ぐ前に読んでいた人は、引き継ぐと自分のノートの読者になる */
const readByOthers = ne(noteViews.viewerId, noteViews.ownerId);

const inBatch = (userId: string, batchId: string) =>
  and(eq(noteReads.userId, userId), eq(noteReads.batchId, batchId));

/** 閲覧の記録と集計と既読。計測のモジュールが持つテーブル（note_views・note_daily_stats・last_view_rollup・note_reads）だけを読み書きする */
export class PostgresNoteViewRepository implements NoteViewRepository {
  constructor(private readonly db: Db) {}

  async record(view: NoteView): Promise<void> {
    const { noteId, ownerId, viewerId, day, channel } = view;
    const insert = this.db.insert(noteViews).values({
      noteId,
      ownerId,
      viewerId,
      day,
      channel,
      tokenId: view.channel === 'web' ? null : view.tokenId,
    });
    const target = [noteViews.noteId, noteViews.viewerId, noteViews.day, noteViews.channel];
    // API・MCP はその日の最初の記録だけを残す。更新の WHERE で除くと、更新しない行もロックする。
    if (channel !== 'web') {
      await insert.onConflictDoNothing({ target });
      return;
    }
    await insert.onConflictDoUpdate({ target, set: { times: sql`${noteViews.times} + 1` } });
  }

  async markRead(userId: string, noteId: string): Promise<void> {
    await this.db
      .insert(noteReads)
      .values({ userId, noteId })
      .onConflictDoUpdate({
        target: [noteReads.userId, noteReads.noteId],
        set: { batchId: null },
        setWhere: isNotNull(noteReads.batchId),
      });
  }

  async markAllRead(userId: string, noteIds: string[], batchId: string): Promise<number> {
    // 数が多くても 1 つの文で済むよう、配列で渡す
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`
        insert into ${noteReads} (user_id, note_id, batch_id)
        select ${userId}::uuid, id, ${batchId}::uuid from unnest(${sql.param(noteIds)}::uuid[]) as id
        on conflict do nothing`);
      // 既読にした行は終わるまでほかから変えられないので、数える前に画面で読まれても減らない
      return tx.$count(noteReads, inBatch(userId, batchId));
    });
  }

  async undoReadAll(userId: string, batchId: string): Promise<void> {
    await this.db.delete(noteReads).where(inBatch(userId, batchId));
  }

  async readNoteIds(userId: string): Promise<string[]> {
    const rows = await this.db
      .select({ noteId: noteReads.noteId })
      .from(noteReads)
      .where(eq(noteReads.userId, userId));
    return rows.map((row) => row.noteId);
  }

  async openedNoteIds(userId: string, noteIds: string[]): Promise<string[]> {
    const rows = await this.db
      .select({ noteId: noteReads.noteId })
      .from(noteReads)
      .where(
        and(
          eq(noteReads.userId, userId),
          inArray(noteReads.noteId, noteIds),
          isNull(noteReads.batchId),
        ),
      );
    return rows.map((row) => row.noteId);
  }

  async deleteBefore(day: string): Promise<number> {
    const { count } = await this.db.delete(noteViews).where(lt(noteViews.day, day));
    return count;
  }

  async removeAll(noteId: string): Promise<void> {
    // 完全削除のイベントは何度でも届くので、途中で止まっても次の配信で残りを消す
    await this.db.delete(noteViews).where(eq(noteViews.noteId, noteId));
    await this.db.delete(noteDailyStats).where(eq(noteDailyStats.noteId, noteId));
    await this.db.delete(noteReads).where(eq(noteReads.noteId, noteId));
  }

  async changeOwner(noteId: string, ownerId: string): Promise<void> {
    await this.db.update(noteViews).set({ ownerId }).where(eq(noteViews.noteId, noteId));
  }

  async rollup(days: string[], startedAt: Date): Promise<void> {
    if (days.length === 0) return;
    // 集計が失敗したときは時刻も巻き戻す。先に同じ 1 行を更新し、集計が重なっても古い結果で上書きしない。
    await this.db.transaction(async (tx) => {
      const saved = await tx
        .insert(lastViewRollup)
        .values({ startedAt })
        .onConflictDoUpdate({
          target: lastViewRollup.id,
          set: { startedAt },
          setWhere: lte(lastViewRollup.startedAt, startedAt),
        })
        .returning({ id: lastViewRollup.id });
      if (saved.length === 0) return;
      // その日の記録から数え直して上書きするので、何度集計し直しても同じになる。列の並びは note_daily_stats と同じにする
      await tx
        .insert(noteDailyStats)
        .select(
          tx
            .select({
              noteId: noteViews.noteId,
              day: noteViews.day,
              readers: readersOfRows.as(noteDailyStats.readers.name),
              aiReferences: aiReferencesOfRows.as(noteDailyStats.aiReferences.name),
              firstReaders: firstReadersOfDay.as(noteDailyStats.firstReaders.name),
              views: viewsOfDay.as(noteDailyStats.views.name),
            })
            .from(noteViews)
            .where(inArray(noteViews.day, days))
            .groupBy(noteViews.noteId, noteViews.day),
        )
        .onConflictDoUpdate({
          target: [noteDailyStats.noteId, noteDailyStats.day],
          set: {
            readers: sql`excluded.${sql.identifier(noteDailyStats.readers.name)}`,
            aiReferences: sql`excluded.${sql.identifier(noteDailyStats.aiReferences.name)}`,
            firstReaders: sql`excluded.${sql.identifier(noteDailyStats.firstReaders.name)}`,
            views: sql`excluded.${sql.identifier(noteDailyStats.views.name)}`,
          },
        });
    });
  }

  async ownerDailyTotals(ownerId: string, since: string): Promise<DailyViewTotals[]> {
    return this.db
      .select({
        day: noteViews.day,
        readers: readersOfRows,
        aiReferences: aiReferencesOfRows,
      })
      .from(noteViews)
      .where(and(eq(noteViews.ownerId, ownerId), gte(noteViews.day, since), readByOthers))
      .groupBy(noteViews.day);
  }

  async noteTotals(noteIds: string[], today: string): Promise<NoteRollup> {
    // ノートの行がなくても全体の行は残る。時刻と人数は同じ SQL で読み、集計の前後を混ぜない。
    const rows = await this.db
      .select({
        noteId: sql<string | null>`${noteDailyStats.noteId}`,
        rollupStartedAt: sql`(select ${lastViewRollup.startedAt} from ${lastViewRollup})`.mapWith(
          lastViewRollup.startedAt,
        ),
        readers: sql<number>`sum(${noteDailyStats.firstReaders})::int`,
        readersToday: sql<number>`coalesce(sum(${noteDailyStats.firstReaders}) filter (where ${noteDailyStats.day} = ${today}), 0)::int`,
        // sum は bigint なので int に戻す
        views: sql<number>`sum(${noteDailyStats.views})::int`,
        aiReferences: sql<number>`sum(${noteDailyStats.aiReferences})::int`,
      })
      .from(noteDailyStats)
      .where(inArray(noteDailyStats.noteId, noteIds))
      .groupBy(sql`grouping sets ((${noteDailyStats.noteId}), ())`);
    return {
      rollupStartedAt: rows[0]?.rollupStartedAt ?? null,
      totals: new Map(
        rows.flatMap(({ noteId, rollupStartedAt: _, ...totals }) =>
          noteId === null ? [] : [[noteId, totals] as const],
        ),
      ),
    };
  }

  async periodTotals(noteIds: string[], period: DayPeriod): Promise<PeriodViewTotals> {
    if (noteIds.length === 0) return { readers: 0, aiReferences: 0, readersByNote: new Map() };
    // ノートごとの行と、全体を合わせた行（ノートが null）を 1 回で数える。同じ人がいくつものノートを読むので、ノートごとの人数を足しても全体の人数にはならない
    const rows = await this.db
      .select({
        noteId: sql<string | null>`${noteViews.noteId}`,
        readers: readersOfRows,
        aiReferences: aiReferencesOfRows,
      })
      .from(noteViews)
      .where(
        and(
          inArray(noteViews.noteId, noteIds),
          between(noteViews.day, period.from, period.to),
          readByOthers,
        ),
      )
      .groupBy(sql`grouping sets ((${noteViews.noteId}), ())`);
    const total = rows.find(({ noteId }) => noteId === null);
    return {
      readers: total?.readers ?? 0,
      aiReferences: total?.aiReferences ?? 0,
      readersByNote: new Map(
        rows.flatMap(({ noteId, readers }) =>
          noteId === null || readers === 0 ? [] : [[noteId, readers] as const],
        ),
      ),
    };
  }

  async listReadNotes({ from, to }: DayPeriod): Promise<ReadNote[]> {
    return this.db
      .select({
        noteId: noteViews.noteId,
        ownerId: noteViews.ownerId,
        readers: countDistinct(noteViews.viewerId),
      })
      .from(noteViews)
      .where(and(eq(noteViews.channel, 'web'), between(noteViews.day, from, to), readByOthers))
      .groupBy(noteViews.noteId, noteViews.ownerId);
  }
}
