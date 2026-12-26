import { isDeepStrictEqual } from 'node:util';
import type { DomainEvent, EventOutbox } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの。create はテストごとに呼び、まだ配っていないイベントがない状態で返す */
export interface EventOutboxFixture {
  outbox: EventOutbox;
  /** outbox と同じアウトボックスを、別の接続から使うもの。同時に配る場合を確かめるのに使う */
  concurrent: EventOutbox;
  /** イベントを at にアウトボックスに記録する。ノートの保存の口が更新と一緒に記録するのと同じ形で書く */
  record(events: DomainEvent[], at: Date): Promise<void>;
}

/**
 * アウトボックスの配信の接続口に共通のテスト。
 * どの実装も、このテストを通ること。
 */
export function describeEventOutbox(name: string, create: () => Promise<EventOutboxFixture>) {
  describe(`EventOutbox: ${name}`, () => {
    const now = new Date('2026-12-21T10:00:00.000+09:00');
    const minutesLater = (minutes: number) => new Date(now.getTime() + minutes * 60_000);

    const event = (feed: 'new' | null = null, noteId: string = crypto.randomUUID()) =>
      ({
        type: 'note.published',
        noteId,
        revisionId: crypto.randomUUID(),
        feed,
        authorType: 'human',
        firstPost: false,
        shared: true,
        at: now.toISOString(),
      }) satisfies DomainEvent;

    const trashed = (noteId: string): DomainEvent => ({ type: 'note.trashed', noteId });

    /** 受け取ったイベントを覚えておく handle。failing に入れたイベントを渡すと失敗する */
    const collector = (...failing: DomainEvent[]) => {
      const received: DomainEvent[] = [];
      return {
        received,
        handle: async (e: DomainEvent) => {
          received.push(e);
          if (failing.some((f) => isDeepStrictEqual(f, e))) {
            throw new TypeError('ノートの本文を含む失敗の文');
          }
        },
      };
    };

    /** now より前に、1 件ずつ 1 秒おきに記録する */
    const recordEach = async (f: EventOutboxFixture, events: DomainEvent[]) => {
      for (const [i, e] of events.entries()) {
        await f.record([e], new Date(now.getTime() - (events.length - i) * 1000));
      }
    };

    /** events だけを渡し続けて隔離されるまで失敗させ、最後の結果を返す */
    const quarantine = async (f: EventOutboxFixture, failing: DomainEvent) => {
      const c = collector(failing);
      let last = await f.outbox.deliver(10, now, c.handle);
      let at = last.failed[0]?.nextAttemptAt ?? null;
      while (at !== null) {
        last = await f.outbox.deliver(10, at, c.handle);
        at = last.failed[0]?.nextAttemptAt ?? null;
      }
      return last;
    };

    it('記録した順に、記録したとおりの中身で渡し、渡した数を返す。配り終えたら次は何も渡さない', async () => {
      const f = await create();
      const events = [event('new'), event(), event('new')];
      await recordEach(f, events);

      const c = collector();
      expect(await f.outbox.deliver(10, now, c.handle)).toEqual({ delivered: 3, failed: [] });
      expect(c.received).toEqual(events);

      const again = collector();
      expect(await f.outbox.deliver(10, now, again.handle)).toEqual({ delivered: 0, failed: [] });
      expect(again.received).toEqual([]);
    });

    it('同じトランザクションで記録したイベントも、すべて渡す', async () => {
      const f = await create();
      const events = [event(), event()];
      await f.record(events, now);

      const c = collector();
      expect(await f.outbox.deliver(10, now, c.handle)).toEqual({ delivered: 2, failed: [] });
      // 同じトランザクションで記録したイベントどうしの順は決めないので、順を問わずに比べる
      expect(c.received).toHaveLength(events.length);
      expect(c.received).toEqual(expect.arrayContaining(events));
    });

    it('limit 件まで渡し、残りは次の呼び出しで渡す', async () => {
      const f = await create();
      const events = [event(), event(), event()];
      await recordEach(f, events);

      const first = collector();
      expect(await f.outbox.deliver(2, now, first.handle)).toEqual({ delivered: 2, failed: [] });
      expect(first.received).toEqual(events.slice(0, 2));
      const rest = collector();
      expect(await f.outbox.deliver(2, now, rest.handle)).toEqual({ delivered: 1, failed: [] });
      expect(rest.received).toEqual(events.slice(2));
    });

    it('handle が失敗したイベントは渡し終えたことにせず、試行回数・失敗の分類・次に試す時刻を返す。ほかのイベントの配信は続ける', async () => {
      const f = await create();
      const [bad, good] = [event(), event()];
      await recordEach(f, [bad, good]);

      const c = collector(bad);
      expect(await f.outbox.deliver(10, now, c.handle)).toEqual({
        delivered: 1,
        failed: [
          {
            id: expect.any(String),
            event: bad,
            attempts: 1,
            // 失敗の文は、ノートの本文を含みうるので残さない
            reason: 'TypeError',
            nextAttemptAt: minutesLater(1),
          },
        ],
      });
      expect(c.received).toEqual([bad, good]);
    });

    it('同じノートの後ろのイベントは、失敗したイベントを追い越さない。待ち時間が過ぎたら、失敗したイベントから順に渡す', async () => {
      const f = await create();
      const published = event();
      const later = trashed(published.noteId);
      const other = event();
      await recordEach(f, [published, later, other]);

      const first = collector(published);
      expect((await f.outbox.deliver(10, now, first.handle)).delivered).toBe(1);
      expect(first.received).toEqual([published, other]);

      // 待っているあいだは、同じノートのイベントを渡さず、あとから記録したほかのノートのイベントは渡す
      const added = event();
      await f.record([added], now);
      const waiting = collector();
      const early = new Date(minutesLater(1).getTime() - 1);
      expect((await f.outbox.deliver(10, early, waiting.handle)).delivered).toBe(1);
      expect(waiting.received).toEqual([added]);

      const recovered = collector();
      expect(await f.outbox.deliver(10, minutesLater(1), recovered.handle)).toEqual({
        delivered: 2,
        failed: [],
      });
      expect(recovered.received).toEqual([published, later]);
    });

    it('待っているイベントが limit 件より多くても、後ろのほかのノートのイベントを渡す', async () => {
      const f = await create();
      const bad = [event(), event(), event()];
      const good = event();
      await recordEach(f, [...bad, good]);
      await f.outbox.deliver(3, now, collector(...bad).handle);

      const c = collector();
      expect((await f.outbox.deliver(3, now, c.handle)).delivered).toBe(1);
      expect(c.received).toEqual([good]);
    });

    it('失敗が 10 回続いたイベントは隔離してもう渡さず、同じノートの後ろのイベントは先へ進める', async () => {
      const f = await create();
      const bad = event();
      const later = trashed(bad.noteId);
      await recordEach(f, [bad, later]);

      expect(await quarantine(f, bad)).toEqual({
        delivered: 0,
        failed: [
          {
            id: expect.any(String),
            event: bad,
            attempts: 10,
            reason: 'TypeError',
            nextAttemptAt: null,
          },
        ],
      });
      const c = collector();
      expect((await f.outbox.deliver(10, minutesLater(24 * 60), c.handle)).delivered).toBe(1);
      expect(c.received).toEqual([later]);
    });

    it('status は、まだ配っていない・再試行を待っている・隔離したイベントの数と、配っていないイベントの最も古い記録の時刻と、失敗したイベント（隔離したものが先）を返す', async () => {
      const f = await create();
      expect(await f.outbox.status(10)).toEqual({
        pending: 0,
        retrying: 0,
        quarantined: 0,
        oldestPendingAt: null,
        failed: [],
      });

      const isolated = event();
      await f.record([isolated], minutesLater(-30));
      await quarantine(f, isolated);
      const retrying = event();
      await f.record([event()], minutesLater(-20));
      await f.record([retrying], minutesLater(-10));
      await f.outbox.deliver(10, now, collector(retrying).handle);
      await f.record([event()], minutesLater(-5));

      const status = await f.outbox.status(10);
      expect(status).toEqual({
        pending: 2,
        retrying: 1,
        quarantined: 1,
        // 隔離したイベントと配り終えたイベントは数えない
        oldestPendingAt: minutesLater(-10),
        failed: [
          expect.objectContaining({ event: isolated, attempts: 10, nextAttemptAt: null }),
          {
            id: expect.any(String),
            event: retrying,
            attempts: 1,
            reason: 'TypeError',
            nextAttemptAt: minutesLater(1),
          },
        ],
      });
      expect((await f.outbox.status(1)).failed).toEqual(status.failed.slice(0, 1));
    });

    it('oldestDueAt は、いま配るはずのイベントの最も古い記録の時刻を返す。再試行を待つイベントと同じノートの続き・隔離したイベントは数えない', async () => {
      const f = await create();
      expect(await f.outbox.oldestDueAt(now)).toBeNull();

      const isolated = event();
      await f.record([isolated], minutesLater(-40));
      await quarantine(f, isolated);
      const retrying = event();
      await f.record([retrying], minutesLater(-30));
      await f.outbox.deliver(10, now, collector(retrying).handle);
      await f.record([trashed(retrying.noteId)], minutesLater(-20));
      expect(await f.outbox.oldestDueAt(now)).toBeNull();

      await f.record([event()], minutesLater(-10));
      expect(await f.outbox.oldestDueAt(now)).toEqual(minutesLater(-10));
      // 待ち時間が過ぎれば、また配るはずのイベントになる
      expect(await f.outbox.oldestDueAt(minutesLater(1))).toEqual(minutesLater(-30));
    });

    it('retry は隔離したイベントを、失敗していないものとして次の配信に乗せる。何度呼んでも同じ', async () => {
      const f = await create();
      const bad = event();
      await recordEach(f, [bad]);
      const id = (await quarantine(f, bad)).failed[0]?.id ?? '';

      expect(await f.outbox.retry(id)).toBe(true);
      expect(await f.outbox.retry(id)).toBe(true);
      expect(await f.outbox.status(10)).toMatchObject({ pending: 1, quarantined: 0, failed: [] });

      // また失敗すれば、1 回目の失敗として数える
      const again = await f.outbox.deliver(10, now, collector(bad).handle);
      expect(again.failed).toMatchObject([{ id, attempts: 1, nextAttemptAt: minutesLater(1) }]);
      // 再試行を待っているイベントの待ち時間は変えない
      expect(await f.outbox.retry(id)).toBe(true);
      expect((await f.outbox.status(10)).failed).toMatchObject([{ id, attempts: 1 }]);

      const c = collector();
      expect((await f.outbox.deliver(10, minutesLater(1), c.handle)).delivered).toBe(1);
      expect(c.received).toEqual([bad]);
      // 配り終えたイベントは、もう配らない
      expect(await f.outbox.retry(id)).toBe(true);
      expect((await f.outbox.deliver(10, minutesLater(1), c.handle)).delivered).toBe(0);
    });

    it('retry は、ないイベントと形の違う ID なら false', async () => {
      const f = await create();
      expect(await f.outbox.retry(crypto.randomUUID())).toBe(false);
      expect(await f.outbox.retry('not-a-uuid')).toBe(false);
    });

    it('deleteDelivered は、before までに配り終えたイベントだけを消して数を返す。配っていないイベントは、どれだけ古くても残す', async () => {
      const f = await create();
      const [failing, isolated] = [event(), event()];
      await f.record([isolated], minutesLater(-60));
      const quarantined = await quarantine(f, isolated);
      const at = minutesLater(60 * 24);
      await f.record([event(), event()], minutesLater(-60));
      await f.outbox.deliver(10, at, collector().handle);
      await f.record([event(), failing], minutesLater(-60));
      const later = new Date(at.getTime() + 1);
      const retrying = await f.outbox.deliver(10, later, collector(failing).handle);
      const before = await f.outbox.status(10);
      expect(before.failed.map(({ id }) => id)).toEqual([
        quarantined.failed[0]?.id,
        retrying.failed[0]?.id,
      ]);

      expect(await f.outbox.deleteDelivered(new Date(at.getTime() - 1))).toBe(0);
      expect(await f.outbox.deleteDelivered(at)).toBe(2);
      expect(await f.outbox.deleteDelivered(at)).toBe(0);
      expect(await f.outbox.deleteDelivered(minutesLater(60 * 24 * 365))).toBe(1);
      expect(await f.outbox.status(10)).toEqual(before);
      // 消したあとも、残したイベントと、新しく記録したイベントを配る
      await f.record([event()], at);
      const c = collector();
      await f.outbox.deliver(10, minutesLater(60 * 24 * 365), c.handle);
      expect(c.received).toHaveLength(2);
      expect(c.received).toContainEqual(failing);
    });

    it('ほかの呼び出しが配っている途中なら、何も渡さずに 0 を返す。配っていた方はすべてを 1 度ずつ渡す', async () => {
      const f = await create();
      const events = [event(), event()];
      await recordEach(f, events);

      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started = () => {};
      const handling = new Promise<void>((resolve) => {
        started = resolve;
      });
      const first = collector();
      const delivering = f.outbox.deliver(10, now, async (e) => {
        started();
        await gate;
        await first.handle(e);
      });
      await handling;

      const second = collector();
      expect(await f.concurrent.deliver(10, now, second.handle)).toEqual({
        delivered: 0,
        failed: [],
      });
      expect(second.received).toEqual([]);

      release();
      expect(await delivering).toEqual({ delivered: 2, failed: [] });
      expect(first.received).toEqual(events);
      expect(await f.concurrent.deliver(10, now, second.handle)).toEqual({
        delivered: 0,
        failed: [],
      });
    });

    it('配っている途中に記録したイベントは配信済みにせず、次の呼び出しで渡す', async () => {
      const f = await create();
      const before = event();
      const during = event();
      await f.record([before], now);

      const first = collector();
      expect(
        await f.outbox.deliver(10, now, async (e) => {
          await f.record([during], now);
          await first.handle(e);
        }),
      ).toEqual({ delivered: 1, failed: [] });
      expect(first.received).toEqual([before]);

      const next = collector();
      expect(await f.outbox.deliver(10, now, next.handle)).toEqual({ delivered: 1, failed: [] });
      expect(next.received).toEqual([during]);
    });
  });
}
