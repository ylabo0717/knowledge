import {
  type DeliveryResult,
  type DomainEvent,
  type EventHandler,
  type EventOutbox,
  type FailedDelivery,
  failureReason,
  nextDeliveryAt,
  type OutboxStatus,
  orderKeyOf,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  min,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { isUuid, uuidV7Ids } from '../ids/uuidv7.js';

const { outboxEvents } = schema;

/** イベントを outbox_events の行にする。種類は type の列に、残りは payload（JSON）に入れる */
export const outboxRow = (event: DomainEvent) => {
  const { type, ...payload } = event;
  return { id: uuidV7Ids.newId(), type, payload, orderKey: orderKeyOf(event) };
};

/** outbox_events の行をイベントに戻す。行は outboxRow が書いたものなので、形は確かめない */
const eventOf = (row: { type: string; payload: unknown }) =>
  ({ type: row.type, ...(row.payload as object) }) as DomainEvent;

const undispatched = isNull(outboxEvents.dispatchedAt);
const notQuarantined = isNull(outboxEvents.quarantinedAt);

/** now に配るイベント。再試行を待っているイベントと同じ鍵のものは除く */
const due = (db: Pick<Db, 'select'>, now: Date) => {
  // next_attempt_at は、再試行を待っているイベントだけが先の時刻を持つ（隔離したら空にする）
  const waitingKeys = db
    .select({ orderKey: outboxEvents.orderKey })
    .from(outboxEvents)
    .where(and(undispatched, gt(outboxEvents.nextAttemptAt, now)));
  return and(undispatched, notQuarantined, notInArray(outboxEvents.orderKey, waitingKeys));
};

/**
 * アウトボックスの配信。共通のテーブル outbox_events を読み、配信済みの日時と、失敗の回数・次に試す時刻・隔離を書く。
 * 配る間は 1 つのトランザクションでアドバイザリーロックを持ち、同時に配るのを 1 つに限る。
 * 接続が切れればロックもトランザクションも消えるので、止まった配信が残したものは次の配信の妨げにならない
 */
export class PostgresEventOutbox implements EventOutbox {
  constructor(private readonly db: Db) {}

  async deliver(limit: number, now: Date, handle: EventHandler): Promise<DeliveryResult> {
    return this.db.transaction(async (tx) => {
      const [lock] = await tx.execute<{ locked: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtext('outbox_events'), 0) as locked`,
      );
      if (!lock?.locked) return { delivered: 0, failed: [] };
      const rows = await tx
        .select()
        .from(outboxEvents)
        .where(due(tx, now))
        .orderBy(asc(outboxEvents.createdAt), asc(outboxEvents.id))
        .limit(limit);
      const done: string[] = [];
      const failed: FailedDelivery[] = [];
      const failedKeys = new Set<string>();
      for (const row of rows) {
        if (failedKeys.has(row.orderKey)) continue;
        const event = eventOf(row);
        try {
          await handle(event);
          done.push(row.id);
        } catch (error) {
          const attempts = row.attempts + 1;
          failedKeys.add(row.orderKey);
          failed.push({
            id: row.id,
            event,
            attempts,
            reason: failureReason(error),
            nextAttemptAt: nextDeliveryAt(attempts, now),
          });
        }
      }
      // 渡し終えたものだけを配信済みにする。配っている間に記録されたイベントは次の配信で渡す
      if (done.length > 0) {
        await tx
          .update(outboxEvents)
          .set({ dispatchedAt: now })
          .where(inArray(outboxEvents.id, done));
      }
      for (const { id, attempts, reason, nextAttemptAt } of failed) {
        await tx
          .update(outboxEvents)
          .set({
            attempts,
            lastError: reason,
            nextAttemptAt,
            quarantinedAt: nextAttemptAt === null ? now : null,
          })
          .where(eq(outboxEvents.id, id));
      }
      return { delivered: done.length, failed };
    });
  }

  async status(limit: number): Promise<OutboxStatus> {
    const retrying = and(notQuarantined, gt(outboxEvents.attempts, 0));
    const [counts] = await this.db
      .select({
        pending: sql<number>`count(*) filter (where ${notQuarantined})`.mapWith(Number),
        retrying: sql<number>`count(*) filter (where ${retrying})`.mapWith(Number),
        quarantined: count(outboxEvents.quarantinedAt),
        oldestPendingAt: min(
          sql`case when ${notQuarantined} then ${outboxEvents.createdAt} end`,
        ).mapWith(outboxEvents.createdAt),
      })
      .from(outboxEvents)
      .where(undispatched);
    const rows = await this.db
      .select()
      .from(outboxEvents)
      .where(and(undispatched, or(isNotNull(outboxEvents.quarantinedAt), retrying)))
      .orderBy(
        desc(isNotNull(outboxEvents.quarantinedAt)),
        asc(outboxEvents.createdAt),
        asc(outboxEvents.id),
      )
      .limit(limit);
    return {
      pending: counts?.pending ?? 0,
      retrying: counts?.retrying ?? 0,
      quarantined: counts?.quarantined ?? 0,
      oldestPendingAt: counts?.oldestPendingAt ?? null,
      failed: rows.map((row) => ({
        id: row.id,
        event: eventOf(row),
        attempts: row.attempts,
        reason: row.lastError ?? '',
        nextAttemptAt: row.nextAttemptAt,
      })),
    };
  }

  async oldestDueAt(now: Date): Promise<Date | null> {
    const [oldest] = await this.db
      .select({ at: min(outboxEvents.createdAt) })
      .from(outboxEvents)
      .where(due(this.db, now));
    return oldest?.at ?? null;
  }

  async retry(id: string): Promise<boolean> {
    if (!isUuid(id)) return false;
    const retried = await this.db
      .update(outboxEvents)
      .set({ attempts: 0, nextAttemptAt: null, lastError: null, quarantinedAt: null })
      .where(and(eq(outboxEvents.id, id), isNotNull(outboxEvents.quarantinedAt)))
      .returning({ id: outboxEvents.id });
    if (retried.length > 0) return true;
    const [existing] = await this.db
      .select({ id: outboxEvents.id })
      .from(outboxEvents)
      .where(eq(outboxEvents.id, id));
    return existing !== undefined;
  }

  async deleteDelivered(before: Date): Promise<number> {
    const deleted = await this.db
      .delete(outboxEvents)
      .where(lte(outboxEvents.dispatchedAt, before));
    return deleted.count;
  }
}
