import {
  type Clock,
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

/** 記録したイベントと、配信の状態 */
interface Entry {
  id: string;
  event: DomainEvent;
  recordedAt: Date;
  /** 配り終えた時刻。まだなら null */
  deliveredAt: Date | null;
  /** 続けて失敗しているときの記録。nextAttemptAt が null なら隔離している */
  failure: Pick<FailedDelivery, 'attempts' | 'reason' | 'nextAttemptAt'> | null;
}

const isQuarantined = ({ failure }: Entry) => failure !== null && failure.nextAttemptAt === null;

/**
 * メモリーに持つアウトボックスの配信。テストや手元の試行で使う。
 * 記録したイベントの列（古い順。MemoryNoteRepository の events）を受け取り、イベントごとの配信の状態を覚える
 */
export class MemoryEventOutbox implements EventOutbox {
  private entries: Entry[] = [];
  /** log のうち、entries に取り込んだ数。配り終えたイベントは消すので、entries の数とは違う */
  private taken = 0;
  private delivering = false;

  /** log は記録した時刻を持たないので、log に足されたのに気づいた時刻（clock）を記録した時刻にする */
  constructor(
    private readonly log: readonly DomainEvent[],
    private readonly clock: Clock = { now: () => new Date() },
  ) {}

  async deliver(limit: number, now: Date, handle: EventHandler): Promise<DeliveryResult> {
    if (this.delivering) return { delivered: 0, failed: [] };
    this.delivering = true;
    try {
      const batch = this.due(now).slice(0, limit);
      /** この呼び出しで失敗したイベントの鍵 */
      const blocked = new Set<string>();
      const result: DeliveryResult = { delivered: 0, failed: [] };
      for (const entry of batch) {
        const { id, event } = entry;
        if (blocked.has(orderKeyOf(event))) continue;
        try {
          await handle(event);
          entry.deliveredAt = now;
          result.delivered++;
        } catch (error) {
          const attempts = (entry.failure?.attempts ?? 0) + 1;
          entry.failure = {
            attempts,
            reason: failureReason(error),
            nextAttemptAt: nextDeliveryAt(attempts, now),
          };
          blocked.add(orderKeyOf(event));
          result.failed.push({ id, event, ...entry.failure });
        }
      }
      return result;
    } finally {
      this.delivering = false;
    }
  }

  async status(limit: number): Promise<OutboxStatus> {
    const undelivered = this.undelivered();
    const pending = undelivered.filter((e) => !isQuarantined(e));
    const quarantined = undelivered.filter(isQuarantined);
    const retrying = pending.filter((e) => e.failure !== null);
    return {
      pending: pending.length,
      retrying: retrying.length,
      quarantined: quarantined.length,
      oldestPendingAt: pending[0]?.recordedAt ?? null,
      failed: [...quarantined, ...retrying]
        .flatMap(({ id, event, failure }) => (failure === null ? [] : [{ id, event, ...failure }]))
        .slice(0, limit),
    };
  }

  async oldestDueAt(now: Date): Promise<Date | null> {
    return this.due(now)[0]?.recordedAt ?? null;
  }

  async retry(id: string): Promise<boolean> {
    const entry = this.entries.find((e) => e.id === id);
    if (entry === undefined) return false;
    if (isQuarantined(entry)) entry.failure = null;
    return true;
  }

  async deleteDelivered(before: Date): Promise<number> {
    const kept = this.entries.filter((e) => e.deliveredAt === null || e.deliveredAt > before);
    const deleted = this.entries.length - kept.length;
    this.entries = kept;
    return deleted;
  }

  /** now に配るイベント。再試行を待っているイベントと同じ鍵のものは除く */
  private due(now: Date): Entry[] {
    const pending = this.undelivered().filter((e) => !isQuarantined(e));
    const waiting = new Set(
      pending.flatMap(({ event, failure }) =>
        (failure?.nextAttemptAt ?? now) > now ? [orderKeyOf(event)] : [],
      ),
    );
    return pending.filter((e) => !waiting.has(orderKeyOf(e.event)));
  }

  /** まだ配っていないイベント。log に足されたイベントを取り込んでから返す */
  private undelivered(): Entry[] {
    for (const event of this.log.slice(this.taken)) {
      this.taken++;
      this.entries.push({
        id: crypto.randomUUID(),
        event,
        recordedAt: this.clock.now(),
        deliveredAt: null,
        failure: null,
      });
    }
    return this.entries.filter((e) => e.deliveredAt === null);
  }
}
