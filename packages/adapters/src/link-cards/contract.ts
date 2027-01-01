import {
  type LinkCardContent,
  type LinkCardRepository,
  linkCardImageKey,
  type StorageCleanupRepository,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの。create はテストごとに呼び、カードのない状態で返す */
export interface LinkCardRepositoryFixture {
  repository: LinkCardRepository;
  /** repository と同じところに書く、ストレージの回収の予約 */
  cleanups: StorageCleanupRepository;
}

/**
 * リンクのカードの保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。
 */
export function describeLinkCardRepository(
  name: string,
  create: () => Promise<LinkCardRepositoryFixture>,
) {
  describe(`LinkCardRepository: ${name}`, () => {
    const [A, B] = ['https://a.example.com/', 'https://b.example.com/?q=1&r=2'];
    const note = () => crypto.randomUUID();
    const at = (time: string) => new Date(`2027-01-01T${time}+09:00`);
    const now = at('10:00:00.123');
    const first = { now, staleBefore: at('00:00:00') };

    /** 画像の置く前の予約をしてから、読んだものを保存する */
    async function read(
      f: LinkCardRepositoryFixture,
      url: string,
      { title = '題', image = true }: { title?: string; image?: boolean } = {},
      time = now,
    ) {
      const id = crypto.randomUUID();
      if (image) await f.cleanups.reserve(linkCardImageKey(id), at('23:00:00'));
      const content: LinkCardContent = {
        title,
        description: null,
        image: image ? { id, contentType: 'image/png', width: 1200, height: 630 } : null,
      };
      return {
        key: linkCardImageKey(id),
        result: await f.repository.recordRead(url, content, { listedAt: time, retry: null }),
      };
    }
    const dueUrls = async (f: LinkCardRepositoryFixture, time = now) =>
      (await f.repository.listDue(time, 10)).map(({ url }) => url);
    /** 回収の始まる実体。1 度返したものは、あとで返さない */
    async function cleaned(f: LinkCardRepositoryFixture, time = now) {
      const keys: string[] = [];
      for (;;) {
        const key = await f.cleanups.claimDue(time, at('23:59:59'));
        if (key === null) return keys.sort();
        keys.push(key);
      }
    }

    it('初めての URL は、すぐに読むよう予約する。読み終えたら、また公開しても読まない', async () => {
      const f = await create();
      const n1 = note();
      await f.repository.replaceNote(n1, [A, B], first);
      expect(await f.repository.listDue(now, 10)).toEqual([
        { url: A, attempts: 0 },
        { url: B, attempts: 0 },
      ]);
      expect(await f.repository.listDue(now, 1)).toEqual([{ url: A, attempts: 0 }]);
      expect(await dueUrls(f, at('09:59:59'))).toEqual([]);
      expect((await read(f, A)).result).toBe(true);
      await f.repository.replaceNote(n1, [A, B], first);
      expect(await dueUrls(f)).toEqual([B]);
    });

    it('ほかのノートのために読んであっても、使い始めたノートには見せず、読み直してから見せる。前から使うノートには見せ続ける', async () => {
      const f = await create();
      const [n1, n2] = [note(), note()];
      await f.repository.replaceNote(n1, [A], first);
      await read(f, A, { title: '前', image: false });
      const later = { now: at('11:00:00'), staleBefore: first.staleBefore };
      await f.repository.replaceNote(n2, [A], later);
      const titles = async (id: string) =>
        (await f.repository.listForNote(id)).map(({ title }) => title);
      expect([await titles(n1), await titles(n2)]).toEqual([['前'], []]);
      expect(await dueUrls(f, later.now)).toEqual([A]);

      // 読み直せずにあきらめたら、前から使うノートの公開では読まず、まだ見せていないノートの公開で読む
      await f.repository.recordFailed(A, { attempts: 4, nextAttemptAt: null }, later.now);
      await f.repository.replaceNote(n1, [A], later);
      expect(await dueUrls(f, later.now)).toEqual([]);
      await f.repository.replaceNote(n2, [A], later);
      expect(await f.repository.listDue(later.now, 10)).toEqual([{ url: A, attempts: 0 }]);
      await read(f, A, { title: '新', image: false }, later.now);
      expect([await titles(n1), await titles(n2)]).toEqual([['新'], ['新']]);
    });

    it('読み直しを待っている URL をほかのノートが使い始めたら、待たずに読む', async () => {
      const f = await create();
      await f.repository.replaceNote(note(), [A], first);
      await f.repository.recordFailed(A, { attempts: 1, nextAttemptAt: at('16:00:00') }, now);
      await f.repository.replaceNote(note(), [A], first);
      expect(await f.repository.listDue(now, 10)).toEqual([{ url: A, attempts: 0 }]);
    });

    it('読んでいる間にほかのノートが使い始めたら、その予約を残してもう一度読む', async () => {
      const f = await create();
      await f.repository.replaceNote(note(), [A], first);
      const later = { now: at('11:00:00'), staleBefore: first.staleBefore };
      await f.repository.replaceNote(note(), [A], later);
      await read(f, A);
      expect(await dueUrls(f, later.now)).toEqual([A]);
      await read(f, A, {}, later.now);
      expect(await dueUrls(f, later.now)).toEqual([]);
    });

    it('読んでいる間にほかのノートが使い始めたら、読めなくても、画像だけを読めなくても、その予約を残す', async () => {
      const f = await create();
      const n = note();
      const later = { now: at('11:00:00'), staleBefore: first.staleBefore };
      const retry = { attempts: 4, nextAttemptAt: null };
      await f.repository.replaceNote(note(), [A, B], first);
      await f.repository.replaceNote(n, [A, B], later);
      await f.repository.recordFailed(A, retry, now);
      const text = { title: '題', description: null, image: 'keep' } as const;
      await f.repository.recordRead(B, text, { listedAt: now, retry });
      expect(await f.repository.listDue(later.now, 10)).toEqual([
        { url: A, attempts: 0 },
        { url: B, attempts: 0 },
      ]);
      expect(await f.repository.listForNote(n)).toEqual([]);
    });

    it('ノートのカードは、そのノートが使う URL の、読めたものだけを返す', async () => {
      const f = await create();
      const [n1, n2] = [note(), note()];
      await f.repository.replaceNote(n1, [B, A], first);
      await f.repository.replaceNote(n2, [A], first);
      expect(await f.repository.listForNote(n1)).toEqual([]);
      const { key } = await read(f, A);
      const card = {
        url: A,
        title: '題',
        description: null,
        image: {
          id: key.replace('link-cards/', ''),
          contentType: 'image/png',
          width: 1200,
          height: 630,
        },
      };
      expect(await f.repository.listForNote(n2)).toEqual([card]);
      await read(f, B, { title: '画像なし', image: false });
      const both = await f.repository.listForNote(n1);
      expect(both).toHaveLength(2);
      expect(both).toEqual(
        expect.arrayContaining([
          { url: B, title: '画像なし', description: null, image: null },
          card,
        ]),
      );
      // 読み直しに失敗しても、前に読んだものを見せる
      await f.repository.recordFailed(A, { attempts: 1, nextAttemptAt: null }, now);
      expect(await f.repository.listForNote(n2)).toEqual([card]);
      await f.repository.replaceNote(n2, [], first);
      expect(await f.repository.listForNote(n2)).toEqual([]);
    });

    it('前に読んだのが staleBefore より前なら、公開したときに読み直す', async () => {
      const f = await create();
      const n = note();
      await f.repository.replaceNote(n, [A], first);
      await read(f, A);
      await f.repository.replaceNote(n, [A], { now: at('11:00:00'), staleBefore: now });
      expect(await dueUrls(f, at('12:00:00'))).toEqual([]);
      await f.repository.replaceNote(n, [A], { now: at('11:00:00'), staleBefore: at('10:00:01') });
      expect(await dueUrls(f, at('12:00:00'))).toEqual([A]);
    });

    it('staleBefore が null なら、あきらめた URL も古くなった URL も読み直さず、使い始めた URL だけを読む', async () => {
      const f = await create();
      const n = note();
      await f.repository.replaceNote(n, [A, B], first);
      await f.repository.recordFailed(A, { attempts: 1, nextAttemptAt: null }, now);
      await read(f, B);
      const C = 'https://c.example.com/';
      await f.repository.replaceNote(n, [A, B, C], { now: at('11:00:00'), staleBefore: null });
      expect(await dueUrls(f, at('12:00:00'))).toEqual([C]);
    });

    it('失敗は回数と次の時刻を残し、待っている間は公開しても早めない。あきらめた URL は、公開したときにまた読む', async () => {
      const f = await create();
      const n = note();
      await f.repository.replaceNote(n, [A], first);
      const retry = { attempts: 1, nextAttemptAt: at('10:10:00') };
      await f.repository.recordFailed(A, retry, now);
      await f.repository.replaceNote(n, [A], first);
      expect(await dueUrls(f)).toEqual([]);
      expect(await f.repository.listDue(at('10:10:00'), 10)).toEqual([{ url: A, attempts: 1 }]);
      await f.repository.recordFailed(A, { attempts: 2, nextAttemptAt: null }, at('10:10:00'));
      expect(await dueUrls(f, at('20:00:00'))).toEqual([]);
      await f.repository.replaceNote(n, [A], first);
      expect(await f.repository.listDue(now, 10)).toEqual([{ url: A, attempts: 0 }]);
    });

    it('画像は、置く前の予約を消して使い始める。読み直しに失敗しても残し、替えるか外すと前の画像の回収を予約する', async () => {
      const f = await create();
      await f.repository.replaceNote(note(), [A], first);
      const old = await read(f, A);
      expect(await f.repository.usesStorageKey(old.key)).toBe(true);
      await f.repository.recordFailed(A, { attempts: 1, nextAttemptAt: null }, now);
      expect(await f.repository.usesStorageKey(old.key)).toBe(true);
      expect(await cleaned(f, at('23:30:00'))).toEqual([]);

      const next = await read(f, A);
      expect(await cleaned(f)).toEqual([old.key]);
      expect(await f.repository.usesStorageKey(old.key)).toBe(false);
      await read(f, A, { image: false });
      expect(await cleaned(f)).toEqual([next.key]);
    });

    it('画像だけを読めなければ、前の画像を残して、読み直す時刻を入れる。読み直しは、あきらめたあとも古くなるまで予約しない', async () => {
      const f = await create();
      const n = note();
      await f.repository.replaceNote(n, [A], first);
      const old = await read(f, A);
      const text = { title: '新', description: null, image: 'keep' } as const;
      const retry = { attempts: 1, nextAttemptAt: at('10:10:00') };
      expect(await f.repository.recordRead(A, text, { listedAt: now, retry })).toBe(true);
      expect(await f.repository.usesStorageKey(old.key)).toBe(true);
      expect(await cleaned(f)).toEqual([]);
      expect(await f.repository.listDue(at('10:10:00'), 10)).toEqual([{ url: A, attempts: 1 }]);
      const last = { attempts: 2, nextAttemptAt: null };
      await f.repository.recordRead(A, text, { listedAt: at('10:10:00'), retry: last });
      await f.repository.replaceNote(n, [A], first);
      expect(await dueUrls(f, at('20:00:00'))).toEqual([]);
    });

    it('画像の回収がもう始まっていれば、何も保存せずに false を返す', async () => {
      const f = await create();
      await f.repository.replaceNote(note(), [A], first);
      const old = await read(f, A);
      const image = {
        id: crypto.randomUUID(),
        contentType: 'image/png',
        width: 1,
        height: 1,
      } as const;
      const content = { title: '新', description: null, image };
      expect(await f.repository.recordRead(A, content, { listedAt: now, retry: null })).toBe(false);
      expect(await f.repository.usesStorageKey(old.key)).toBe(true);
      expect(await cleaned(f)).toEqual([]);
    });

    it('どのノートも使わなくなったカードは消し、画像の回収を予約する。ほかのノートが使っていれば残す', async () => {
      const f = await create();
      const [n1, n2] = [note(), note()];
      await f.repository.replaceNote(n1, [A, B], first);
      await f.repository.replaceNote(n2, [A], first);
      const [a, b] = [await read(f, A), await read(f, B)];
      await f.repository.replaceNote(n1, [], first);
      expect(await cleaned(f)).toEqual([b.key]);
      await f.repository.replaceNote(n2, [], first);
      expect(await cleaned(f)).toEqual([a.key]);
      expect(await f.repository.usesStorageKey(a.key)).toBe(false);
    });

    it('読んでいる間にどのノートも使わなくなったら、何も保存せずに conflict を返す', async () => {
      const f = await create();
      const n = note();
      await f.repository.replaceNote(n, [A], first);
      await f.repository.replaceNote(n, [], first);
      const { key, result } = await read(f, A);
      expect(result).toBe('conflict');
      expect(await f.repository.usesStorageKey(key)).toBe(false);
      await f.repository.recordFailed(A, { attempts: 1, nextAttemptAt: now }, now);
      expect(await dueUrls(f)).toEqual([]);
    });
  });
}
