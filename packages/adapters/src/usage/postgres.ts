import type { UsageEvent, UsageEventRepository } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, eq, lt, sql } from 'drizzle-orm';

const { usageEvents } = schema;

/** 利用の記録。計測のモジュールが持つテーブル（usage_events）だけを書く */
export class PostgresUsageEventRepository implements UsageEventRepository {
  constructor(private readonly db: Db) {}

  async record(event: UsageEvent): Promise<void> {
    await this.db
      .insert(usageEvents)
      .values(toRow(event))
      .onConflictDoUpdate({
        target: usageEvents.id,
        set: { seconds: sql`greatest(${usageEvents.seconds}, excluded.seconds)` },
        // 見ていた時間の送り直しだけを受け取る。ほかの人の記録や、ほかの種類の記録は変えない
        setWhere: and(
          eq(usageEvents.kind, 'note_open'),
          sql`excluded.kind = 'note_open'`,
          sql`${usageEvents.userId} = excluded.user_id`,
        ),
      });
  }

  async deleteBefore(day: string): Promise<number> {
    const { count } = await this.db.delete(usageEvents).where(lt(usageEvents.day, day));
    return count;
  }

  async eraseSearchWords(): Promise<number> {
    const { count } = await this.db
      .update(usageEvents)
      .set({ detail: sql`jsonb_set(${usageEvents.detail}, '{q}', 'null')` })
      .where(and(eq(usageEvents.kind, 'search'), sql`${usageEvents.detail}->>'q' is not null`));
    return count;
  }
}

/** 記録を行にする。集計で選ぶ項目は列に、残りは detail に置く */
function toRow(event: UsageEvent): typeof usageEvents.$inferInsert {
  const { id, userId, channel, day } = event;
  const base = { id, userId, channel, day, kind: event.kind };
  switch (event.kind) {
    case 'search': {
      const { q, place, results } = event;
      return { ...base, detail: { q, place, results } };
    }
    case 'search_open': {
      const { searchId, noteId, rank } = event;
      return { ...base, searchId, noteId, detail: { rank } };
    }
    case 'note_open': {
      const { noteId, seconds, from } = event;
      return { ...base, noteId, seconds, detail: { from } };
    }
    case 'visit':
      return { ...base, detail: { from: event.from } };
    case 'publish_check':
      return { ...base, noteId: event.noteId, detail: {} };
    case 'stumble': {
      const { operation, code } = event;
      return { ...base, detail: { operation, code } };
    }
  }
}
