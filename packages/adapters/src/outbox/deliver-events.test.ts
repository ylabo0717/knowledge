import {
  type DomainEvent,
  deliverEvents,
  type Note,
  type NoteRepository,
  type Visibility,
} from '@knowledge/core';
import { renderNote } from '@knowledge/markdown';
import { describe, expect, it } from 'vitest';
import { MemoryAttachmentRepository } from '../attachments/memory.js';
import { MemoryBookmarkRepository } from '../bookmarks/memory.js';
import { MemoryCommentRepository } from '../comments/memory.js';
import { MemoryFeedRepository } from '../feed/memory.js';
import { MemoryFollowRepository } from '../follows/memory.js';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { MemoryLikeRepository } from '../likes/memory.js';
import { MemoryLinkCardRepository } from '../link-cards/memory.js';
import { MemoryNotificationRepository } from '../notifications/memory.js';
import { MemoryReviewRepository } from '../reviews/memory.js';
import { MemorySearchIndex } from '../search/memory.js';
import { MemorySemanticIndex } from '../search/semantic-memory.js';
import { MemorySuggestionRepository } from '../suggestions/memory.js';
import { MemoryUserRepository } from '../users/memory.js';
import { MemoryNoteViewRepository } from '../views/memory.js';
import { MemoryEventOutbox } from './memory.js';

/**
 * 受け取る側に失敗を入れたときの、配信の全体（アウトボックスと受け取る側）の振る舞い。
 * アウトボックスの実装ごとの違いは、共通テスト（contract.ts）で確かめる
 */

const start = new Date('2026-12-21T10:00:00.000+09:00');

/** 失敗を入れる。fail が true を返した呼び出しは、前か後で投げる */
function failing<A extends unknown[]>(
  call: (...args: A) => Promise<void>,
  fail: (...args: A) => boolean,
  when: 'before' | 'after' = 'before',
) {
  return async (...args: A) => {
    const broken = fail(...args);
    if (broken && when === 'before') throw new Error('受け取る側の失敗');
    await call(...args);
    if (broken) throw new Error('受け取る側の失敗');
  };
}

function setup() {
  let now = start;
  const clock = { now: () => now };
  const users = new MemoryUserRepository();
  const owner = users.insert({ handle: 'owner', displayName: '持ち主' });
  const events: DomainEvent[] = [];
  /** ノートのいまの状態。ノートのモジュールの口（findById）で読めるもの */
  const notes = new Map<string, Note>();
  const search = new MemorySearchIndex(users);
  const feed = new MemoryFeedRepository();
  const notifications = new MemoryNotificationRepository();
  const comments = new MemoryCommentRepository(users, events);
  const outbox = new MemoryEventOutbox(events, clock);
  const suggestions = new MemorySuggestionRepository(users, { forSuggestion: () => null });
  const deps = {
    outbox,
    notes: {
      findById: async (id: string) => notes.get(id) ?? null,
      // 共同編集者への通知は、この配信のテストでは作らない
      findDraftHead: async () => null,
      listAttachmentWriters: async () => [],
      listWriters: async () => [],
      listOutgoingLinks: async () => [],
      listMentions: async () => [],
    } as unknown as NoteRepository,
    attachments: new MemoryAttachmentRepository(events),
    search,
    semantic: new MemorySemanticIndex(search),
    feed,
    likes: new MemoryLikeRepository(events),
    bookmarks: new MemoryBookmarkRepository(),
    follows: new MemoryFollowRepository(users),
    comments,
    suggestions,
    reviews: new MemoryReviewRepository(users, { forSuggestion: () => null }, suggestions),
    peerReviews: { removeAll: async () => {} },
    views: new MemoryNoteViewRepository(),
    linkCards: new MemoryLinkCardRepository(),
    webOrigin: 'https://knowledge.example.com',
    notifications,
    users,
    ids: uuidV7Ids,
    clock,
  };

  /** ノートを公開する（いまの状態を変え、イベントを記録する） */
  const publish = (
    id: string,
    revision = 1,
    visibility: Visibility = 'public',
    renderedHtml = '',
  ) => {
    notes.set(id, {
      readerIds: [],
      coEditorIds: [],
      id,
      owner: { id: owner, handle: 'owner', displayName: '持ち主', disabled: false },
      published: true,
      title: `題 ${id}`,
      number: 1,
      tags: [],
      emoji: null,
      aiGenerated: false,
      visibility,
      status: 'normal',
      createdByType: 'human',
      lastEditedByType: 'human',
      createdAt: start,
      updatedAt: now,
      firstPublishedAt: now,
      body: `本文 ${revision}`,
      renderedHtml,
      headings: [],
      revision,
      deletedAt: null,
      acceptsComments: true,
      successorId: null,
    });
    events.push({
      type: 'note.published',
      noteId: id,
      revisionId: `${id}-r${revision}`,
      feed: revision === 1 ? 'new' : 'update',
      authorType: 'human',
      firstPost: false,
      shared: true,
      at: now.toISOString(),
    });
  };

  const trash = (id: string) => {
    const note = notes.get(id);
    if (note === undefined) throw new Error('ノートがない');
    notes.set(id, { ...note, deletedAt: now });
    events.push({ type: 'note.trashed', noteId: id });
  };

  return {
    deps,
    owner,
    users,
    publish,
    trash,
    deliver: () => deliverEvents(deps),
    advance: (minutes: number) => {
      now = new Date(now.getTime() + minutes * 60_000);
    },
    /** 失敗したイベントを、隔離されるまで配り直す */
    deliverUntilQuarantined: async () => {
      for (;;) {
        const [failed] = (await deliverEvents(deps)).failed;
        if (failed === undefined) throw new Error('失敗しなかった');
        if (failed.nextAttemptAt === null) return failed;
        now = failed.nextAttemptAt;
      }
    },
    feedItems: async () => (await feed.list({ limit: 10 })).items.map((i) => i.revisionId),
  };
}

describe('受け取る側が失敗したときの配信', () => {
  it('ノート A の索引の更新が失敗し続けても、ノート B の反映は同じ回に進む。A は待ち時間が過ぎるまで試さない', async () => {
    const s = setup();
    s.publish('a');
    s.publish('b');
    await s.deliver();
    s.trash('a');
    s.trash('b');
    const attempts: string[] = [];
    const remove = s.deps.search.remove.bind(s.deps.search);
    s.deps.search.remove = failing(remove, (id) => {
      attempts.push(id);
      return id === 'a';
    });

    expect(await s.deliver()).toMatchObject({
      delivered: 1,
      failed: [{ event: { type: 'note.trashed', noteId: 'a' }, attempts: 1 }],
    });
    expect(s.deps.search.noteIds()).toEqual(['a']);
    expect(await s.deliver()).toEqual({ delivered: 0, failed: [] });
    expect(attempts).toEqual(['a', 'b']);

    s.advance(1);
    await s.deliver();
    expect(attempts).toEqual(['a', 'b', 'a']);
  });

  it('公開の反映に失敗しているあいだにゴミ箱へ移しても、直ったあとの索引にノートは戻らない', async () => {
    const s = setup();
    const upsert = s.deps.search.upsert.bind(s.deps.search);
    let broken = true;
    s.deps.search.upsert = failing(upsert, () => broken);
    s.publish('a');
    expect((await s.deliver()).failed).toHaveLength(1);
    s.trash('a');
    expect(await s.deliver()).toEqual({ delivered: 0, failed: [] });

    broken = false;
    s.advance(1);
    expect(await s.deliver()).toEqual({ delivered: 2, failed: [] });
    expect(s.deps.search.noteIds()).toEqual([]);
  });

  it('隔離した公開をあとから再実行しても、先に反映した新しい状態（公開し直し・ゴミ箱）を古い内容に戻さない', async () => {
    const s = setup();
    const upsert = s.deps.search.upsert.bind(s.deps.search);
    let broken = true;
    s.deps.search.upsert = failing(upsert, () => broken);
    s.publish('a');
    s.publish('b');
    const quarantined: string[] = [];
    for (let i = 0; i < 10 && quarantined.length < 2; i++) {
      const { failed } = await s.deliver();
      quarantined.push(...failed.filter((f) => f.nextAttemptAt === null).map((f) => f.id));
      s.advance(60);
    }
    expect(quarantined).toHaveLength(2);

    // 隔離したままでも、後ろの変更は反映される
    broken = false;
    s.publish('a', 2);
    s.trash('b');
    expect(await s.deliver()).toEqual({ delivered: 2, failed: [] });
    expect(s.deps.search.document('a')?.body).toBe('本文 2');

    for (const id of quarantined) expect(await s.deps.outbox.retry(id)).toBe(true);
    expect(await s.deliver()).toEqual({ delivered: 2, failed: [] });
    expect(s.deps.search.noteIds()).toEqual(['a']);
    expect(s.deps.search.document('a')?.body).toBe('本文 2');
    // フィードは版ごとに 1 件で、隔離していた公開も取りこぼさない
    expect((await s.feedItems()).toSorted()).toEqual(['a-r1', 'a-r2', 'b-r1']);
  });

  it('フィードに足したあとで失敗して配り直しても、項目は増えない', async () => {
    const s = setup();
    const add = s.deps.feed.add.bind(s.deps.feed);
    let failures = 2;
    s.deps.feed.add = failing(add, () => failures-- > 0, 'after');
    s.publish('a');
    for (let i = 0; i < 3; i++) {
      await s.deliver();
      s.advance(60);
    }
    expect(await s.deps.outbox.status(10)).toMatchObject({ pending: 0, quarantined: 0 });
    expect(await s.feedItems()).toEqual(['a-r1']);
  });

  it('1 つのコメントの通知を一部だけ作って失敗しても、配り直しで残りを作り、同じ通知は増えない', async () => {
    const s = setup();
    const [asker, replier] = ['asker', 'replier'].map((handle) =>
      s.users.insert({ handle, displayName: handle }),
    ) as [string, string];
    s.publish('a');
    const comment = {
      noteId: 'a',
      authorType: 'human' as const,
      body: '本文',
      html: '',
      mentionedUserIds: [],
      quote: null,
      idempotency: null,
      at: start,
    };
    await s.deps.comments.add({ ...comment, id: 'c-1', parentId: null, authorId: asker });
    await s.deliver();

    // 返信の通知は、返信先の人と持ち主の 2 つ。1 つ目を作ったところで失敗させる
    const add = s.deps.notifications.add.bind(s.deps.notifications);
    let failures = 1;
    s.deps.notifications.add = failing(add, () => failures-- > 0, 'after');
    await s.deps.comments.add({ ...comment, id: 'c-2', parentId: 'c-1', authorId: replier });
    expect((await s.deliver()).failed).toHaveLength(1);
    s.advance(1);
    expect(await s.deliver()).toEqual({ delivered: 1, failed: [] });

    // 同じ時刻に作った通知どうしの順は決まっていないので、並べ直して比べる
    const recipients = new Map([
      [s.owner, '持ち主'],
      [asker, '質問した人'],
    ]);
    const pending = await s.deps.notifications.listPending(10);
    expect(
      pending.map((n) => `${n.commentId} ${n.kind} ${recipients.get(n.recipientId)}`).toSorted(),
    ).toEqual(['c-1 comment 持ち主', 'c-2 comment 持ち主', 'c-2 reply 質問した人']);
  });

  it('コメントを書いたときと編集で足したときに呼んだ人へ、1 人 1 回ずつ知らせる', async () => {
    const s = setup();
    const [author, first, added] = ['author', 'first', 'added'].map((handle) =>
      s.users.insert({ handle, displayName: handle }),
    ) as [string, string, string];
    s.publish('a');
    const comment = { body: '本文', html: '', at: start };
    await s.deps.comments.add({
      ...comment,
      id: 'c-1',
      noteId: 'a',
      parentId: null,
      authorId: author,
      authorType: 'human',
      mentionedUserIds: [first],
      quote: null,
      idempotency: null,
    });
    await s.deliver();
    await s.deps.comments.edit('c-1', {
      ...comment,
      mentionedUserIds: [first, added, s.owner],
      baseVersion: 0,
    });
    expect(await s.deliver()).toEqual({ delivered: 1, failed: [] });

    const names = new Map([
      [s.owner, '持ち主'],
      [first, '書いたとき'],
      [added, '編集で足した'],
    ]);
    const pending = await s.deps.notifications.listPending(10);
    expect(pending.map((n) => `${n.kind} ${names.get(n.recipientId)}`).toSorted()).toEqual([
      'comment 持ち主',
      'mention 書いたとき',
      'mention 編集で足した',
    ]);
  });

  it('コメントの通知を作れなくても、同じノートの非公開化とゴミ箱の反映を待たせない', async () => {
    const s = setup();
    const author = s.users.insert({ handle: 'author', displayName: 'author' });
    s.publish('a');
    await s.deliver();
    s.deps.notifications.add = async () => {
      throw new Error('通知を書けない');
    };
    await s.deps.comments.add({
      id: 'c-1',
      noteId: 'a',
      parentId: null,
      authorId: author,
      authorType: 'human',
      body: '本文',
      html: '',
      mentionedUserIds: [],
      quote: null,
      idempotency: null,
      at: start,
    });
    s.trash('a');
    expect(await s.deliver()).toMatchObject({
      delivered: 1,
      failed: [{ event: { type: 'comment.posted' } }],
    });
    expect(s.deps.search.noteIds()).toEqual([]);
  });

  it('隔離した公開を、ノートを完全に消したあとに再実行しても、索引にノートは戻らない', async () => {
    const s = setup();
    const upsert = s.deps.search.upsert.bind(s.deps.search);
    let broken = true;
    s.deps.search.upsert = failing(upsert, () => broken);
    s.publish('a');
    const { id } = await s.deliverUntilQuarantined();
    broken = false;
    s.trash('a');
    s.deps.notes.findById = async () => null;
    expect(await s.deps.outbox.retry(id)).toBe(true);
    expect((await s.deliver()).failed).toEqual([]);
    expect(s.deps.search.noteIds()).toEqual([]);
  });
});

describe('外のサイトのリンクのカード', () => {
  it('公開時の変換が付けた印から、カードにする URL を読み取る', async () => {
    const s = setup();
    const { html } = await renderNote(
      '<https://a.example.com/a_b*c?x=1&y=2#top>\n\n文の中の https://b.example.com/',
    );
    s.publish('a', 1, 'public', html);
    await s.deliver();
    expect(await s.deps.linkCards.listDue(start, 10)).toEqual([
      { url: 'https://a.example.com/a_b*c?x=1&y=2', attempts: 0 },
    ]);
  });
});
