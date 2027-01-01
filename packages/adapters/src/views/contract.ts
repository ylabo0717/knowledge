import type { NoteView, NoteViewRepository, ReadNote, ViewChannel } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの。create はテストごとに呼び、記録のない状態で返す */
export interface NoteViewRepositoryFixture {
  repository: NoteViewRepository;
  /** 保存されている閲覧の記録をすべて読む。接続口に読む口はまだないので、実装ごとに中身を直接読む */
  recorded(): Promise<NoteView[]>;
}

/** 記録の並びは決めないので、比べる前にそろえる */
const sorted = (views: NoteView[]) =>
  views.toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

/**
 * 閲覧の記録と集計の保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。
 */
export function describeNoteViewRepository(
  name: string,
  create: () => Promise<NoteViewRepositoryFixture>,
) {
  describe(`NoteViewRepository: ${name}`, () => {
    const startedAt = new Date('2026-11-28T10:00:00Z');
    const id = () => crypto.randomUUID();
    const view = (channel: ViewChannel = { channel: 'web' }): NoteView => ({
      noteId: id(),
      ownerId: id(),
      viewerId: id(),
      day: '2026-11-28',
      ...channel,
    });

    it('集計時刻は記録がない回も含み、遅れて動いた古い回で戻らない', async () => {
      const { repository } = await create();
      const v = view();
      const read = () => repository.noteTotals([v.noteId], v.day);
      expect((await read()).rollupStartedAt).toBeNull();
      await repository.rollup([v.day], startedAt);
      expect((await read()).rollupStartedAt).toEqual(startedAt);
      await repository.record(v);
      await repository.rollup([v.day], new Date(startedAt.getTime() - 1));
      expect(await read()).toEqual({ totals: new Map(), rollupStartedAt: startedAt });
      const later = new Date(startedAt.getTime() + 600000);
      await repository.rollup([v.day], later);
      const result = await read();
      expect(result.rollupStartedAt).toEqual(later);
      expect(result.totals.get(v.noteId)?.readers).toBe(1);
    });

    it('記録がなければ空', async () => {
      const f = await create();
      expect(await f.recorded()).toEqual([]);
    });

    it('画面の閲覧はトークンなしで、API と MCP の取得は使ったトークンとともに、渡したとおりに記録する', async () => {
      const f = await create();
      const web = view();
      const api = view({ channel: 'api', tokenId: id() });
      const mcp = view({ channel: 'mcp', tokenId: id() });
      for (const v of [web, api, mcp]) await f.repository.record(v);

      expect(sorted(await f.recorded())).toEqual(sorted([web, api, mcp]));
    });

    it('同じノート・閲覧者・日・経路は 1 件で、最初の記録のまま', async () => {
      const f = await create();
      const first = view({ channel: 'api', tokenId: id() });
      await f.repository.record(first);
      // 同じ人が同じ日に別のトークンで読んでも、経路が同じなら数え直さない
      await f.repository.record({ ...first, channel: 'api', tokenId: id() });
      await f.repository.record(first);

      expect(await f.recorded()).toEqual([first]);
    });

    it('ノート・閲覧者・日・経路のどれかが違えば、別に記録する', async () => {
      const f = await create();
      const base = view();
      const others: NoteView[] = [
        { ...base, noteId: id() },
        { ...base, viewerId: id() },
        { ...base, day: '2026-11-29' },
        { ...base, channel: 'mcp', tokenId: id() },
      ];
      for (const v of [base, ...others]) await f.repository.record(v);

      expect(sorted(await f.recorded())).toEqual(sorted([base, ...others]));
    });

    it('ノートの記録をまとめて消すと、そのノートの記録と集計だけがなくなる。記録のないノートは何もしない', async () => {
      const f = await create();
      const purged = view();
      const sameNote: NoteView = {
        ...view({ channel: 'api', tokenId: id() }),
        noteId: purged.noteId,
        ownerId: purged.ownerId,
      };
      const other = view();
      for (const v of [purged, sameNote, other]) await f.repository.record(v);
      await f.repository.rollup([purged.day], startedAt);
      await f.repository.removeAll(purged.noteId);
      await f.repository.removeAll(purged.noteId);
      await f.repository.removeAll(id());

      expect(await f.recorded()).toEqual([other]);
      expect(
        (await f.repository.noteTotals([purged.noteId, other.noteId], other.day)).totals,
      ).toEqual(
        new Map([[other.noteId, { readers: 1, readersToday: 1, views: 1, aiReferences: 0 }]]),
      );
      expect(await f.repository.ownerDailyTotals(purged.ownerId, '2026-01-01')).toEqual([]);
    });

    it('決めた日より前の閲覧だけを消し、消した数を返す。読んだ人の累計と既読は残る', async () => {
      const f = await create();
      const old = { ...view(), day: '2026-11-27' };
      const kept = { ...old, viewerId: id(), day: '2026-11-28' };
      for (const v of [old, kept]) await f.repository.record(v);
      await f.repository.markRead(old.viewerId, old.noteId);
      await f.repository.rollup([old.day, kept.day], startedAt);

      expect(await f.repository.deleteBefore('2026-11-28')).toBe(1);
      expect(await f.repository.deleteBefore('2026-11-28')).toBe(0);
      expect(await f.recorded()).toEqual([kept]);
      expect((await f.repository.noteTotals([old.noteId], kept.day)).totals).toEqual(
        new Map([[old.noteId, { readers: 2, readersToday: 1, views: 2, aiReferences: 0 }]]),
      );
      expect(await f.repository.readNoteIds(old.viewerId)).toEqual([old.noteId]);
    });

    describe('既読（markRead・readNoteIds）', () => {
      it('読んだノートの ID を、読んだ人ごとに返す。何度読んでも 1 つで、読んでいなければ空', async () => {
        const f = await create();
        const [alice, bob, n, m] = [id(), id(), id(), id()];
        expect(await f.repository.readNoteIds(alice)).toEqual([]);
        await f.repository.markRead(alice, n);
        await f.repository.markRead(alice, n);
        await f.repository.markRead(alice, m);
        await f.repository.markRead(bob, n);

        expect((await f.repository.readNoteIds(alice)).toSorted()).toEqual([n, m].toSorted());
        expect(await f.repository.readNoteIds(bob)).toEqual([n]);
      });

      it('既読にしても閲覧の記録は増えず、閲覧を記録しても既読にならない', async () => {
        const f = await create();
        const read = view();
        await f.repository.markRead(read.viewerId, id());
        expect(await f.recorded()).toEqual([]);
        const reader = id();
        await f.repository.record({ ...read, viewerId: reader });
        expect(await f.repository.readNoteIds(reader)).toEqual([]);
      });

      it('まとめて既読にすると、いま同じまとまりにある数を返す。送り直しても増えず、もう読んだノートは数えない', async () => {
        const f = await create();
        const [alice, bob, batch, later, n, m, o] = [id(), id(), id(), id(), id(), id(), id()];
        await f.repository.markRead(alice, n);
        expect(await f.repository.markAllRead(alice, [n, m], batch)).toBe(1);
        expect(await f.repository.markAllRead(alice, [m], batch)).toBe(1);
        expect(await f.repository.markAllRead(alice, [], batch)).toBe(1);
        expect(await f.repository.markAllRead(alice, [m, o], later)).toBe(1);
        expect((await f.repository.readNoteIds(alice)).toSorted()).toEqual([n, m, o].toSorted());
        expect(await f.repository.readNoteIds(bob)).toEqual([]);
        expect(await f.recorded()).toEqual([]);
      });

      it('まとめて既読にしたのを戻すと、そのまとまりだけが既読でなくなる。そのあとに読んだノートは既読のまま残る', async () => {
        const f = await create();
        const [alice, bob, batch, other, n, m, o] = [id(), id(), id(), id(), id(), id(), id()];
        await f.repository.markAllRead(alice, [n, m], batch);
        await f.repository.markAllRead(alice, [o], other);
        await f.repository.markAllRead(bob, [n], batch);
        await f.repository.markRead(alice, m);
        await f.repository.undoReadAll(alice, batch);
        await f.repository.undoReadAll(alice, batch);
        expect((await f.repository.readNoteIds(alice)).toSorted()).toEqual([m, o].toSorted());
        expect(await f.repository.readNoteIds(bob)).toEqual([n]);
      });

      it('openedNoteIds は、渡したノートのうち、その人が画面で読んだものだけを返す', async () => {
        const f = await create();
        const [alice, bob, opened, both, batched, other] = [id(), id(), id(), id(), id(), id()];
        await f.repository.markAllRead(alice, [both, batched], id());
        for (const noteId of [opened, both, other]) await f.repository.markRead(alice, noteId);
        const asked = [opened, both, batched, id()];
        expect((await f.repository.openedNoteIds(alice, asked)).toSorted()).toEqual(
          [opened, both].toSorted(),
        );
        expect(await f.repository.openedNoteIds(alice, [])).toEqual([]);
        expect(await f.repository.openedNoteIds(bob, asked)).toEqual([]);
      });

      it('ノートの記録をまとめて消すと、そのノートの既読だけが、だれの分もなくなる', async () => {
        const f = await create();
        const [alice, bob, purged, other] = [id(), id(), id(), id()];
        for (const userId of [alice, bob]) {
          await f.repository.markRead(userId, purged);
        }
        await f.repository.markRead(alice, other);
        await f.repository.removeAll(purged);

        expect(await f.repository.readNoteIds(alice)).toEqual([other]);
        expect(await f.repository.readNoteIds(bob)).toEqual([]);
      });
    });

    describe('数（rollup・ownerDailyTotals・noteTotals・periodTotals）', () => {
      const day = '2026-11-28';
      const nextDay = '2026-11-29';
      const byDay = (a: { day: string }, b: { day: string }) => (a.day < b.day ? -1 : 1);

      /** owner のノート noteId を、viewer が day に channel で読んだ記録 */
      const read = (
        noteId: string,
        ownerId: string,
        viewerId: string,
        channel: ViewChannel = { channel: 'web' },
        on = day,
      ): NoteView => ({ noteId, ownerId, viewerId, day: on, ...channel });

      it('1 日の途中で持ち主が替わっても、ノートと日の 1 つの数にまとめる', async () => {
        const f = await create();
        const n = id();
        await f.repository.record(read(n, id(), id()));
        await f.repository.record(read(n, id(), id()));
        await f.repository.rollup([day], startedAt);
        expect((await f.repository.noteTotals([n], day)).totals).toEqual(
          new Map([[n, { readers: 2, readersToday: 2, views: 2, aiReferences: 0 }]]),
        );
      });

      it('持ち主を替えると、替える前の分も、新しい持ち主の 1 つのノートとして数える。ほかのノートは変えない', async () => {
        const f = await create();
        const [n, other, owner, heir] = [id(), id(), id(), id()];
        await f.repository.record(read(n, owner, id()));
        await f.repository.record(read(n, heir, id()));
        await f.repository.record(read(other, owner, id()));
        await f.repository.changeOwner(n, heir);

        const notes = await f.repository.listReadNotes({ from: day, to: day });
        expect(notes.toSorted((a, b) => b.readers - a.readers)).toEqual([
          { noteId: n, ownerId: heir, readers: 2 },
          { noteId: other, ownerId: owner, readers: 1 },
        ]);
        expect(await f.repository.ownerDailyTotals(heir, day)).toEqual([
          { day, readers: 2, aiReferences: 0 },
        ]);
        expect(await f.repository.ownerDailyTotals(owner, day)).toEqual([
          { day, readers: 1, aiReferences: 0 },
        ]);
      });

      it('引き継ぐ前に読んでいた人が持ち主になると、その人は自分のノートの読者に数えない', async () => {
        const f = await create();
        const [owner, heir, alice] = [id(), id(), id()];
        const [both, onlyHeir] = [id(), id()];
        await f.repository.record(read(both, owner, heir));
        await f.repository.record(read(both, owner, heir, { channel: 'api', tokenId: id() }));
        await f.repository.record(read(both, owner, alice));
        await f.repository.record(read(onlyHeir, owner, heir));
        await f.repository.changeOwner(both, heir);
        await f.repository.changeOwner(onlyHeir, heir);

        const today = { from: day, to: day };
        expect(await f.repository.listReadNotes(today)).toEqual([
          { noteId: both, ownerId: heir, readers: 1 },
        ]);
        expect(await f.repository.ownerDailyTotals(heir, day)).toEqual([
          { day, readers: 1, aiReferences: 0 },
        ]);
        expect(await f.repository.periodTotals([both, onlyHeir], today)).toEqual({
          readers: 1,
          aiReferences: 0,
          readersByNote: new Map([[both, 1]]),
        });

        // これまでの累計には、持ち主になる前に読んだ分も残る
        await f.repository.rollup([day], startedAt);
        expect((await f.repository.noteTotals([onlyHeir], day)).totals).toEqual(
          new Map([[onlyHeir, { readers: 1, readersToday: 1, views: 1, aiReferences: 0 }]]),
        );
      });

      it('ノートと日ごとに、画面で読んだ人の数と、トークンでの取得の記録の数を数える', async () => {
        const f = await create();
        const [owner, other, alice, bob, carol] = [id(), id(), id(), id(), id()];
        const [n, m, others] = [id(), id(), id()];
        const views = [
          // n: 画面で 2 人、トークンで 3 件（同じ人の REST と MCP は別に数える）
          read(n, owner, alice),
          read(n, owner, bob),
          read(n, owner, alice, { channel: 'api', tokenId: id() }),
          read(n, owner, alice, { channel: 'mcp', tokenId: id() }),
          read(n, owner, carol, { channel: 'api', tokenId: id() }),
          // m: 画面で 1 人。次の日にも 1 人
          read(m, owner, carol),
          read(m, owner, carol, { channel: 'web' }, nextDay),
          // ほかの人のノート
          read(others, other, alice),
        ];
        for (const v of views) await f.repository.record(v);
        await f.repository.rollup([day, nextDay], startedAt);

        expect((await f.repository.noteTotals([n, m, others, id()], nextDay)).totals).toEqual(
          new Map([
            [n, { readers: 2, readersToday: 0, views: 2, aiReferences: 3 }],
            // ノートごとの読者は人の数なので、同じ人が別の日に読んでも 1 人。閲覧回数は 2 回
            [m, { readers: 1, readersToday: 0, views: 2, aiReferences: 0 }],
            [others, { readers: 1, readersToday: 0, views: 1, aiReferences: 0 }],
          ]),
        );
        expect((await f.repository.noteTotals([], day)).totals).toEqual(new Map());
      });

      it('ownerDailyTotals は、持ち主のノートを画面で読んだ人を、同じ日にいくつ読んでも 1 人と数え、トークンでの取得の記録の数を添える。集計を待たずに記録から数える', async () => {
        const f = await create();
        const [owner, other, alice, bob] = [id(), id(), id(), id()];
        const [n, m, others] = [id(), id(), id()];
        const web: ViewChannel = { channel: 'web' };
        const views = [
          // alice は同じ日に 2 つのノートを読み、次の日にも読む。bob は 1 つだけ
          read(n, owner, alice),
          read(m, owner, alice),
          read(m, owner, alice, web, nextDay),
          read(n, owner, bob),
          // トークンでの取得は、ノートと経路ごとに数え、読んだ人には数えない
          read(n, owner, alice, { channel: 'api', tokenId: id() }),
          read(n, owner, alice, { channel: 'mcp', tokenId: id() }),
          read(m, owner, bob, { channel: 'api', tokenId: id() }, '2026-11-30'),
          // 数え始める日より前と、ほかの人のノート
          read(n, owner, alice, web, '2026-11-27'),
          read(others, other, bob),
        ];
        for (const v of views) await f.repository.record(v);

        expect((await f.repository.ownerDailyTotals(owner, day)).toSorted(byDay)).toEqual([
          { day, readers: 2, aiReferences: 2 },
          { day: nextDay, readers: 1, aiReferences: 0 },
          { day: '2026-11-30', readers: 0, aiReferences: 1 },
        ]);
        expect(await f.repository.ownerDailyTotals(id(), day)).toEqual([]);
      });

      it('同じ日を何度集計し直しても同じ。記録が増えてから集計し直すと、その日の数を置き換える', async () => {
        const f = await create();
        const [owner, alice, bob, n] = [id(), id(), id(), id()];
        await f.repository.record(read(n, owner, alice));
        await f.repository.rollup([day], startedAt);
        await f.repository.rollup([day], startedAt);
        expect((await f.repository.noteTotals([n], day)).totals).toEqual(
          new Map([[n, { readers: 1, readersToday: 1, views: 1, aiReferences: 0 }]]),
        );

        await f.repository.record(read(n, owner, bob));
        await f.repository.record(read(n, owner, bob, { channel: 'mcp', tokenId: id() }));
        await f.repository.rollup([day], startedAt);
        expect((await f.repository.noteTotals([n], day)).totals).toEqual(
          new Map([[n, { readers: 2, readersToday: 2, views: 2, aiReferences: 1 }]]),
        );
      });

      it('noteTotals の読者は、画面で初めて読んだ日にだけ数える。トークンでの取得や、ほかのノートを読んだことは「初めて」を変えない', async () => {
        const f = await create();
        const [owner, alice, bob, n, m] = [id(), id(), id(), id(), id()];
        const lastDay = '2026-11-30';
        const views = [
          read(n, owner, alice),
          read(n, owner, alice, { channel: 'web' }, nextDay),
          read(n, owner, alice, { channel: 'web' }, lastDay),
          read(n, owner, bob, { channel: 'api', tokenId: id() }),
          read(m, owner, bob),
          read(n, owner, bob, { channel: 'web' }, nextDay),
        ];
        for (const v of views) await f.repository.record(v);
        await f.repository.rollup([day, nextDay, lastDay], startedAt);

        const readersOn = async (today: string) =>
          (await f.repository.noteTotals([n], today)).totals.get(n);
        const sums = { readers: 2, views: 4, aiReferences: 1 };
        expect(await readersOn(day)).toEqual({ ...sums, readersToday: 1 });
        expect(await readersOn(nextDay)).toEqual({ ...sums, readersToday: 1 });
        expect(await readersOn(lastDay)).toEqual({ ...sums, readersToday: 0 });
      });

      it('noteTotals の閲覧回数は、画面で読むたびに 1 回と数える。人数とトークンでの取得の数は、同じ日に何度読んでも変わらない', async () => {
        const f = await create();
        const [owner, alice, bob, n] = [id(), id(), id(), id()];
        const token: ViewChannel = { channel: 'mcp', tokenId: id() };
        const times = async (v: NoteView, count: number) => {
          for (let i = 0; i < count; i++) await f.repository.record(v);
        };
        await times(read(n, owner, alice), 3);
        await times(read(n, owner, bob), 1);
        await times(read(n, owner, alice, token), 2);
        await times(read(n, owner, alice, { channel: 'web' }, nextDay), 2);
        await f.repository.rollup([day, nextDay], startedAt);
        const totals = async () => (await f.repository.noteTotals([n], nextDay)).totals.get(n);
        expect(await totals()).toEqual({ readers: 2, readersToday: 0, views: 6, aiReferences: 1 });

        // 集計し直すと足し込まずに置き換え、集計のあとに読んだ分も入る
        await times(read(n, owner, bob, { channel: 'web' }, nextDay), 1);
        await f.repository.rollup([day, nextDay], startedAt);
        expect(await totals()).toEqual({ readers: 2, readersToday: 0, views: 7, aiReferences: 1 });
        // 閲覧の記録を消しても、これまでの回数は残る
        await f.repository.deleteBefore('2026-12-01');
        expect(await totals()).toEqual({ readers: 2, readersToday: 0, views: 7, aiReferences: 1 });
      });

      it('何年あけて読み直しても、同じ人は 1 人と数える', async () => {
        const f = await create();
        const [owner, alice, n] = [id(), id(), id()];
        await f.repository.record(read(n, owner, alice, { channel: 'web' }, '2023-11-28'));
        await f.repository.record(read(n, owner, alice));
        await f.repository.rollup(['2023-11-28', day], startedAt);
        expect((await f.repository.noteTotals([n], day)).totals).toEqual(
          new Map([[n, { readers: 1, readersToday: 0, views: 2, aiReferences: 0 }]]),
        );
      });

      it('periodTotals は、渡したノートを期間（両端の日を含む）に画面で読んだ人を、どのノートを何日読んでも 1 人と数え、ノートごとの人数と、トークンでの取得の記録の数を添える', async () => {
        const f = await create();
        const owner = id();
        const [alice, bob, carol] = [id(), id(), id()];
        const [n, m, byToken, notAsked] = [id(), id(), id(), id()];
        const [first, last] = ['2026-01-01', '2026-12-31'];
        const web: ViewChannel = { channel: 'web' };
        const views = [
          // alice は 2 つのノートを 3 日に分けて読む。bob は n だけ
          read(n, owner, alice, web, first),
          read(n, owner, alice, web, last),
          read(m, owner, alice),
          read(n, owner, bob),
          // 同じ人の API と MCP は別に数える。トークンでの取得は読んだ人に数えない
          read(n, owner, carol, { channel: 'api', tokenId: id() }, first),
          read(n, owner, carol, { channel: 'mcp', tokenId: id() }, first),
          read(byToken, owner, carol, { channel: 'mcp', tokenId: id() }, last),
          // 期間の前の日と次の日、渡さないノート
          read(n, owner, carol, web, '2025-12-31'),
          read(n, owner, carol, web, '2027-01-01'),
          read(n, owner, carol, { channel: 'api', tokenId: id() }, '2027-01-01'),
          read(notAsked, owner, carol),
        ];
        for (const v of views) await f.repository.record(v);

        const year = { from: first, to: last };
        expect(await f.repository.periodTotals([n, m, byToken, id()], year)).toEqual({
          readers: 2,
          aiReferences: 3,
          readersByNote: new Map([
            [n, 2],
            [m, 1],
          ]),
        });
        const none = { readers: 0, aiReferences: 0, readersByNote: new Map() };
        expect(await f.repository.periodTotals([m], { from: first, to: first })).toEqual(none);
        expect(await f.repository.periodTotals([], year)).toEqual(none);
      });

      it('listReadNotes は、両端を含む期間に画面で読んだ人を、ノートごとに、何日読んでも 1 人と数える。トークンでの取得と期間の外の閲覧は数えない', async () => {
        const f = await create();
        const [alice, bob] = [id(), id()];
        const [v1, v2, v3] = [id(), id(), id()];
        const [a1, a2, b1, byToken, outside] = [id(), id(), id(), id(), id()];
        const web = { channel: 'web' } as const;
        const views = [
          read(a1, alice, v1, web, '2026-12-14'),
          read(a1, alice, v1, web, '2026-12-20'),
          read(a1, alice, v2, web, '2026-12-20'),
          read(a2, alice, v1, web, '2026-12-16'),
          read(b1, bob, v3, web, '2026-12-17'),
          read(byToken, alice, v3, { channel: 'mcp', tokenId: id() }, '2026-12-17'),
          read(outside, alice, v3, web, '2026-12-13'),
          read(outside, alice, v3, web, '2026-12-21'),
        ];
        for (const v of views) await f.repository.record(v);

        const week = { from: '2026-12-14', to: '2026-12-20' };
        const byNote = (notes: ReadNote[]) =>
          notes.toSorted((a, b) => (a.noteId < b.noteId ? -1 : 1));
        expect(byNote(await f.repository.listReadNotes(week))).toEqual(
          byNote([
            { noteId: a1, ownerId: alice, readers: 2 },
            { noteId: a2, ownerId: alice, readers: 1 },
            { noteId: b1, ownerId: bob, readers: 1 },
          ]),
        );
      });

      it('渡さなかった日は集計しない。集計し直さなければ、あとから増えた記録は数に入らない', async () => {
        const f = await create();
        const [owner, alice, bob, n] = [id(), id(), id(), id()];
        const token = (on: string) => read(n, owner, alice, { channel: 'api', tokenId: id() }, on);
        const totals = async () => (await f.repository.noteTotals([n], day)).totals.get(n);
        await f.repository.record(token(day));
        await f.repository.record(token(nextDay));
        await f.repository.rollup([nextDay], startedAt);
        expect(await totals()).toEqual({ readers: 0, readersToday: 0, views: 0, aiReferences: 1 });

        await f.repository.rollup([day], startedAt);
        await f.repository.record(read(n, owner, bob));
        await f.repository.rollup([nextDay], startedAt);
        expect(await totals()).toEqual({ readers: 0, readersToday: 0, views: 0, aiReferences: 2 });
      });
    });
  });
}
