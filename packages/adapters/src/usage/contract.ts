import type { UsageAction, UsageEvent, UsageEventRepository } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの。create はテストごとに呼び、記録のない状態で返す */
export interface UsageEventRepositoryFixture {
  repository: UsageEventRepository;
  /** 保存されている記録をすべて読む。接続口に読む口はまだないので、実装ごとに中身を直接読む */
  recorded(): Promise<UsageEvent[]>;
}

const byId = (a: UsageEvent, b: UsageEvent) => (a.id < b.id ? -1 : 1);

/**
 * 利用の記録の保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。
 */
export function describeUsageEventRepository(
  name: string,
  create: () => Promise<UsageEventRepositoryFixture>,
) {
  describe(`UsageEventRepository: ${name}`, () => {
    const id = () => crypto.randomUUID();
    const event = (action: UsageAction, userId: string | null = id()): UsageEvent => ({
      id: id(),
      userId,
      channel: 'web',
      day: '2026-11-28',
      ...action,
    });
    const opened = (seconds: number) =>
      event({ kind: 'note_open', noteId: id(), from: 'search', seconds });

    it('どの種類の行動も、渡したとおりに記録する', async () => {
      const f = await create();
      const events: UsageEvent[] = [
        event({ kind: 'search', q: '有給', place: 'page', results: 3 }),
        event({ kind: 'search', q: null, place: 'header', results: 0 }),
        {
          ...event({ kind: 'search', q: 'VPN', place: 'token', results: 1 }),
          channel: 'mcp',
        },
        event({ kind: 'search_open', searchId: id(), noteId: id(), rank: 2 }),
        event({ kind: 'search_open', searchId: id(), noteId: id(), rank: null }),
        opened(0),
        event({ kind: 'visit', from: 'mail' }),
        event({ kind: 'publish_check', noteId: id() }),
        event({ kind: 'stumble', operation: 'notes.publish', code: 'CONFLICT' }),
        event({ kind: 'stumble', operation: null, code: 'PAGE_ERROR' }, null),
      ];
      for (const e of events) await f.repository.record(e);
      expect((await f.recorded()).toSorted(byId)).toEqual(events.toSorted(byId));
    });

    it('見ていた時間を同じ ID で送り直すと、大きいほうの秒数にする。ほかの項目は最初の記録のまま', async () => {
      const f = await create();
      const first = opened(0);
      await f.repository.record(first);
      await f.repository.record({ ...first, seconds: 90, day: '2026-11-29' } as UsageEvent);
      await f.repository.record({ ...first, seconds: 40 } as UsageEvent);
      expect(await f.recorded()).toEqual([{ ...first, seconds: 90 }]);
    });

    it('ほかの人や、ほかの種類の行動が同じ ID で届いても、最初の記録を変えない', async () => {
      const f = await create();
      const first = opened(10);
      await f.repository.record(first);
      await f.repository.record({ ...first, userId: id(), seconds: 90 } as UsageEvent);
      await f.repository.record({
        ...event({ kind: 'publish_check', noteId: id() }, first.userId),
        id: first.id,
      });
      const search = event({ kind: 'search', q: '有給', place: 'page', results: 3 });
      await f.repository.record(search);
      await f.repository.record({ ...search, q: '別の言葉' } as UsageEvent);
      expect((await f.recorded()).toSorted(byId)).toEqual([first, search].toSorted(byId));
    });

    it('決めた日より前の記録だけを、種類を問わず消し、消した数を返す', async () => {
      const f = await create();
      const kept = opened(10);
      const old = [
        { ...opened(10), day: '2026-11-27' },
        {
          ...event({ kind: 'search', q: '有給', place: 'page', results: 3 }),
          day: '2025-11-28',
        },
      ];
      for (const e of [kept, ...old]) await f.repository.record(e);
      expect(await f.repository.deleteBefore('2026-11-28')).toBe(2);
      expect(await f.recorded()).toEqual([kept]);
      expect(await f.repository.deleteBefore('2026-11-28')).toBe(0);
    });

    it('残っている言葉だけを消し、検索したことと件数、ほかの記録は変えない', async () => {
      const f = await create();
      const search = event({ kind: 'search', q: '有給', place: 'page', results: 3 });
      const without = event({ kind: 'search', q: null, place: 'header', results: 0 });
      const open = opened(10);
      for (const e of [search, without, open]) await f.repository.record(e);
      expect(await f.repository.eraseSearchWords()).toBe(1);
      expect((await f.recorded()).toSorted(byId)).toEqual(
        [{ ...search, q: null }, without, open].toSorted(byId),
      );
      expect(await f.repository.eraseSearchWords()).toBe(0);
    });
  });
}
