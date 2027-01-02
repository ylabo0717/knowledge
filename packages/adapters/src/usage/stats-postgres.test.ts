import { type NotePublication, tagKey, tagKeyText, type WriterFeature } from '@knowledge/core';
import { schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq, gt } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PostgresNoteRepository } from '../notes/postgres.js';
import { describeUsageStatsRepository } from './stats-contract.js';
import type { UsageFacts } from './stats-memory.js';
import { PostgresUsageStatsRepository } from './stats-postgres.js';

/**
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる。
 */
const baseUrl = process.env.TEST_DATABASE_URL;

const id = () => crypto.randomUUID();
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
/** 日本時間の、その日の正午 */
const noon = (day: string) => new Date(`${day}T12:00:00+09:00`);

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;
  let stats: PostgresUsageStatsRepository;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
    stats = new PostgresUsageStatsRepository(testDb.db);
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  const clear = async () => {
    for (const table of [
      schema.userActiveDays,
      schema.usageEvents,
      schema.noteViews,
      schema.likes,
      schema.tagFollows,
      schema.authorFollows,
      schema.bookmarks,
      schema.comments,
      schema.noteChanges,
      schema.noteDailyStats,
      schema.noteRevisions,
      schema.attachments,
      schema.noteTags,
      schema.tags,
      schema.notes,
      schema.users,
    ]) {
      await testDb.db.delete(table);
    }
  };

  const insertUser = async (
    userId = id(),
    at = noon('2026-11-01'),
    status: 'active' | 'pending' | 'disabled' = 'active',
  ) => {
    await testDb.db.insert(schema.users).values({
      id: userId,
      email: `${userId}@example.com`,
      handle: userId,
      displayName: 'テスト 太郎',
      status,
      createdAt: at,
    });
    return userId;
  };

  const insertNote = async (
    ownerId: string,
    visibility: 'public' | 'private' = 'public',
    more: Partial<typeof schema.notes.$inferInsert> = {},
  ): Promise<string> => {
    const noteId = id();
    await testDb.db.insert(schema.notes).values({
      id: noteId,
      ownerId,
      createdByType: 'human',
      lastEditedByType: 'human',
      visibility,
      ...more,
    });
    return noteId;
  };

  const insertRevision = async (
    authorId: string,
    noteId: string,
    at: Date,
    more: Partial<typeof schema.noteRevisions.$inferInsert> = {},
  ) => {
    await testDb.db.insert(schema.noteRevisions).values({
      ...{ id: id(), noteId, number: 1, title: '題', body: '本文' },
      ...{ authorId, authorType: 'human', trigger: 'idle' },
      ...{ startedAt: at, endedAt: at, createdAt: at, charsAdded: 2, charsRemoved: 0 },
      ...more,
    });
  };

  const change = async (noteId: string, at: Date, kind = 'publish') => {
    await testDb.db.insert(schema.noteChanges).values({ noteId, kind, at });
  };

  /** 公開の確認を開く */
  const check = async (noteId: string, at: Date, day: string) => {
    await testDb.db.insert(schema.usageEvents).values({
      ...{ id: id(), userId: id(), channel: 'web', kind: 'publish_check', day },
      ...{ noteId, detail: {}, createdAt: at },
    });
  };

  /** 公開中の記事と、日ごとの読まれ方を入れる */
  const insertArticle = async (
    article: Omit<UsageFacts['articles'][number], 'days'>,
    days: UsageFacts['articles'][number]['days'],
    more: Partial<typeof schema.notes.$inferInsert> = {},
  ) => {
    const { db } = testDb;
    const { id: noteId, title, ownerId, tags, characters } = article;
    const publishedRevisionId = id();
    const note = { id: noteId, title: '下書きの題', publishedRevisionId, ...more };
    await insertNote(ownerId, 'public', note);
    const body = '字'.repeat(characters);
    await insertRevision(ownerId, noteId, noon('2026-11-01'), {
      ...{ id: publishedRevisionId, title, body },
    });
    for (const name of tags) {
      const key = tagKeyText(tagKey(name));
      await db.insert(schema.tags).values({ id: id(), key }).onConflictDoNothing();
      const [tag] = await db.select().from(schema.tags).where(eq(schema.tags.key, key));
      if (tag) await db.insert(schema.noteTags).values({ noteId, tagId: tag.id, name });
    }
    for (const { day, reads, likes, seconds } of days) {
      const counts = { readers: reads, aiReferences: 0, firstReaders: reads };
      await db.insert(schema.noteDailyStats).values({ noteId, day, ...counts });
      // 書いた人が自分で付けたいいねと、自分で開いた分は数えない
      const createdAt = noon(day);
      for (let i = 0; i < likes; i++) {
        await db.insert(schema.likes).values({ noteId, userId: id(), createdAt });
      }
      await db
        .insert(schema.likes)
        .values({ noteId, userId: ownerId, createdAt })
        .onConflictDoNothing();
      const events = seconds.map((s) => ({ ...opened(id(), day, 'search'), noteId, seconds: s }));
      const own = { ...opened(ownerId, day, 'mine'), noteId, seconds: 500 };
      await db.insert(schema.usageEvents).values([...events, own] as (typeof own)[]);
    }
  };

  /** 書く機能を 1 回使う。書く人が要るので、なければ登録する */
  const useWriterFeature = async (userId: string, day: string, feature: WriterFeature) => {
    const at = noon(day);
    const { db } = testDb;
    const [known] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
    if (known === undefined) await insertUser(userId as ReturnType<typeof id>);
    if (feature === 'attachment') {
      await db.insert(schema.attachments).values({
        ...{ id: id(), uploaderId: userId, storageKey: id(), filename: '図.png' },
        ...{ contentType: 'image/png', size: 1, sha256: '0', createdAt: at },
      });
    } else if (feature === 'daily_note') {
      await insertNote(userId, 'public', {
        dailyDate: day,
        createdAsDailyNote: true,
        title: 'シフトメモ',
        createdAt: at,
      });
      // 作った日が題の通常のノートは数えない
      await insertNote(userId, 'public', { title: '2026-12-21', createdAt: noon('2026-12-21') });
    } else {
      const noteId = await insertNote(userId);
      const more = feature === 'ai' ? { authorType: 'agent' as const } : { tags: ['社内'] };
      await insertRevision(userId, noteId, at, more);
      // タグのない、人が書いた版は、どちらにも数えない
      await insertRevision(userId, noteId, noon('2026-12-20'), { number: 2 });
    }
  };

  const opened = (userId: string | null, day: string, from: string) => ({
    id: id(),
    userId,
    channel: 'web' as const,
    kind: 'note_open' as const,
    day,
    noteId: id(),
    seconds: 1,
    detail: { from },
  });

  /** 画面での検索を 1 件記録する */
  const search = async (
    userId: string,
    at: Date,
    day: string,
    q: string | null,
    results = 3,
    channel: 'web' | 'api' = 'web',
  ) => {
    const event = { id: id(), userId, day };
    const detail = { q, place: 'page', results };
    await testDb.db
      .insert(schema.usageEvents)
      .values({ ...event, channel, kind: 'search', detail, createdAt: at });
    return event;
  };

  /** 検索の結果を開く */
  const open = async (
    { id: searchId, userId, day }: Awaited<ReturnType<typeof search>>,
    at: Date,
    on = day,
  ) => {
    await testDb.db.insert(schema.usageEvents).values({
      ...{ id: id(), userId, day: on, channel: 'web', kind: 'search_open', noteId: id() },
      ...{ searchId, detail: { rank: 1 }, createdAt: at },
    });
  };

  describeUsageStatsRepository('postgres', async (facts) => {
    await clear();
    const { db } = testDb;
    for (const { userId, day, disabled } of facts.registrations) {
      // 日本時間の日の始まり。UTC ではまだ前の日
      const at = new Date(`${day}T00:00:00+09:00`);
      await insertUser(userId as ReturnType<typeof id>, at, disabled ? 'disabled' : 'active');
    }
    if (facts.activeDays.length > 0) {
      await db.insert(schema.userActiveDays).values(facts.activeDays);
    }
    for (const { userId, day, from, count } of facts.visits) {
      const column = { direct: 'directVisits', mail: 'mailVisits', link: 'linkVisits' } as const;
      await db
        .insert(schema.userActiveDays)
        .values({
          ...{ userId, day, reads: 0, published: 0, quests: 0, found: 0 },
          [column[from]]: count,
        })
        .onConflictDoUpdate({
          target: [schema.userActiveDays.userId, schema.userActiveDays.day],
          set: { [column[from]]: count },
        });
    }
    for (const { userId, day } of facts.shared) {
      await insertNote(userId as ReturnType<typeof id>, 'public', { firstSharedAt: noon(day) });
    }
    for (const { userId, day, from, seconds = 0, own } of facts.openings) {
      const event = { ...opened(userId, day, from), seconds };
      if (own) event.noteId = (await insertNote(userId)) as typeof event.noteId;
      await db.insert(schema.usageEvents).values(event);
    }
    for (const [i, quest] of facts.quests.entries()) {
      // 探しものどうしがつながらないよう、10 分ずつ空ける
      const at = noon(quest.day).getTime() + i * 10 * MINUTE;
      const { userId, day, first, last, outcome } = quest;
      if (outcome === 'retried') await search(userId, new Date(at), day, first);
      const found = outcome === 'direct' || outcome === 'retried';
      const event = await search(
        userId,
        new Date(at + MINUTE),
        day,
        last,
        outcome === 'noResults' ? 0 : 3,
      );
      if (found) await open(event, new Date(at + 2 * MINUTE));
    }
    for (const { userId, day, ...detail } of facts.stumbles) {
      const event = { id: id(), userId, day, channel: 'web', kind: 'stumble', detail } as const;
      await db.insert(schema.usageEvents).values(event);
    }
    for (const [i, { userId, day, feature }] of facts.uses.entries()) {
      const at = { userId, createdAt: noon(day) };
      const noteId = id();
      // コメントとノートのどちらへのいいねも数えることを、交互に入れて確かめる
      if (feature === 'like' && i % 2 === 0) {
        const commentId = id();
        await db.insert(schema.comments).values({
          ...{ id: commentId, noteId, body: '読んだ', authorId: id(), authorType: 'agent' },
          createdAt: noon('2026-12-20'),
        });
        await db.insert(schema.commentLikes).values({ ...at, commentId });
      } else if (feature === 'like') await db.insert(schema.likes).values({ ...at, noteId });
      else if (feature === 'bookmark') await db.insert(schema.bookmarks).values({ ...at, noteId });
      else if (feature === 'comment') {
        const comment = { id: id(), noteId, body: '読んだ' };
        await db.insert(schema.comments).values([
          { ...comment, authorId: userId, authorType: 'human', createdAt: at.createdAt },
          // AI が書いたコメントは、人が使ったことにしない
          {
            ...comment,
            id: id(),
            authorId: userId,
            authorType: 'agent',
            createdAt: noon('2026-12-20'),
          },
        ]);
      }
      // タグと人のどちらのフォローも数えることを、交互に入れて確かめる
      else if (feature !== 'follow') await useWriterFeature(userId, day, feature);
      else if (i % 2 === 0) {
        await db.insert(schema.tagFollows).values([
          { ...at, tag: `t${i}`, name: `t${i}` },
          // ミュートはフォローに数えない
          { ...at, userId: id(), tag: `t${i}`, name: `t${i}`, muted: true },
        ]);
      } else {
        await db.insert(schema.authorFollows).values([
          { ...at, authorId: id() },
          { ...at, userId: id(), authorId: id(), muted: true },
        ]);
      }
    }
    for (const { day, outcome } of facts.checks) {
      const noteId = id();
      const at = noon(day).getTime();
      await check(noteId, new Date(at), day);
      if (outcome === 'reopened') await check(noteId, new Date(at + MINUTE), day);
      if (outcome !== 'unpublished') await change(noteId, new Date(at + 2 * MINUTE));
    }
    for (const { day, readers, reactedAfterDays } of facts.notes) {
      const ownerId = await insertUser();
      const noteId = await insertNote(ownerId, 'public', { firstSharedAt: noon(day) });
      await db
        .insert(schema.noteDailyStats)
        .values({ noteId, day, readers, aiReferences: 0, firstReaders: readers });
      if (reactedAfterDays === null) continue;
      const createdAt = new Date(noon(day).getTime() + reactedAfterDays * DAY + MINUTE);
      await db.insert(schema.likes).values({ noteId, userId: id(), createdAt });
    }
    const writers = new Set(facts.articles.map((a) => a.ownerId));
    for (const writer of writers) await insertUser(writer as ReturnType<typeof id>);
    for (const { days, ...article } of facts.articles) await insertArticle(article, days);
    for (const [i, { ownerId, byId, day }] of facts.reactions.entries()) {
      const noteId = await insertNote(ownerId);
      const reaction = { id: id(), noteId, createdAt: noon(day) };
      // いいねとコメントのどちらも数えることを、交互に入れて確かめる
      if (i % 2 === 0) await db.insert(schema.likes).values({ ...reaction, userId: byId });
      else {
        await db
          .insert(schema.comments)
          .values({ ...reaction, authorId: byId, authorType: 'human', body: '読んだ' });
      }
    }
    return stats;
  });

  it('削除したコメントしか書いていない人は、コメントした人に含めない', async () => {
    await clear();
    const [writer, remover, owner] = [await insertUser(), await insertUser(), await insertUser()];
    const noteId = await insertNote(owner, 'public');
    const comment = { noteId, authorType: 'human' as const, createdAt: noon('2026-12-10') };
    await testDb.db.insert(schema.comments).values([
      { ...comment, id: id(), authorId: writer, body: '読んだ' },
      { ...comment, id: id(), authorId: remover, body: '', deletedAt: noon('2026-12-11') },
    ]);
    const range = { from: '2026-12-01', to: '2026-12-20' };
    expect(await stats.actors(range)).toEqual([{ userId: writer, act: 'comment', during: true }]);
    expect(await stats.featureDays(range, ['comment'])).toEqual([
      expect.objectContaining({ userId: writer }),
    ]);
  });

  it('承認待ちの人は、登録した人に含めない', async () => {
    await clear();
    await insertUser(id(), noon('2026-11-01'), 'pending');
    expect(await stats.registrations()).toEqual([]);
  });

  describe('探しもののまとめ方', () => {
    beforeEach(clear);

    const day = '2026-12-10';
    const range = { from: day, to: day };
    const at = (minutes: number) => new Date(noon(day).getTime() + minutes * MINUTE);
    const outcomes = async () =>
      Object.fromEntries(
        Object.entries((await stats.searches(range, 10)).quests).filter(([, count]) => count > 0),
      );
    const wordsOf = async () => (await stats.searches(range, 10)).words.items.map((w) => w.q);

    it('前の検索から 5 分以内なら同じ探しもの。過ぎたら別に数える', async () => {
      const user = id();
      await search(user, at(0), day, 'オンボ');
      await search(user, at(5), day, 'オンボ 新人');
      await open(await search(user, at(10), day, 'オンボーディング'), at(11));
      await search(user, at(15.1), day, '出張');
      expect(await outcomes()).toEqual({ retried: 1, notOpened: 1 });
      expect((await stats.searches(range, 10)).retried.items).toEqual([
        { first: 'オンボ', found: 'オンボーディング', count: 1, people: 1 },
      ]);
    });

    it('ほかの人の検索とはつなげない。トークンでの検索と、日をまたいだ検索も別', async () => {
      const [user, other] = [id(), id()];
      await search(user, at(0), day, 'VPN');
      await open(await search(other, at(1), day, 'VPN'), at(2));
      await search(user, at(1), day, '接続', 3, 'api');
      await search(user, at(1), '2026-12-11', '接続');
      expect(await outcomes()).toEqual({ direct: 1, notOpened: 1 });
      expect(await wordsOf()).toEqual(['VPN']);
    });

    it('同じ言葉を続けて探しただけなら、言葉を変えたことにしない', async () => {
      const user = id();
      await search(user, at(0), day, 'vpn');
      await open(await search(user, at(1), day, 'VPN'), at(2));
      expect(await outcomes()).toEqual({ direct: 1 });
    });

    it('結果を開いたあとに別の言葉で探して開かなければ、見つかっていない', async () => {
      const user = id();
      await open(await search(user, at(0), day, 'VPN'), at(1));
      await search(user, at(2), day, 'VPN 証明書', 0);
      expect(await outcomes()).toEqual({ noResults: 1 });
      expect(await wordsOf()).toEqual(['VPN 証明書']);
    });

    it('探し直したあとに前の結果へ戻って開けば、前の言葉で見つかったとする', async () => {
      const user = id();
      const first = await search(user, at(0), day, 'VPN');
      await search(user, at(1), day, 'VPN 証明書', 0);
      await open(first, at(2));
      expect(await outcomes()).toEqual({ retried: 1 });
      expect(await wordsOf()).toEqual(['VPN']);
      expect((await stats.searches(range, 10)).retried).toEqual({ total: 0, items: [] });
    });

    it('検索より先に届いた「開いた」と、日をまたいで開いた分も、見つかったとする', async () => {
      const [early, late] = [id(), id()];
      await open(await search(early, at(1), day, 'VPN'), at(0.9));
      await open(await search(late, at(11 * 60 + 59), day, 'VPN'), at(12 * 60 + 1), '2026-12-11');
      expect(await outcomes()).toEqual({ direct: 2 });
    });
  });

  describe('公開の確認からの進み方', () => {
    beforeEach(clear);

    const day = '2026-12-10';
    const range = { from: day, to: day };
    const after = (days: number) => new Date(noon(day).getTime() + days * DAY);
    const none = { direct: 0, reopened: 0, unpublished: 0 };

    it('7 日を過ぎてからの公開は数えず、公開したあとの確認は開き直しに数えない', async () => {
      const [late, updated] = [id(), id()];
      await check(late, after(0), day);
      await change(late, after(7));
      await check(updated, after(0), day);
      await change(updated, after(1));
      await check(updated, after(2), '2026-12-12');
      await change(updated, after(3));
      expect(await stats.publishChecks(range)).toEqual({ ...none, direct: 1, unpublished: 1 });
    });

    it('翌日に確認を開き直して公開したノートは、はじめに開いた日の開き直しに数える', async () => {
      const noteId = id();
      await check(noteId, after(0), day);
      await check(noteId, after(1), '2026-12-11');
      await change(noteId, after(1.5));
      expect(await stats.publishChecks(range)).toEqual({ ...none, reopened: 1 });
    });

    it('期間より前に初めて確認を開いたノートは、期間に開き直しても数えない', async () => {
      const [reopened, late] = [id(), id()];
      await check(reopened, after(-3), '2026-12-07');
      await check(reopened, after(0), day);
      await change(reopened, after(0.1));
      // 7 日のうちに公開しなかったノートは、前の期間の「公開していない」に入っている
      await check(late, after(-9), '2026-12-01');
      await check(late, after(0), day);
      await change(late, after(0.1));
      expect(await stats.publishChecks(range)).toEqual(none);
      expect(await stats.publishChecks({ from: '2026-12-01', to: '2026-12-09' })).toEqual({
        ...none,
        ...{ reopened: 1, unpublished: 1 },
      });
    });

    it('前に公開したノートの確認（公開し直し）は数えない。公開範囲の変更は公開とみなさない', async () => {
      const [published, scoped] = [id(), id()];
      await change(published, after(-30));
      await check(published, after(0), day);
      await change(published, after(0.5));
      await check(scoped, after(0), day);
      await change(scoped, after(0.5), 'visibility');
      expect(await stats.publishChecks(range)).toEqual({ ...none, unpublished: 1 });
    });
  });

  describe('公開したノートの受け取られ方', () => {
    beforeEach(clear);

    const day = '2026-12-10';
    const range = { from: day, to: day };

    it('公開した日から 7 日のうちに読んだ人だけを数える', async () => {
      const ownerId = await insertUser();
      const noteId = await insertNote(ownerId, 'public', { firstSharedAt: noon(day) });
      const read = (on: string, firstReaders: number) => ({
        noteId,
        day: on,
        ...{ readers: firstReaders, aiReferences: 0, firstReaders },
      });
      await testDb.db
        .insert(schema.noteDailyStats)
        .values([read(day, 2), read('2026-12-16', 1), read('2026-12-17', 10)]);
      expect(await stats.publishedNotes(range)).toEqual([{ readers: 3, reactedAfterDays: null }]);
    });

    it('自分の反応は数えず、いいねとコメントの早いほうまでの日数を返す', async () => {
      const ownerId = await insertUser();
      const noteId = await insertNote(ownerId, 'public', { firstSharedAt: noon(day) });
      const at = (days: number) => new Date(noon(day).getTime() + days * DAY);
      await testDb.db.insert(schema.likes).values([
        { noteId, userId: ownerId, createdAt: at(0) },
        { noteId, userId: id(), createdAt: at(5) },
      ]);
      await testDb.db.insert(schema.comments).values({
        ...{ id: id(), noteId, authorId: id(), authorType: 'human', body: '読んだ' },
        createdAt: at(1.9),
      });
      expect(await stats.publishedNotes(range)).toEqual([{ readers: 0, reactedAfterDays: 1 }]);
    });

    it('期間より前に見せたノートと、いまは非公開かゴミ箱にあるノートは含めない', async () => {
      const ownerId = await insertUser();
      await insertNote(ownerId, 'public', { firstSharedAt: noon('2026-12-09') });
      await insertNote(ownerId, 'private', { firstSharedAt: noon(day) });
      await insertNote(ownerId, 'public', {
        ...{ firstSharedAt: noon(day), deletedAt: noon(day) },
      });
      await insertNote(ownerId);
      expect(await stats.publishedNotes(range)).toEqual([]);
    });
  });

  it('記事の統計に、非公開・ゴミ箱・まだ公開していないノートは含めない', async () => {
    await clear();
    const ownerId = await insertUser();
    const article = () => ({ id: id(), title: '題', ownerId, tags: ['社内'], characters: 1 });
    const days = [{ day: '2026-12-10', reads: 2, likes: 1, seconds: [] }];
    await insertArticle(article(), days);
    await insertArticle(article(), days, { visibility: 'private' });
    await insertArticle(article(), days, { deletedAt: noon('2026-12-11') });
    await insertArticle(article(), days, { publishedRevisionId: null });
    const range = { from: '2026-12-07', to: '2026-12-13' };
    expect(await stats.content(range, 10)).toMatchObject({
      ...{ published: 1, reads: 2 },
      tags: { items: [{ key: tagKey('社内'), reads: 2, notes: 1 }] },
    });
    expect(await stats.readCounts('week', range)).toEqual(
      new Map([['2026-12-07', { reads: 2, notes: 1, tags: [{ key: tagKey('社内'), reads: 2 }] }]]),
    );
    expect(await stats.tally('likes', 'week', range)).toEqual(
      new Map([['2026-12-07', { count: 1, of: 0 }]]),
    );
  });

  it('引き継いだノートを書いたことと、公開したことと、もらった反応は、最初の持ち主のものとして数える', async () => {
    await clear();
    const day = '2026-12-10';
    const range = { from: day, to: day };
    const [writer, heir] = [await insertUser(), await insertUser()];
    const noteId = await insertNote(heir, 'public', {
      ...{ originalOwnerId: writer, title: day, createdAt: noon(day), firstSharedAt: noon(day) },
    });
    await testDb.db.insert(schema.likes).values({ noteId, userId: heir, createdAt: noon(day) });
    await stats.rollup(range);

    const published = await testDb.db
      .select({ userId: schema.userActiveDays.userId })
      .from(schema.userActiveDays)
      .where(gt(schema.userActiveDays.published, 0));
    expect(published).toEqual([{ userId: writer }]);
    expect(await stats.firstReactions([writer, heir])).toEqual(new Map([[writer, day]]));
    // 引き継いだ人のいいねも、最初の持ち主が自分で付けたものではないので、もらった反応のまま
    expect(await stats.publishedNotes(range)).toEqual([{ readers: 0, reactedAfterDays: 0 }]);
  });

  it('引き継いだノートの読まれ方も、最初の持ち主が書いたものとして数える', async () => {
    await clear();
    const day = '2026-12-10';
    const range = { from: day, to: day };
    const [writer, heir] = [await insertUser(), await insertUser()];
    const article = (title: string, ownerId: string) => ({
      ...{ id: id(), title, ownerId, tags: ['手順'], characters: 1 },
    });
    await insertArticle(article('自分のまま', writer), []);
    // 引き継いだ人が、いいねを付けて 500 秒読む
    await insertArticle(article('引き継いだ', heir), [{ day, reads: 1, likes: 0, seconds: [] }], {
      originalOwnerId: writer,
    });

    const content = await stats.content(range, 10);
    expect(content).toMatchObject({ likes: 1, averageSeconds: 500 });
    expect(content.tags.items).toMatchObject([{ notes: 2, writers: 1 }]);
  });

  describe('rollup', () => {
    beforeEach(clear);

    const day = '2026-12-10';
    const nothingElse = { quests: 0, found: 0, directVisits: 0, mailVisits: 0, linkVisits: 0 };
    const range = { from: day, to: day };
    const activeDays = async () =>
      (await testDb.db.select().from(schema.userActiveDays)).toSorted((a, b) =>
        `${a.day}${a.userId}` < `${b.day}${b.userId}` ? -1 : 1,
      );

    it('読んだ数は、画面で読んだほかの人のノートの数。トークンでの取得は使った日にだけ数える', async () => {
      const [reader, agent] = [id(), id()];
      const view = (viewerId: string, on: string) => ({
        noteId: id(),
        ownerId: id(),
        viewerId,
        day: on,
      });
      await testDb.db.insert(schema.noteViews).values([
        { ...view(reader, day), channel: 'web' },
        { ...view(reader, day), channel: 'web' },
        { ...view(reader, '2026-12-11'), channel: 'web' },
        { ...view(agent, day), channel: 'mcp', tokenId: id() },
      ]);
      await stats.rollup(range);
      expect(await stats.totals(range)).toHaveLength(2);
      expect(await activeDays()).toEqual(
        expect.arrayContaining([
          { userId: reader, day, reads: 2, published: 0, ...nothingElse },
          { userId: agent, day, reads: 0, published: 0, ...nothingElse },
        ]),
      );
    });

    it('開いた回数をきっかけごとに数える。前の操作から 30 分以内に開き直した分は、メールとほかのサイトからのものだけ数える', async () => {
      const me = id();
      const visit = (userId: string, from: string, at: string) => ({
        ...opened(userId, at.slice(0, 10), from),
        ...{ kind: 'visit' as const, seconds: null, createdAt: new Date(`${at}+09:00`) },
      });
      const read = (userId: string, at: string, channel: 'web' | 'mcp' = 'web') => ({
        ...opened(userId, day, 'mine'),
        ...{ channel, createdAt: new Date(`${at}+09:00`) },
      });
      const wrote = (kind: 'publish_check' | 'stumble', at: string) => ({
        ...{ ...read(me, at), kind, seconds: null },
      });
      const counted = async (events: (typeof schema.usageEvents.$inferInsert)[]) => {
        await clear();
        await testDb.db.insert(schema.usageEvents).values(events);
        await stats.rollup(range);
        const rows = (await activeDays()).filter((d) => d.day === day);
        return rows.map((d) => [d.directVisits, d.mailVisits, d.linkVisits]);
      };
      // 30 分ちょうどは続き、30 分を超えたら別の回
      expect(
        await counted([
          visit(me, 'direct', `${day}T09:00:00`),
          visit(me, 'direct', `${day}T09:30:00`),
          visit(me, 'direct', `${day}T10:00:01`),
        ]),
      ).toEqual([[2, 0, 0]]);
      // 途中で記事を開いていれば、前に開いてから 30 分を超えていても続き。ほかの人の操作は関係ない
      expect(
        await counted([
          visit(me, 'direct', `${day}T09:00:00`),
          read(me, `${day}T09:25:00`),
          visit(me, 'direct', `${day}T09:50:00`),
        ]),
      ).toEqual([[1, 0, 0]]);
      // 開く・検索する以外の記録は、続けて使っているとみなさない
      for (const kind of ['publish_check', 'stumble'] as const) {
        expect(
          await counted([
            visit(me, 'direct', `${day}T09:00:00`),
            wrote(kind, `${day}T09:40:00`),
            visit(me, 'direct', `${day}T09:50:00`),
          ]),
        ).toEqual([[2, 0, 0]]);
      }
      const [a, b] = [id(), id()];
      expect(
        await counted([
          visit(a, 'direct', `${day}T09:00:00`),
          visit(b, 'direct', `${day}T09:10:00`),
        ]),
      ).toEqual([
        [1, 0, 0],
        [1, 0, 0],
      ]);
      // 開いた画面が一緒に送った記録が先に届いても、AI が直前に読んでいても、開いた分は数える
      expect(
        await counted([
          read(me, `${day}T08:50:00`, 'mcp'),
          read(me, `${day}T08:59:58`),
          visit(me, 'direct', `${day}T09:00:00`),
        ]),
      ).toEqual([[1, 0, 0]]);
      // メールとほかのサイトからは、続けて使っている途中でも数える
      expect(
        await counted([
          visit(me, 'direct', `${day}T09:00:00`),
          visit(me, 'mail', `${day}T09:05:00`),
          visit(me, 'mail', `${day}T09:06:00`),
          visit(me, 'link', `${day}T09:07:00`),
        ]),
      ).toEqual([[1, 2, 1]]);
      // 日をまたいで使い続けた分は、次の日に数え直さない
      expect(
        await counted([
          visit(me, 'direct', '2026-12-09T23:50:00'),
          visit(me, 'direct', `${day}T00:10:00`),
        ]),
      ).toEqual([[0, 0, 0]]);
    });

    it('画面を開いた・探した・記事を開いた・書いた・反応した人を、使った人にする。つまずきと公開の確認だけの人と、ログインの前の記録は数えない', async () => {
      const [visitor, searcher, opener, stuck] = [id(), id(), id(), id()];
      const writer = await insertUser();
      const [liker, marker, commenter, commentLiker] = [id(), id(), id(), id()];
      const { db } = testDb;
      const noteId = await insertNote(writer);
      await db
        .insert(schema.usageEvents)
        .values([
          { ...opened(visitor, day, 'search'), kind: 'visit', detail: { from: 'direct' } },
          { ...opened(searcher, day, 'search'), kind: 'search', seconds: null },
          opened(opener, day, 'mine'),
          { ...opened(stuck, day, 'search'), kind: 'stumble', seconds: null },
          { ...opened(stuck, day, 'search'), kind: 'publish_check', seconds: null },
          opened(null, day, 'search'),
        ]);
      await insertRevision(writer, noteId, noon(day));
      const at = { noteId, createdAt: noon(day) };
      await db.insert(schema.likes).values({ ...at, userId: liker });
      await db.insert(schema.bookmarks).values({ ...at, userId: marker });
      const commentId = id();
      await db
        .insert(schema.comments)
        .values({ ...at, id: commentId, authorId: commenter, authorType: 'human', body: '読んだ' });
      await db
        .insert(schema.commentLikes)
        .values({ commentId, userId: commentLiker, createdAt: noon(day) });
      await stats.rollup(range);
      expect(new Set((await activeDays()).map((d) => d.userId))).toEqual(
        new Set([visitor, searcher, opener, writer, liker, marker, commenter, commentLiker]),
      );
    });

    it('全体設定の時間帯を変えたら、その時間帯の日で、使った日と公開した日を数える', async () => {
      const { siteSettings } = schema;
      const values = { defaultEditorMode: 'live' as const, timeZone: 'America/New_York' };
      await testDb.db.insert(siteSettings).values({ ...values, updatedAt: noon(day) });
      try {
        // 日本時間では 12 月 11 日、ニューヨークでは 12 月 10 日
        const evening = new Date('2026-12-11T04:59:59Z');
        const writer = await insertUser(undefined, evening);
        await insertNote(writer, 'public', { createdAt: evening, firstSharedAt: evening });
        await stats.rollup({ from: day, to: '2026-12-11' });
        expect(await activeDays()).toMatchObject([{ userId: writer, day, published: 1 }]);
        expect(await stats.firstSharedDay()).toBe(day);
        expect(await stats.registrations()).toMatchObject([{ userId: writer, day }]);
      } finally {
        await testDb.db.delete(siteSettings);
      }
    });

    it('午前 0 時が 2 回ある日は、1 回目の 0 時からその日に数え、次の日の分は数えない', async () => {
      const { siteSettings } = schema;
      const values = { defaultEditorMode: 'live' as const, timeZone: 'Atlantic/Azores' };
      await testDb.db.insert(siteSettings).values({ ...values, updatedAt: noon(day) });
      try {
        // 2026 年 10 月 25 日は、UTC の 0 時に始まり、1 時間たつと時計が 0 時に戻る
        const [before, first, second] = [
          '2026-10-24T23:59:59Z',
          '2026-10-25T00:00:00Z',
          '2026-10-25T01:30:00Z',
        ].map((at) => new Date(at)) as [Date, Date, Date];
        for (const at of [before, first, second]) {
          await insertNote(await insertUser(undefined, at), 'public', {
            createdAt: at,
            firstSharedAt: at,
          });
        }
        const publishedOn = async (date: string) => {
          await stats.rollup({ from: date, to: date });
          return (await activeDays()).filter((d) => d.day === date && d.published > 0).length;
        };
        expect(await publishedOn('2026-10-24')).toBe(1);
        expect(await publishedOn('2026-10-25')).toBe(2);
      } finally {
        await testDb.db.delete(siteSettings);
      }
    });

    it('探しものの数と、見つかった数を数える', async () => {
      const user = id();
      await open(await search(user, noon(day), day, 'VPN'), noon(day));
      await search(user, new Date(noon(day).getTime() + 10 * MINUTE), day, '出張', 0);
      await stats.rollup(range);
      expect(await activeDays()).toEqual([
        { userId: user, day, reads: 0, published: 0, ...nothingElse, quests: 2, found: 1 },
      ]);
    });

    it('非公開で公開したノートは、あとで全員に公開した日に 1 回だけ数える。そのあと非公開に戻しても、公開し直しても変わらない', async () => {
      const writer = await insertUser();
      const noteId = id();
      const notes = new PostgresNoteRepository(testDb.db);
      const [made, shared, hidden, again] = ['2026-12-01', day, '2026-12-11', '2026-12-14'].map(
        noon,
      ) as [Date, Date, Date, Date];
      await notes.create({
        ...{ id: noteId, ownerId: writer, authorType: 'human', visibility: 'private', at: made },
        ...{ title: '題', body: '本文', tags: [], emoji: null, aiGenerated: false },
        ...{ history: { kind: 'session' }, events: [], idempotency: null },
        ...{ readerIds: [], attachmentWriters: [], inheritedWriterIds: [] },
      });
      const publish = (number: number, at: Date, share: NotePublication['share']) =>
        notes.publish(noteId, () => ({
          kind: 'publish',
          publication: {
            revision: {
              ...{ id: id(), number, authorId: writer, authorType: 'human', tokenId: null },
              ...{ startedAt: at, endedAt: at, charsAdded: 2, charsRemoved: 0, trigger: 'publish' },
              agentRevision: null,
            },
            ...{ renderedHtml: '', excerpt: '', links: [], mentions: [], headings: [] },
            ...{
              feedWorthy: false,
              lastFeedAt: null,
              share,
              access: null,
              clearOutdated: false,
              at,
              events: [],
            },
          },
        }));
      const change = (
        visibility: 'public' | 'private',
        at: Date,
        share: NotePublication['share'],
      ) =>
        notes.changeAccess(noteId, () => ({
          kind: 'write',
          change: {
            readerIds: [],
            coEditorIds: [],
            visibility,
            at,
            trash: null,
            share,
            events: [],
          },
        }));
      const days = { from: '2026-12-01', to: '2026-12-20' };
      const published = async () => {
        await stats.rollup(days);
        return (await activeDays()).filter((d) => d.published > 0);
      };
      const added = { added: 2, removed: 0 };

      await publish(1, made, null);
      expect(await published()).toEqual([]);
      expect(await stats.publishedNotes(days)).toEqual([]);

      await change('public', shared, added);
      const counted = [{ userId: writer, day, reads: 0, published: 1, ...nothingElse }];
      expect(await published()).toEqual(counted);
      expect(await stats.publishedNotes(range)).toHaveLength(1);

      await change('private', hidden, null);
      expect(await published()).toEqual(counted);
      await change('public', again, null);
      await publish(2, again, added);
      expect(await published()).toEqual(counted);
      expect(await stats.publishedNotes(days)).toHaveLength(1);
      expect(await stats.publishedNotes(range)).toHaveLength(1);
    });

    it('日の境目は日本時間で決める', async () => {
      const [before, start, end, after] = [id(), id(), id(), id()];
      const like = (userId: string, at: string) => ({
        noteId: id(),
        userId,
        createdAt: new Date(at),
      });
      await testDb.db
        .insert(schema.likes)
        .values([
          like(before, '2026-12-09T23:59:59.999+09:00'),
          like(start, '2026-12-10T00:00:00+09:00'),
          like(end, '2026-12-10T23:59:59.999+09:00'),
          like(after, '2026-12-11T00:00:00+09:00'),
        ]);
      await stats.rollup(range);
      expect((await activeDays()).map((d) => [d.userId, d.day]).toSorted()).toEqual(
        [
          [start, day],
          [end, day],
        ].toSorted(),
      );
    });

    it('作り直すと、もとの記録がなくなった人の行も消える。ほかの日は変えない', async () => {
      const [undone, kept, other] = [id(), id(), id()];
      const row = (userId: string, on: string) => ({
        userId,
        day: on,
        reads: 0,
        published: 0,
        ...nothingElse,
      });
      await testDb.db
        .insert(schema.userActiveDays)
        .values([row(undone, day), row(other, '2026-12-09')]);
      await testDb.db.insert(schema.usageEvents).values(opened(kept, day, 'search'));
      await stats.rollup(range);
      await stats.rollup(range);
      expect(await activeDays()).toEqual([row(other, '2026-12-09'), row(kept, day)]);
    });
  });
});
