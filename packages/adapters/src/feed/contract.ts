import type { FeedItem, FeedPage, FeedRepository, NewFeedItem } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの。create はテストごとに呼び、項目のない状態で返す */
export interface FeedRepositoryFixture {
  repository: FeedRepository;
}

/**
 * フィードの項目の保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。
 */
export function describeFeedRepository(name: string, create: () => Promise<FeedRepositoryFixture>) {
  describe(`FeedRepository: ${name}`, () => {
    const at = new Date('2026-11-26T10:00:00.123+09:00');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    const revisionId = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;

    const item = (n: number, over: Partial<NewFeedItem> = {}): NewFeedItem => ({
      revisionId: revisionId(n),
      noteId: crypto.randomUUID(),
      kind: 'new',
      authorType: 'human',
      firstPost: false,
      shared: true,
      at,
      ...over,
    });

    const addAll = async (f: FeedRepositoryFixture, items: NewFeedItem[]) => {
      for (const i of items) await f.repository.add(i);
    };

    /** 返した項目から届いた順の番号を除いたもの（足した中身と比べる） */
    const contents = (items: FeedItem[]): NewFeedItem[] =>
      items.map(({ seq: _seq, ...rest }) => rest);
    const seqs = (page: FeedPage) => page.items.map((i) => i.seq);

    it('項目がなければ空で、続きもない', async () => {
      const f = await create();
      expect(await f.repository.list({ limit: 10 })).toEqual({ items: [], next: null });
    });

    it('足した項目を、足したとおりの中身で、届いた新しい順（あとから足したものが先）に返す。番号はあとから足したものほど大きい', async () => {
      const f = await create();
      const first = item(3, { at: minutes(-10), kind: 'update', authorType: 'agent' });
      const second = item(1, { at: minutes(5), firstPost: true });
      const third = item(2);
      await addAll(f, [first, second, third]);

      const page = await f.repository.list({ limit: 10 });
      expect(contents(page.items)).toEqual([third, second, first]);
      expect(seqs(page)).toEqual(seqs(page).toSorted((a, b) => b - a));
      expect(new Set(seqs(page)).size).toBe(3);
      expect(page.next).toBeNull();
    });

    it('公開した時刻が同じ 2 件も別の番号で、届いた順に並ぶ', async () => {
      const f = await create();
      // 版の ID の大小と届いた順が逆でも、届いた順で並ぶ
      const earlier = item(2);
      const later = item(1);
      await addAll(f, [earlier, later]);

      const page = await f.repository.list({ limit: 10 });
      expect(contents(page.items)).toEqual([later, earlier]);
      expect(page.items[0]?.seq).toBeGreaterThan(page.items[1]?.seq ?? Infinity);
    });

    it('公開した時刻が前の項目があとから届いたら（配信の遅れ）、先に届いた項目より前に並び、番号も大きい', async () => {
      const f = await create();
      const onTime = item(1, { at: minutes(1) });
      await f.repository.add(onTime);
      const seen = await f.repository.list({ limit: 10 });

      const late = item(2, { at: minutes(-5) });
      await f.repository.add(late);

      const page = await f.repository.list({ limit: 10 });
      expect(contents(page.items)).toEqual([late, onTime]);
      expect(page.items[0]?.seq).toBeGreaterThan(seen.items[0]?.seq ?? Infinity);
    });

    it('同じ版の項目を何度足しても 1 件で、最初に足した中身と番号のまま（あとから足し直しても先頭に来ない）', async () => {
      const f = await create();
      const first = item(1);
      await f.repository.add(first);
      const [added] = (await f.repository.list({ limit: 10 })).items;
      const other = item(2);
      await f.repository.add(other);
      await f.repository.add(first);
      await f.repository.add({ ...first, kind: 'update', at: minutes(-1) });

      const page = await f.repository.list({ limit: 10 });
      expect(contents(page.items)).toEqual([other, first]);
      expect(page.items[1]?.seq).toBe(added?.seq);
    });

    it('同じ版の項目を、あとの時刻で足すと、その中身で新しい番号に替えて先頭に出す（非公開で公開した版を、あとで見せたとき）', async () => {
      const f = await create();
      const first = item(1, { kind: 'update', shared: false });
      const other = item(2);
      await f.repository.add(first);
      await f.repository.add(other);
      const [before] = (await f.repository.list({ limit: 10 })).items;
      const shown: NewFeedItem = { ...first, kind: 'new', shared: true, at: minutes(3) };
      await f.repository.add(shown);
      // 前のイベントが届き直しても、替えた項目は変わらない
      await f.repository.add(first);

      const page = await f.repository.list({ limit: 10 });
      expect(contents(page.items)).toEqual([shown, other]);
      expect(page.items[0]?.seq).toBeGreaterThan(before?.seq ?? Number.POSITIVE_INFINITY);
    });

    it('limit 件まで返し、next を after に渡すと続きを返す。ページは重ならず、最後のページの next は null', async () => {
      const f = await create();
      // 時刻の同じ項目が、ページの境目をまたぐ
      const items = [
        item(1, { at: minutes(-1) }),
        item(2),
        item(3),
        item(4),
        item(5, { at: minutes(2) }),
      ];
      await addAll(f, items);
      const newestFirst = items.toReversed();

      const first = await f.repository.list({ limit: 2 });
      expect(contents(first.items)).toEqual(newestFirst.slice(0, 2));
      expect(first.next).toEqual({ seq: first.items[1]?.seq });

      const second = await f.repository.list({ after: first.next ?? undefined, limit: 2 });
      expect(contents(second.items)).toEqual(newestFirst.slice(2, 4));
      expect(second.next).not.toBeNull();

      const last = await f.repository.list({ after: second.next ?? undefined, limit: 2 });
      expect(contents(last.items)).toEqual(newestFirst.slice(4));
      expect(last.next).toBeNull();
    });

    it('読んだ位置のあとに届いた項目は、その位置からの続きには入らず、先頭から読むと先頭に出る', async () => {
      const f = await create();
      const oldest = item(1);
      await addAll(f, [oldest, item(2), item(3)]);
      const first = await f.repository.list({ limit: 2 });

      const late = item(4, { at: minutes(-30) });
      await f.repository.add(late);

      const rest = await f.repository.list({ after: first.next ?? undefined, limit: 10 });
      expect(contents(rest.items)).toEqual([oldest]);
      expect(contents((await f.repository.list({ limit: 1 })).items)).toEqual([late]);
    });

    it('newerThan を渡すと、その番号よりあとに届いた項目だけを返す', async () => {
      const f = await create();
      const items = [item(1), item(2), item(3)];
      await addAll(f, items);
      const [, second] = (await f.repository.list({ limit: 10 })).items;
      const newerThan = { seq: second?.seq ?? 0 };
      expect(contents((await f.repository.list({ newerThan, limit: 10 })).items)).toEqual([
        items[2],
      ]);
      expect((await f.repository.list({ newerThan: { seq: 0 }, limit: 10 })).items).toHaveLength(3);
    });

    it('ちょうど limit 件で尽きるなら、next は null', async () => {
      const f = await create();
      await addAll(f, [item(1), item(2)]);
      expect((await f.repository.list({ limit: 2 })).next).toBeNull();
    });
  });
}
