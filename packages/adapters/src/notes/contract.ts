import type {
  BookRepository,
  CommentRepository,
  DomainEvent,
  DraftListQuery,
  LinkContext,
  NewRevision,
  Note,
  NoteAccessChange,
  NoteAccessDecision,
  NoteCreation,
  NoteCursor,
  NoteForUpdate,
  NoteLinkRef,
  NoteListPage,
  NoteListQuery,
  NoteOwner,
  NotePublication,
  NoteRelation,
  NoteRepository,
  NoteStatus,
  NoteSummary,
  NoteUpdate,
  NoteUpdateDecision,
  NoteUpdateHistory,
  OutgoingLink,
  PublishedBody,
  SessionClosing,
  StatusChange,
  TagCountQuery,
  TagNameCount,
  TaskNoteQuery,
  Viewer,
  Visibility,
} from '@knowledge/core';
import {
  authorSearchText,
  getAttachment,
  newAttachmentWriters,
  tagKey,
  tagOf,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { MemoryAttachmentRepository } from '../attachments/memory.js';
import { MemorySettingGroupRepository } from '../setting-groups/memory.js';
import { MemoryUserRepository } from '../users/memory.js';

/** リンク先ごとに決まったリンクのまわり。公開で渡したまわりがバックリンクに返ることを確かめるのに使う */
const contextOf = (targetId: string): LinkContext => ({
  heading: { text: '手順', anchor: '手順' },
  sentence: `${targetId} を読む。`,
});

/** purgeTrashed に渡す、消したノートごとのイベント（中核の purgeTrash と同じ） */
export const purgedEvents = (noteId: string): DomainEvent[] => [{ type: 'note.purged', noteId }];

/** 持ち主 ownerId のゴミ箱のノート id を完全に消す。due は、完全に消す予定の日時。消した数を返す */
type Purge = (
  repository: NoteRepository,
  note: { id: string; ownerId: string },
  due: Date,
) => Promise<number>;

/** 完全に消す 2 つの入口。どちらも同じ消し方をするので、消したあとの様子は同じテストで両方を確かめる */
export const purgeWays: [string, Purge][] = [
  ['purgeTrashed', (repository, _note, due) => repository.purgeTrashed(due, purgedEvents)],
  [
    'purgeTrashedNote',
    async (repository, { id, ownerId }) =>
      (await repository.purgeTrashedNote(id, ownerId, purgedEvents, 1)) === true ? 1 : 0,
  ],
];

/** 共通テストに渡すもの。ユーザーとトークンは認証のモジュールが持つので、用意する側が作る */
export interface NoteRepositoryFixture {
  books: BookRepository;
  repository: NoteRepository;
  comments: CommentRepository;
  /** ノートの持ち主にするユーザー */
  owner: NoteOwner;
  /** owner のトークンの ID。AI の版に記録する */
  tokenId: string;
  /** owner とは別のユーザー。他人のノートの扱いを確かめるのに使う */
  other: NoteOwner;
  /** 表示名を決めて、もう 1 人ユーザーを作る（書いた人の候補を確かめるのに使う）。ユーザー名はほかと重ならないもの */
  addUser(user: { displayName: string; disabled?: boolean }): Promise<NoteOwner>;
}

/**
 * ノートの保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。create はテストごとに呼ぶ。
 */
export function describeNoteRepository(name: string, create: () => Promise<NoteRepositoryFixture>) {
  describe(`NoteRepository: ${name}`, () => {
    const at = new Date('2026-11-26T10:00:00.123+09:00');
    const later = new Date('2026-11-26T10:05:00.456+09:00');
    /** 公開する時刻 */
    const publishedAt = new Date('2026-11-26T10:30:00.789+09:00');

    const creation = (
      f: NoteRepositoryFixture,
      over: Partial<NoteCreation> = {},
    ): NoteCreation => ({
      id: crypto.randomUUID(),
      ownerId: f.owner.id,
      authorType: 'human',
      title: '',
      tags: [],
      emoji: null,
      aiGenerated: false,
      body: '',
      visibility: 'public',
      at,
      history: { kind: 'empty' },
      events: [],
      idempotency: null,
      readerIds: [],
      attachmentWriters: newAttachmentWriters('', over.body ?? '', over.ownerId ?? f.owner.id),
      inheritedWriterIds: [],
      ...over,
    });

    const revision = (f: NoteRepositoryFixture, over: Partial<NewRevision>): NewRevision => ({
      id: crypto.randomUUID(),
      number: 1,
      authorId: f.owner.id,
      authorType: 'agent',
      tokenId: f.tokenId,
      startedAt: later,
      endedAt: later,
      charsAdded: 0,
      charsRemoved: 0,
      trigger: 'agent',
      agentRevision: null,
      ...over,
    });

    /** editorId の人が startedAt から続けているセッションの自動保存 */
    const autosaveBy = (editorId: string, startedAt: Date): NoteUpdateHistory => ({
      kind: 'autosave',
      session: { editorId, startedAt },
    });

    /** 独立した版を作る書き込み（over がなければ AI の書き込み）。人のセッションが開いていれば、先にその人の版にする */
    const standaloneWrite = (
      f: NoteRepositoryFixture,
      current: NoteForUpdate | null,
      over: Partial<NewRevision>,
    ): NoteUpdateHistory => {
      const number = (current?.latestRevision?.number ?? 0) + 1;
      const interrupted = current?.session
        ? revision(f, { number, authorType: 'human', tokenId: null, trigger: 'interrupted' })
        : null;
      return {
        kind: 'standalone',
        interrupted,
        revision: revision(f, { ...over, number: interrupted ? number + 1 : number }),
      };
    };

    const write = (f: NoteRepositoryFixture, over: Partial<NoteUpdate>): NoteUpdateDecision => ({
      kind: 'write',
      update: {
        version: 1,
        title: '',
        tags: [],
        emoji: null,
        aiGenerated: false,
        body: '',
        relations: [],
        filesWrittenBy: f.owner.id,
        at: later,
        history: autosaveBy(f.owner.id, later),
        events: [],
        ...over,
      },
    });

    /** update の decide に渡された内容を読むだけで、何も書かない */
    const lockedRow = async (f: NoteRepositoryFixture, id: string) => {
      let seen: NoteForUpdate | null = null;
      const { decision } = await f.repository.update(id, (current) => {
        seen = current;
        return { kind: 'conflict' };
      });
      expect(decision).toEqual({ kind: 'conflict' });
      return seen as NoteForUpdate | null;
    };

    /** 公開範囲を visibility に、読める人を readerIds に変える */
    const share = (
      f: NoteRepositoryFixture,
      id: string,
      visibility: Visibility,
      readerIds: string[],
      trash: NoteAccessChange['trash'] = null,
      coEditorIds: string[] = [],
      at = later,
    ) =>
      f.repository.changeAccess(id, () => ({
        kind: 'write',
        change: { visibility, readerIds, coEditorIds, at, trash, share: null, events: [] },
      }));

    /** 開いているセッションがあれば number の人の版にして、なければ最新の版を公開する */
    const publication = (
      f: NoteRepositoryFixture,
      noteId: string,
      over: Partial<NotePublication> & { number?: number } = {},
    ): NotePublication => {
      const { number = 1, ...rest } = over;
      const r = revision(f, {
        number,
        authorType: 'human',
        tokenId: null,
        startedAt: at,
        endedAt: later,
        trigger: 'publish',
      });
      return {
        revision: r,
        renderedHtml: '<p>公開した本文</p>',
        excerpt: '公開した本文',
        links: [],
        mentions: [],
        headings: [],
        feedWorthy: false,
        share: null,
        access: null,
        clearOutdated: false,
        at: publishedAt,
        lastFeedAt: null,
        events: [
          {
            type: 'note.published',
            noteId,
            revisionId: r.id,
            feed: null,
            authorType: 'human',
            firstPost: false,
            shared: true,
            at: publishedAt.toISOString(),
          },
        ],
        ...rest,
      };
    };

    /** targetIds へのリンク。まわりはリンク先ごとに決まった文にする */
    const linksTo = (...targetIds: string[]): OutgoingLink[] =>
      targetIds.map((targetId) => ({ targetId, context: contextOf(targetId) }));

    const publish = (f: NoteRepositoryFixture, noteId: string, p: NotePublication) =>
      f.repository.publish(noteId, () => ({ kind: 'publish', publication: p }));

    /** ノートの通し番号。まだ公開していないノートは、owner のものだけ引ける */
    const numberOf = async (f: NoteRepositoryFixture, id: string) => {
      const [summary] = await f.repository.findSummaries([id], f.owner.id);
      if (summary === undefined) throw new Error('作ったノートが読めない');
      return summary.number;
    };

    /** 人が中身を書いて作り、そのまま公開したノート */
    const published = async (
      f: NoteRepositoryFixture,
      over: Partial<NoteCreation> = {},
      p: Partial<NotePublication> = {},
    ) => {
      const c = creation(f, { title: '題', body: '本文', history: { kind: 'session' }, ...over });
      await f.repository.create(c);
      await publish(f, c.id, publication(f, c.id, p));
      return c;
    };

    /** noteId の、公開中の版に付ける関係 */
    const relationTo = (
      noteId: string,
      over: Partial<Pick<NoteRelation, 'kind' | 'condition'>> = {},
    ): NoteRelation => ({
      id: crypto.randomUUID(),
      kind: 'exception_to',
      condition: '共有ブランチに push 済みのとき',
      source: { heading: '取り消す', evidence: '打ち消すコミットを作る' },
      target: { noteId, revision: 1, heading: null, evidence: 'reset で取り消す' },
      ...over,
    });

    /** 公開したばかりのノートに関係を付けて、2 つ目の版で公開する */
    const relate = async (
      f: NoteRepositoryFixture,
      id: string,
      relations: NoteRelation[],
      p: Partial<NotePublication> = {},
    ) => {
      await f.repository.update(id, (current) => {
        if (current === null) throw new Error(`ノート ${id} がない`);
        const { title, tags, body } = current;
        return write(f, { title, tags, body, relations });
      });
      await publish(f, id, publication(f, id, { number: 2, ...p }));
    };

    /** ゴミ箱に入れる */
    const discard = (f: NoteRepositoryFixture, id: string) =>
      share(f, id, 'public', [], { deletedAt: later, purgeAfter: later });

    describe('transferNotes', () => {
      const transfer = (
        f: NoteRepositoryFixture,
        fromId: string,
        toId = f.other.id,
        actorId: string | null = null,
      ) =>
        f.repository.transferNotes({
          fromId,
          toId,
          audit: { actorId, action: 'user.notes_transferred', targetId: fromId, at: later },
          detail: (noteIds) =>
            JSON.stringify({ to: f.other.handle, count: noteIds.length, noteIds }),
        });
      const ownerOf = async (f: NoteRepositoryFixture, id: string) =>
        (await f.repository.findDraft(id))?.ownerId;

      it('公開したことのある公開ノートと指定した人だけのノートを引き継ぐ。非公開・未公開・ゴミ箱・ほかの人のノートは残す', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: '利用を終了した人', disabled: true });
        const mine = { ownerId: left.id };
        const [open, restricted, hidden, trashed, others] = [
          await published(f, mine),
          await published(f, mine),
          await published(f, mine),
          await published(f, mine),
          await published(f),
        ];
        const draft = creation(f, mine);
        await f.repository.create(draft);
        await share(f, restricted.id, 'restricted', [f.owner.id, f.other.id], null, [f.other.id]);
        await share(f, hidden.id, 'private', []);
        await share(f, trashed.id, 'public', [], { deletedAt: later, purgeAfter: publishedAt });
        await f.repository.setPinned(open.id, left.id, true);
        const before = await f.repository.latestChangeSeq();

        expect(await transfer(f, left.id)).toBe(2);
        expect((await f.repository.listPublished(f.other.id)).map((n) => n.inherited)).toEqual([
          true,
          true,
        ]);

        expect(await ownerOf(f, open.id)).toBe(f.other.id);
        expect((await f.repository.findById(open.id))?.owner.id).toBe(f.other.id);
        expect((await f.repository.findDraft(open.id))?.pinned).toBe(false);
        expect(await f.repository.findDraft(restricted.id)).toMatchObject({
          ownerId: f.other.id,
          visibility: 'restricted',
          readers: [{ id: f.owner.id }],
          coEditors: [],
        });
        for (const kept of [hidden, trashed, draft]) {
          expect(await ownerOf(f, kept.id)).toBe(left.id);
        }
        expect(await ownerOf(f, others.id)).toBe(f.owner.id);
        // 版を書いた人は変えない
        expect(await f.repository.listWriters(open.id)).toEqual([f.owner.id]);
        const changes = await f.repository.listChanges(before, 10);
        expect(changes.map(({ noteId, kind }) => [noteId, kind]).sort()).toEqual(
          [open, restricted].map(({ id }) => [id, 'visibility']).sort(),
        );
        // もう引き継ぐノートがない
        expect(await transfer(f, left.id)).toBe(0);
      });

      it('選んだノートだけを別々の後任に移し、重複、対象外、移管済みを含む要求は丸ごと断る', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: '利用を終了した人', disabled: true });
        const first = await published(f, { ownerId: left.id });
        const second = await published(f, { ownerId: left.id });
        const secret = await published(f, { ownerId: left.id });
        await share(f, secret.id, 'private', []);
        await share(f, second.id, 'restricted', [f.other.id]);
        const preview = () => f.repository.transferPreview(left.id, f.owner.id);
        const items = await preview();
        expect(items.notes).toHaveLength(2);
        const [a, b] = items.notes;
        if (!a || !b) throw new Error('対象がありません');
        expect(a.title).not.toBeNull();
        expect(b.title).toBeNull();
        const move = (numbers: number[], totalNotes: number, to = f.other) =>
          f.repository.transferNotes({
            fromId: left.id,
            toId: to.id,
            confirmed: {
              to: to.handle,
              expected: {
                count: numbers.length,
                changed: 0,
                books: 0,
                selection: { noteNumbers: numbers, bookIds: [], totalNotes, totalBooks: 0 },
              },
            },
            audit: {
              actorId: null,
              action: 'user.notes_transferred',
              targetId: left.id,
              at: later,
            },
            detail: String,
          });
        for (const invalid of [[], [a.number, a.number], [a.number, 999999]]) {
          expect(await move(invalid, 2)).toBe('transfer_changed');
          expect(await ownerOf(f, first.id)).toBe(left.id);
        }
        expect(await move([a.number], 2)).toBe(1);
        expect(await ownerOf(f, first.id)).toBe(f.other.id);
        expect(await ownerOf(f, second.id)).toBe(left.id);
        expect((await preview()).count).toBe(1);
        expect(await move([a.number], 1)).toBe('transfer_changed');
        expect(await move([b.number], 2)).toBe('transfer_changed');
        expect(await move([b.number], 1, f.owner)).toBe(1);
        expect((await preview()).count).toBe(0);
        expect(await ownerOf(f, second.id)).toBe(f.owner.id);
        expect(await ownerOf(f, secret.id)).toBe(left.id);
      });

      it('本だけを選んで移す。選ばなかった本も章のノートも元の人に残る', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: '利用を終了した人', disabled: true });
        const open = await published(f, { ownerId: left.id });
        const one = crypto.randomUUID();
        const two = crypto.randomUUID();
        for (const id of [one, two])
          await f.books.create({
            id,
            at,
            ownerId: left.id,
            idempotency: null,
            title: '同名の本',
            emoji: null,
            description: '',
            visibility: 'public',
            outline: [{ kind: 'note', id: open.id }],
          });
        const move = (bookIds: string[]) =>
          f.repository.transferNotes({
            fromId: left.id,
            toId: f.other.id,
            confirmed: {
              to: f.other.handle,
              expected: {
                count: 0,
                changed: 0,
                books: bookIds.length,
                selection: { noteNumbers: [], bookIds, totalNotes: 1, totalBooks: 2 },
              },
            },
            audit: {
              actorId: null,
              action: 'user.notes_transferred',
              targetId: left.id,
              at: later,
            },
            detail: String,
          });
        expect(await move([one, one])).toBe('transfer_changed');
        expect(await move([one, crypto.randomUUID()])).toBe('transfer_changed');
        expect(await move([one])).toBe(0);
        // 別のタブで残った本だけを選んでいても、確認した総数は 2 冊のまま
        expect(await move([two])).toBe('transfer_changed');
        expect((await f.books.findById(one))?.owner.id).toBe(f.other.id);
        expect((await f.books.findById(two))?.owner.id).toBe(left.id);
        expect(await ownerOf(f, open.id)).toBe(left.id);
      });

      it('確認した件数が一致したときだけ本も移し、引き継ぐ人が読めない章の ID と見出しを渡さない', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: '利用を終了した人', disabled: true });
        const open = await published(f, { ownerId: left.id });
        const hidden = await published(f, { ownerId: left.id });
        const restricted = await published(f);
        await share(f, hidden.id, 'private', []);
        await share(f, restricted.id, 'restricted', [left.id]);
        const id = crypto.randomUUID();
        const kept = [
          { kind: 'heading', title: '残す' },
          { kind: 'note', id: open.id },
        ] as const;
        await f.books.create({
          id,
          at,
          ownerId: left.id,
          idempotency: null,
          title: '本',
          emoji: null,
          description: '',
          visibility: 'public',
          outline: [
            ...kept,
            { kind: 'heading', title: '秘密' },
            { kind: 'note', id: hidden.id },
            { kind: 'note', id: restricted.id },
          ],
        });
        const expected = await f.repository.transferPreview(left.id, f.other.id);
        expect(expected).toMatchObject({ count: 1, changed: 0, books: 1, publicBooks: [{ id }] });
        const move = (books: number) =>
          f.repository.transferNotes({
            fromId: left.id,
            toId: f.other.id,
            confirmed: { to: f.other.handle, expected: { ...expected, books } },
            audit: {
              actorId: null,
              action: 'user.notes_transferred',
              targetId: left.id,
              at: later,
            },
            detail: String,
          });
        expect(await move(0)).toBe('transfer_changed');
        expect(await ownerOf(f, open.id)).toBe(left.id);
        expect((await f.books.findById(id))?.owner.id).toBe(left.id);
        const before = await f.books.findById(id);
        expect(await move(1)).toBe('book_access_denied');
        expect(await f.books.findById(id)).toEqual(before);
        expect(await ownerOf(f, open.id)).toBe(left.id);
        // 元の持ち主が非公開の章を外しても、ほかの人が指定した読者だけの章が残る
        await f.books.update(
          id,
          1,
          {
            title: '本',
            emoji: null,
            description: '',
            visibility: 'public',
            outline: [...kept, { kind: 'note', id: restricted.id }],
          },
          later,
        );
        expect(await move(1)).toBe('book_access_denied');
        await f.books.update(
          id,
          2,
          { title: '本', emoji: null, description: '', visibility: 'public', outline: [...kept] },
          later,
        );
        expect(await move(1)).toBe(1);
        expect((await f.books.findById(id))?.outline).toEqual(kept);
        expect((await f.books.findById(id))?.owner.id).toBe(f.other.id);
        expect(await ownerOf(f, hidden.id)).toBe(left.id);
        expect(await f.repository.transferPreview(left.id, f.other.id)).toMatchObject({
          count: 0,
          changed: 0,
          books: 0,
        });
      });

      /** 見せていない版 1、見せて公開した版 2、公開していない版 3 と、書きかけ（版 4 になる）があるノート */
      const unfinished = async (f: NoteRepositoryFixture, ownerId: string, file: string) => {
        const c = await published(f, { ownerId, title: '1 の題', body: '版 1' });
        const save = (version: number, body: string) =>
          f.repository.update(c.id, () =>
            write(f, {
              version,
              title: '題',
              tags: ['公開'],
              body,
              history: autosaveBy(ownerId, later),
            }),
          );
        await save(1, '版 2');
        const shared = publication(f, c.id, { number: 2, share: { added: 3, removed: 0 } });
        await publish(f, c.id, shared);
        await f.repository.update(c.id, (current) =>
          write(f, { version: 2, body: '版 3', history: standaloneWrite(f, current, {}) }),
        );
        await f.repository.update(c.id, () =>
          write(f, {
            version: 3,
            title: '書きかけの題',
            tags: ['秘密'],
            emoji: '🤫',
            body: `書きかけ ![](/files/${file}/zu.png)`,
            filesWrittenBy: ownerId,
            history: autosaveBy(ownerId, later),
          }),
        );
        return c;
      };
      const numbersOf = async (f: NoteRepositoryFixture, id: string) =>
        (await f.repository.listRevisions(id, 'all')).map((r) => r.number);
      /** 前の持ち主の側に残った、未公開のノート */
      const leftWith = async (f: NoteRepositoryFixture, userId: string) =>
        (await f.repository.listDrafts({ userId, state: 'all', limit: 5 })).drafts;

      it('公開していない変更と見せていない版は引き継がず、前の持ち主の未公開のノートに残す', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: 'やめた人', disabled: true });
        const file = crypto.randomUUID();
        const c = await unfinished(f, left.id, file);
        await share(f, c.id, 'restricted', [f.owner.id], null, [f.owner.id]);
        expect(await transfer(f, left.id)).toBe(1);

        expect(await f.repository.findDraft(c.id)).toMatchObject({
          ownerId: f.other.id,
          title: '題',
          tags: ['公開'],
          emoji: null,
          body: '版 2',
          version: 4,
          editing: null,
          publishedRevision: 2,
          hasUnpublishedChanges: false,
          hasUnpublishedAgentEdits: false,
          lastEditedByType: 'human',
        });
        expect(await numbersOf(f, c.id)).toEqual([2]);
        expect(await f.repository.findRevision(c.id, 3, 'all')).toBeNull();
        const attachment = { id: file, uploaderId: left.id };
        expect(await f.repository.isAttachmentListedFor(attachment, f.other.id)).toBe(false);
        // 公開中の版に残る文を書いた人として、消えない
        expect((await f.repository.listWriters(c.id)).sort()).toEqual([f.owner.id]);

        const [kept, ...rest] = await leftWith(f, left.id);
        expect(rest).toEqual([]);
        if (!kept) throw new Error('前の持ち主に何も残っていない');
        expect(kept).toMatchObject({
          ownerId: left.id,
          title: '書きかけの題',
          tags: ['秘密'],
          emoji: '🤫',
          version: 3,
          visibility: 'restricted',
          publishedRevision: null,
          hasUnpublishedChanges: true,
          coEditors: [{ id: f.owner.id }],
          editing: { editor: { id: left.id } },
        });
        expect(await numbersOf(f, kept.id)).toEqual([3, 1]);
        // トークンが版 3 を書く前の版 2 は、ここにない。戻すときに、空か版 1 まで戻してしまわないようにする
        expect(await f.repository.listTokenWrites(left.id, f.tokenId, null)).toMatchObject([
          { id: kept.id, latestRevision: 3, revisionBefore: 1, beforeMoved: true },
        ]);
        expect(await lockedRow(f, kept.id)).toMatchObject({
          body: expect.stringContaining('書きかけ'),
          latestRevision: { number: 3, body: '版 3' },
        });
        expect(await f.repository.isAttachmentListedFor(attachment, left.id)).toBe(true);
        // 続けて書いても、移した版と番号が重ならない
        await f.repository.update(c.id, (current) =>
          write(f, { version: 5, body: '次', history: standaloneWrite(f, current, {}) }),
        );
        expect(await numbersOf(f, c.id)).toEqual([3, 2]);
        expect(await transfer(f, left.id)).toBe(0);
      });

      it('変更がなく見せていない版だけがあるノートは、その版を本人だけのノートに残し、番号もバージョンも変えない', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: 'やめた人', disabled: true });
        const c = await published(f, { ownerId: left.id, body: '版 1' });
        await f.repository.update(c.id, () =>
          write(f, { title: '題', body: '版 2', history: autosaveBy(left.id, later) }),
        );
        await publish(f, c.id, publication(f, c.id, { number: 2 }));
        await share(f, c.id, 'restricted', [], null, [f.owner.id]);
        expect(await transfer(f, left.id)).toBe(1);
        expect(await numbersOf(f, c.id)).toEqual([2]);
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          version: 1,
          hasUnpublishedChanges: false,
          coEditors: [{ id: f.owner.id }],
        });
        const [kept] = await leftWith(f, left.id);
        if (!kept) throw new Error('前の持ち主に何も残っていない');
        expect(kept).toMatchObject({
          title: '題',
          visibility: 'private',
          coEditors: [],
          editing: null,
        });
        expect(await numbersOf(f, kept.id)).toEqual([1]);
        // 見せていない版がそのまま下書きになる。公開中の版や、その人が書いていない版を作らない
        expect(await lockedRow(f, kept.id)).toMatchObject({
          body: '版 1',
          session: null,
          latestRevision: { number: 1, body: '版 1' },
        });
      });

      it('見せた過去の版はすべて引き継ぎ、内容を変えずに開いたままの編集セッションは閉じる', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: 'やめた人', disabled: true });
        const shared = { added: 3, removed: 0 };
        const c = await published(f, { ownerId: left.id, body: '版 1' }, { share: shared });
        await publish(f, c.id, publication(f, c.id, { number: 2, share: shared }));
        await f.repository.update(c.id, () =>
          write(f, { title: '題', body: '版 1', history: autosaveBy(left.id, later) }),
        );
        expect(await lockedRow(f, c.id)).toMatchObject({ session: { editorId: left.id } });
        expect(await transfer(f, left.id)).toBe(1);
        expect(await lockedRow(f, c.id)).toMatchObject({ body: '版 1', session: null });
        expect(await numbersOf(f, c.id)).toEqual([2, 1]);
        expect(await leftWith(f, left.id)).toEqual([]);
      });

      it('トークンの版のあいだにあった人の版だけが引き継がれたら、残した版のトークンの書き込みは、前の内容がないものとして返す', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: 'やめた人', disabled: true });
        const c = await published(f, { ownerId: left.id, body: '版 1' });
        const byToken = (body: string) =>
          f.repository.update(c.id, (current) =>
            write(f, { body, history: standaloneWrite(f, current, {}) }),
          );
        await byToken('版 2');
        await publish(f, c.id, publication(f, c.id, { number: 3 }));
        await byToken('版 4');
        await share(f, c.id, 'restricted', [], null, []);
        expect(await transfer(f, left.id)).toBe(1);
        const [kept] = await leftWith(f, left.id);
        if (!kept) throw new Error('前の持ち主に何も残っていない');
        expect(await numbersOf(f, kept.id)).toEqual([4, 2, 1]);
        expect(await f.repository.listTokenWrites(left.id, f.tokenId, null)).toMatchObject([
          { id: kept.id, latestRevision: 4, revisionBefore: 1, beforeMoved: true },
        ]);
      });

      it('findOwnedIds は、ids のうち、いまの持ち主がその人のノートだけを、公開範囲によらず、ゴミ箱のものも返す', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: 'やめた人', disabled: true });
        const mine = await published(f);
        const unpublished = creation(f, { visibility: 'private' });
        await f.repository.create(unpublished);
        const trashed = await published(f);
        await discard(f, trashed.id);
        const others = await published(f, { ownerId: f.other.id });
        const moved = await published(f, { ownerId: left.id });
        const ids = [mine, unpublished, trashed, others, moved].map(({ id }) => id);
        const ownedBy = async (userId: string) =>
          (
            await f.repository.findOwnedIds([...ids, crypto.randomUUID(), 'not-a-uuid'], userId)
          ).sort();
        const own = [mine.id, unpublished.id, trashed.id].sort();
        expect(await ownedBy(f.owner.id)).toEqual(own);
        expect(await ownedBy(f.other.id)).toEqual([others.id]);
        expect(await transfer(f, left.id)).toBe(1);
        expect(await ownedBy(f.other.id)).toEqual([others.id, moved.id].sort());
        expect(await f.repository.findOwnedIds([], f.owner.id)).toEqual([]);
      });

      it('版を分けても、どちらのノートにも、分ける前のすべての版を書いた人を残す', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: 'やめた人', disabled: true });
        const ofHidden = await f.addUser({ displayName: '見せていない版だけを書いた人' });
        const ofShown = await f.addUser({ displayName: '公開中の版だけを書いた人' });
        const c = creation(f, { ownerId: left.id, body: '版 1', history: { kind: 'session' } });
        await f.repository.create(c);
        for (const [number, writer] of [
          [1, ofHidden],
          [2, ofShown],
        ] as const) {
          const { revision, ...rest } = publication(f, c.id, { number });
          if (revision === null) throw new Error('版がない');
          await publish(f, c.id, { ...rest, revision: { ...revision, authorId: writer.id } });
        }
        await f.repository.update(c.id, () =>
          write(f, { body: '書きかけ', history: autosaveBy(left.id, later) }),
        );
        expect(await transfer(f, left.id)).toBe(1);
        const [kept] = await leftWith(f, left.id);
        if (!kept) throw new Error('前の持ち主に何も残っていない');
        expect([await numbersOf(f, c.id), await numbersOf(f, kept.id)]).toEqual([[2], [1]]);
        const both = [ofHidden.id, ofShown.id].sort();
        // 移した版の文は公開中の版にも、公開中の版の文は移した書きかけにも、残っていることがある
        for (const id of [c.id, kept.id]) {
          expect((await f.repository.listWriters(id)).sort()).toEqual(both);
        }
      });

      it('もとから共同編集者だった人には、書きかけも版もそのまま引き継ぐ', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: 'やめた人', disabled: true });
        const c = await unfinished(f, left.id, crypto.randomUUID());
        await share(f, c.id, 'public', [], null, [f.other.id]);
        expect(await transfer(f, left.id)).toBe(1);
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          ownerId: f.other.id,
          title: '書きかけの題',
          editing: { editor: { id: left.id } },
        });
        expect(await numbersOf(f, c.id)).toEqual([3, 2, 1]);
        expect(await leftWith(f, left.id)).toEqual([]);
      });

      it('いくつものノートをまとめて引き継いでも、残す中身を取り違えない', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: 'やめた人', disabled: true });
        const files = [crypto.randomUUID(), crypto.randomUUID()];
        const made = [];
        for (const file of files) made.push(await unfinished(f, left.id, file));
        const plain = await published(f, { ownerId: left.id });
        expect(await transfer(f, left.id)).toBe(3);
        for (const { id } of [...made, plain]) expect(await ownerOf(f, id)).toBe(f.other.id);
        const kept = await leftWith(f, left.id);
        expect(kept).toHaveLength(2);
        const bodies = await Promise.all(
          kept.map(async ({ id }) => (await lockedRow(f, id))?.body),
        );
        for (const file of files) {
          expect(bodies.filter((body) => body?.includes(file))).toHaveLength(1);
        }
      });

      it('前の持ち主が書き入れたファイルは、引き継いだあとも読める', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: '利用を終了した人', disabled: true });
        const file = crypto.randomUUID();
        await published(f, { ownerId: left.id, body: `![](/files/${file}/zu.png)` });
        expect(await transfer(f, left.id)).toBe(1);
        const attachment = { id: file, uploaderId: left.id };
        expect(await f.repository.isAttachmentListedFor(attachment, f.owner.id)).toBe(true);
      });

      it('引き継いだだけでは、そのあとに使い始めた人の未読に入らない', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: '利用を終了した人', disabled: true });
        await published(f, { ownerId: left.id }, { at });
        expect(await transfer(f, left.id)).toBe(1);
        const handed = { readableBy: f.owner.id, publishedOnly: true, ownerHandle: f.other.handle };
        expect(await f.repository.listIds(handed)).toHaveLength(1);
        const unread = { readNoteIds: [], since: later };
        expect(await f.repository.listIds({ ...handed, unread })).toEqual([]);
      });

      it('引き継いだ今日のメモは、引き継ぎ先の同じ日のメモと重ならない', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: '利用を終了した人', disabled: true });
        const dailyDate = '2026-11-26';
        await published(f, { ownerId: left.id, dailyDate });
        const own = await published(f, { ownerId: f.other.id, dailyDate });
        expect(await transfer(f, left.id)).toBe(1);
        const page = await f.repository.listDrafts({
          userId: f.other.id,
          state: 'all',
          dailyDate,
          limit: 5,
        });
        expect(page.drafts).toMatchObject([{ id: own.id, dailyDate }]);
      });

      it('作成の要求の Idempotency-Key は引き継がない。引き継いだ人の同じ key と重ならない', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: '利用を終了した人', disabled: true });
        const idempotency = { key: 'k', fingerprint: 'x' };
        await published(f, { ownerId: left.id, idempotency });
        await published(f, { ownerId: f.other.id, idempotency });
        expect(await transfer(f, left.id)).toBe(1);
      });

      it('無効でない人のノートと、無効な人への引き継ぎと、管理者でない人の操作は断り、何も変えない', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: '利用を終了した人', disabled: true });
        const gone = await f.addUser({ displayName: 'もう 1 人', disabled: true });
        const [note, active] = [await published(f, { ownerId: left.id }), await published(f)];
        expect(await transfer(f, f.owner.id)).toBe('owner_not_disabled');
        expect(await transfer(f, left.id, gone.id)).toBe('recipient_not_active');
        expect(await transfer(f, left.id, f.other.id, f.owner.id)).toBe('actor_not_admin');
        expect(await ownerOf(f, note.id)).toBe(left.id);
        expect(await ownerOf(f, active.id)).toBe(f.owner.id);
      });
    });

    describe('create と findById・findDraft', () => {
      it('作ったノートは下書きで、findDraft で読める。公開するまで findById は null', async () => {
        const f = await create();
        const c = creation(f, {
          title: '設計メモ',
          tags: ['設計', 'api'],
          emoji: '📘',
          aiGenerated: true,
          body: '# 見出し',
          visibility: 'private',
          history: { kind: 'session' },
        });
        const created = await f.repository.create(c);
        expect(await f.repository.findById(c.id)).toBeNull();
        // 作成の結果の下書きは、作ったのと同じトランザクションで読んだもの
        expect(created).toEqual({ kind: 'created', draft: await f.repository.findDraft(c.id) });
        expect(await f.repository.findDraft(c.id)).toEqual({
          id: c.id,
          trashGeneration: 0,
          ownerId: f.owner.id,
          visibility: 'private',
          readers: [],
          coEditors: [],
          editing: { generation: 0, editor: f.owner, startedAt: at, lastEditedAt: at },
          deletedAt: null,
          title: '設計メモ',
          tags: ['設計', 'api'],
          emoji: '📘',
          aiGenerated: true,
          body: '# 見出し',
          relations: [],
          relationsChanged: false,
          version: 0,
          publishedRevision: null,
          hasUnpublishedChanges: true,
          hasUnpublishedAgentEdits: false,
          pinned: false,
          acceptsComments: true,
          status: 'normal',
          createdByType: 'human',
          lastEditedByType: 'human',
          updatedAt: at,
        });
      });

      it('空で作ったノートには、公開するものがない', async () => {
        const f = await create();
        const c = creation(f);
        await f.repository.create(c);
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          title: '',
          body: '',
          publishedRevision: null,
          hasUnpublishedChanges: false,
        });
      });

      it('AI の版を伴って作ったノートも、公開するまで下書きで、最新の版は版 1', async () => {
        const f = await create();
        const c = creation(f, {
          authorType: 'agent',
          title: 'AI のメモ',
          body: '本文',
          history: { kind: 'revision', revision: revision(f, { startedAt: at, endedAt: at }) },
        });
        await f.repository.create(c);
        expect(await f.repository.findById(c.id)).toBeNull();
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          publishedRevision: null,
          hasUnpublishedChanges: true,
          lastEditedByType: 'agent',
        });
        expect(await lockedRow(f, c.id)).toMatchObject({
          session: null,
          latestRevision: { number: 1, body: '本文', authorType: 'agent' },
          publishedRevision: null,
        });
      });

      it('作ったあとにほかの画面が書き換えても、作成の結果の下書きは作ったときのまま', async () => {
        const f = await create();
        const c = creation(f, { title: '題', body: 'A', history: { kind: 'session' } });
        // 作ったあとに下書きを読み直す実装では、その間にほかの画面の保存が入る
        const findDraft = f.repository.findDraft.bind(f.repository);
        let interleaved = false;
        f.repository.findDraft = async (id) => {
          if (!interleaved) {
            interleaved = true;
            await f.repository.update(c.id, () => write(f, { version: 1, title: '題', body: 'B' }));
          }
          return findDraft(id);
        };
        expect(await f.repository.create(c)).toMatchObject({
          kind: 'created',
          draft: { body: 'A', version: 0 },
        });
      });

      it('存在しない ID や形の正しくない ID は、例外にせず null を返す', async () => {
        const f = await create();
        for (const id of [crypto.randomUUID(), 'not-a-uuid', '', '1; drop table notes']) {
          expect(await f.repository.findById(id)).toBeNull();
          expect(await f.repository.findDraft(id)).toBeNull();
        }
      });
    });

    it('同じ人が同じ日の今日のメモを同時に作っても、先の原稿を残す', async () => {
      const f = await create();
      const dailyDate = '2026-11-26';
      const results = await Promise.all(
        ['朝', '夜'].map((title) => f.repository.create(creation(f, { title, dailyDate }))),
      );
      expect(results.map((r) => r.kind).sort()).toEqual(['created', 'daily_exists']);
      expect(results[0]?.draft).toEqual(results[1]?.draft);
    });

    describe('create の Idempotency-Key', () => {
      /** AI が key を付けて作るノート。版とイベントを伴う */
      const keyed = (f: NoteRepositoryFixture, key: string, over: Partial<NoteCreation> = {}) => {
        const id = crypto.randomUUID();
        const r = revision(f, { startedAt: at, endedAt: at });
        return creation(f, {
          id,
          authorType: 'agent',
          title: '題',
          body: '本文',
          history: { kind: 'revision', revision: r },
          events: [{ type: 'note.revision_created', noteId: id, revisionId: r.id }],
          idempotency: { key, fingerprint: `fp-${id}` },
          ...over,
        });
      };

      it('同じ持ち主が同じ key で作ると、何も書かずに先のノートの指紋といまの下書きを返す', async () => {
        const f = await create();
        const key = crypto.randomUUID();
        const first = keyed(f, key);
        expect(await f.repository.create(first)).toMatchObject({ kind: 'created' });
        const before = await f.repository.findDraft(first.id);

        const again = keyed(f, key, { title: '別の題', body: '別の本文' });
        expect(await f.repository.create(again)).toEqual({
          kind: 'exists',
          fingerprint: first.idempotency?.fingerprint,
          draft: before,
          trashed: false,
        });
        expect(await f.repository.findDraft(again.id)).toBeNull();
        expect(await f.repository.findDraft(first.id)).toEqual(before);
        expect(await lockedRow(f, first.id)).toMatchObject({
          latestRevision: { number: 1, body: '本文' },
        });
      });

      it('先のノートがゴミ箱にあれば、そうと分かるように返す', async () => {
        const f = await create();
        const key = crypto.randomUUID();
        const first = keyed(f, key);
        await f.repository.create(first);
        await f.repository.changeAccess(first.id, () => ({
          kind: 'write',
          change: {
            visibility: 'public',
            readerIds: [],
            coEditorIds: [],
            at: later,
            trash: { deletedAt: later, purgeAfter: later },
            share: null,
            events: [],
          },
        }));
        expect(await f.repository.create(keyed(f, key))).toMatchObject({
          kind: 'exists',
          fingerprint: first.idempotency?.fingerprint,
          draft: { id: first.id },
          trashed: true,
        });
      });

      it('ほかの人は同じ key でも別に作れる', async () => {
        const f = await create();
        const key = crypto.randomUUID();
        const mine = keyed(f, key);
        const theirs = keyed(f, key, {
          ownerId: f.other.id,
          authorType: 'human',
          history: { kind: 'session' },
          events: [],
        });
        for (const c of [mine, theirs]) {
          expect(await f.repository.create(c)).toMatchObject({ kind: 'created' });
        }
        expect(await f.repository.findDraft(mine.id)).toMatchObject({ ownerId: f.owner.id });
        expect(await f.repository.findDraft(theirs.id)).toMatchObject({ ownerId: f.other.id });
      });

      it('key のない作成は、同じ中身でも毎回作る', async () => {
        const f = await create();
        const notes = [creation(f, { title: '題' }), creation(f, { title: '題' })];
        for (const c of notes)
          expect(await f.repository.create(c)).toMatchObject({ kind: 'created' });
        for (const c of notes) expect(await f.repository.findDraft(c.id)).not.toBeNull();
      });

      it('同じ key の作成が同時に届いても、作るのは 1 つで、もう一方はそのノートを返す', async () => {
        const f = await create();
        const key = crypto.randomUUID();
        const racing = [keyed(f, key), keyed(f, key)];
        const results = await Promise.all(racing.map((c) => f.repository.create(c)));

        const winner = racing.find((_, i) => results[i]?.kind === 'created');
        if (winner === undefined) throw new Error('どちらも作らなかった');
        const loser = racing.find((c) => c !== winner);
        expect(results.filter((r) => r.kind === 'created')).toHaveLength(1);
        expect(results).toContainEqual({
          kind: 'exists',
          fingerprint: winner.idempotency?.fingerprint,
          draft: await f.repository.findDraft(winner.id),
          trashed: false,
        });
        expect(await f.repository.findDraft(loser?.id ?? '')).toBeNull();
      });
    });

    describe('update', () => {
      it('ロックして読んだノートの内容を decide に渡す', async () => {
        const f = await create();
        const c = creation(f, {
          title: '設計メモ',
          tags: ['設計'],
          body: '本文',
          visibility: 'private',
          history: { kind: 'session' },
        });
        await f.repository.create(c);
        expect(await lockedRow(f, c.id)).toEqual({
          sessionGeneration: 0,
          trashGeneration: 0,
          ownerId: f.owner.id,
          visibility: 'private',
          readers: [],
          coEditors: [],
          deletedAt: null,
          version: 0,
          title: '設計メモ',
          tags: ['設計'],
          emoji: null,
          aiGenerated: false,
          body: '本文',
          relations: [],
          session: { editorId: f.owner.id, startedAt: at, lastEditedAt: at },
          latestRevision: null,
          publishedRevision: null,
          sharedRevision: null,
          lastFeedAt: null,
        });
      });

      it('版のあるノートでは、最新の版の ID・番号・本文・書いた人の種類を渡す', async () => {
        const f = await create();
        const r = revision(f, { startedAt: at, endedAt: at });
        const c = creation(f, {
          authorType: 'agent',
          body: 'AI の本文',
          history: { kind: 'revision', revision: r },
        });
        await f.repository.create(c);
        expect(await lockedRow(f, c.id)).toMatchObject({
          session: null,
          latestRevision: { id: r.id, number: 1, body: 'AI の本文', authorType: 'agent' },
        });
      });

      it('ノートがないか ID の形が正しくなければ、decide に null を渡し、その決定を返す', async () => {
        const f = await create();
        for (const id of [crypto.randomUUID(), 'not-a-uuid']) {
          let seen: NoteForUpdate | null | undefined;
          const result = await f.repository.update(id, (current) => {
            seen = current;
            return { kind: 'not_found' };
          });
          expect(result).toEqual({ decision: { kind: 'not_found' }, draft: null });
          expect(seen).toBeNull();
        }
      });

      it('自動保存は、下書きを上書きしてバージョン番号を上げ、版は作らずに編集セッションを開く', async () => {
        const f = await create();
        const c = creation(f);
        await f.repository.create(c);
        const decision = write(f, { title: '題', body: '本文' });
        const result = await f.repository.update(c.id, () => decision);
        // 書いたあとの下書きを、同じトランザクションで読んで返す
        expect(result).toEqual({ decision, draft: await f.repository.findDraft(c.id) });

        expect(await f.repository.findDraft(c.id)).toMatchObject({
          title: '題',
          body: '本文',
          version: 1,
          hasUnpublishedChanges: true,
          updatedAt: later,
        });
        expect(await lockedRow(f, c.id)).toMatchObject({
          version: 1,
          session: { editorId: f.owner.id, startedAt: later, lastEditedAt: later },
          latestRevision: null,
        });
      });

      it('続けて書き込んでも、それぞれ自分が書いた下書きを返す（あとの書き込みの内容を返さない）', async () => {
        const f = await create();
        const c = creation(f);
        await f.repository.create(c);
        // ロックした行のバージョン番号を 1 つ上げて、本文を書く
        const next = (body: string) =>
          f.repository.update(c.id, (current) =>
            write(f, { version: (current?.version ?? 0) + 1, title: '題', body }),
          );
        const results = await Promise.all(['A', 'B'].map(next));
        for (const [i, body] of ['A', 'B'].entries()) {
          const result = results[i];
          if (result?.decision.kind !== 'write') throw new Error('書き込みになっていない');
          expect(result.draft).toMatchObject({ version: result.decision.update.version, body });
        }
        expect(results.map((r) => r.draft?.version).toSorted()).toEqual([1, 2]);
      });

      it('公開・公開範囲の変更と自動保存を続けても、それぞれ自分が決めたときの下書きを返す', async () => {
        const f = await create();
        const c = creation(f, { title: '題', body: '本文', history: { kind: 'session' } });
        await f.repository.create(c);
        const autosave = (body: string) =>
          f.repository.update(c.id, (current) =>
            write(f, { version: (current?.version ?? 0) + 1, title: '題', body }),
          );
        // 公開も公開範囲の変更もバージョン番号を変えないので、返す下書きのバージョン番号は decide に渡された行と同じ
        const seen: number[] = [];
        const [publishing, first] = await Promise.all([
          f.repository.publish(c.id, (current) => {
            seen.push(current?.version ?? -1);
            return { kind: 'publish', publication: publication(f, c.id) };
          }),
          autosave('A'),
        ]);
        const [changing, second] = await Promise.all([
          f.repository.changeAccess(c.id, (current) => {
            seen.push(current?.version ?? -1);
            return {
              kind: 'write',
              change: {
                visibility: 'private',
                readerIds: [],
                coEditorIds: [],
                at: later,
                trash: null,
                share: null,
                events: [],
              },
            };
          }),
          autosave('B'),
        ]);
        expect(publishing.draft).toMatchObject({ version: seen[0], publishedRevision: 1 });
        expect(changing.draft).toMatchObject({ version: seen[1], visibility: 'private' });
        expect(first.draft).toMatchObject({ version: 1, body: 'A' });
        expect(second.draft).toMatchObject({ version: 2, body: 'B' });
      });

      it('公開したあとの自動保存は、公開中の内容を変えない', async () => {
        const f = await create();
        const c = await published(f, { title: '公開した題', body: '公開した本文' });
        const before = await f.repository.findById(c.id);
        await f.repository.update(c.id, () =>
          write(f, { title: '書きかけの題', body: '書きかけ' }),
        );
        expect(await f.repository.findById(c.id)).toEqual(before);
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          title: '書きかけの題',
          body: '書きかけ',
          publishedRevision: 1,
          hasUnpublishedChanges: true,
        });
      });

      // どの書き込みで番号がどう決まるかは、中核の agent-edits.oracle.test.ts が調べる
      it.each([
        { agentRevision: null, body: '直した本文', edited: false },
        { agentRevision: 1, body: '直した本文', edited: false },
        { agentRevision: 2, body: '直した本文', edited: true },
        { agentRevision: 2, body: '公開した本文', edited: false },
      ])(
        '最新の版に残る AI の書き込みが公開中の版より新しく、内容も違うときだけ、公開のあとに AI が書いたとする（$agentRevision・$body）',
        async ({ agentRevision, body, edited }) => {
          const f = await create();
          const c = await published(f, { title: '題', body: '公開した本文' });
          await f.repository.update(c.id, (current) =>
            write(f, {
              title: '題',
              body,
              history: standaloneWrite(f, current, { agentRevision }),
            }),
          );
          expect(await f.repository.findDraft(c.id)).toMatchObject({
            hasUnpublishedAgentEdits: edited,
          });
          // 次の版に引き継ぐのと、前の版に戻すのに使う
          expect(await lockedRow(f, c.id)).toMatchObject({ latestRevision: { agentRevision } });
          expect(await f.repository.findRevision(c.id, 2, 'all')).toMatchObject({ agentRevision });
        },
      );

      it('AI が作って、まだ公開していないノートも、人が続きを書いたあとまで AI が書いたと分かる', async () => {
        const f = await create();
        const c = creation(f, {
          authorType: 'agent',
          body: 'AI の本文',
          history: { kind: 'revision', revision: revision(f, { agentRevision: 1 }) },
        });
        await f.repository.create(c);
        await f.repository.update(c.id, () => write(f, { title: '題', body: '人の続き' }));
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          lastEditedByType: 'human',
          hasUnpublishedAgentEdits: true,
        });
      });

      it('タグだけを変えても、公開していない変更がある。公開中の版と同じタグ（並びも）に戻すとなくなる', async () => {
        const f = await create();
        const c = await published(f, { tags: ['a', 'b'] });
        await f.repository.update(c.id, () =>
          write(f, { title: '題', tags: ['b', 'a'], body: '本文' }),
        );
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          tags: ['b', 'a'],
          hasUnpublishedChanges: true,
        });
        expect(await f.repository.findById(c.id)).toMatchObject({ tags: ['a', 'b'] });
        await f.repository.update(c.id, () =>
          write(f, { version: 2, title: '題', tags: ['a', 'b'], body: '本文' }),
        );
        expect(await f.repository.findDraft(c.id)).toMatchObject({ hasUnpublishedChanges: false });
        expect(await lockedRow(f, c.id)).toMatchObject({
          tags: ['a', 'b'],
          publishedRevision: { number: 1, tags: ['a', 'b'] },
        });
      });

      it('絵文字だけを変えても、公開していない変更がある。公開中の版と同じ絵文字に戻すとなくなる', async () => {
        const f = await create();
        const c = await published(f, { emoji: '📘' });
        await f.repository.update(c.id, () => write(f, { title: '題', emoji: '🧪', body: '本文' }));
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          emoji: '🧪',
          hasUnpublishedChanges: true,
        });
        // 読む人には公開中の版の絵文字を見せる
        expect(await f.repository.findById(c.id)).toMatchObject({ emoji: '📘' });
        await f.repository.update(c.id, () =>
          write(f, { version: 2, title: '題', emoji: '📘', body: '本文' }),
        );
        expect(await f.repository.findDraft(c.id)).toMatchObject({ hasUnpublishedChanges: false });
        expect(await lockedRow(f, c.id)).toMatchObject({
          emoji: '📘',
          publishedRevision: { number: 1, emoji: '📘' },
        });
      });

      it('絵文字を外しても、公開していない変更がある（付けていない公開中の版との行き来も同じ）', async () => {
        const f = await create();
        const c = await published(f, { emoji: '📘' });
        await f.repository.update(c.id, () => write(f, { title: '題', emoji: null, body: '本文' }));
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          emoji: null,
          hasUnpublishedChanges: true,
        });
        const other = await published(f, { title: '題', body: '本文' });
        expect(await f.repository.findDraft(other.id)).toMatchObject({
          emoji: null,
          hasUnpublishedChanges: false,
        });
        await f.repository.update(other.id, () =>
          write(f, { title: '題', emoji: '📘', body: '本文' }),
        );
        expect(await f.repository.findDraft(other.id)).toMatchObject({
          hasUnpublishedChanges: true,
        });
      });

      it('AI 生成の印だけを変えても、公開していない変更がある。公開中の版と同じ印に戻すとなくなる', async () => {
        for (const aiGenerated of [true, false]) {
          const f = await create();
          const c = await published(f, { aiGenerated });
          await f.repository.update(c.id, () =>
            write(f, { title: '題', aiGenerated: !aiGenerated, body: '本文' }),
          );
          expect(await f.repository.findDraft(c.id)).toMatchObject({
            aiGenerated: !aiGenerated,
            hasUnpublishedChanges: true,
          });
          // 読む人には公開中の版の印を見せる
          expect(await f.repository.findById(c.id)).toMatchObject({ aiGenerated });
          await f.repository.update(c.id, () =>
            write(f, { version: 2, title: '題', aiGenerated, body: '本文' }),
          );
          expect(await f.repository.findDraft(c.id)).toMatchObject({
            hasUnpublishedChanges: false,
          });
          expect(await lockedRow(f, c.id)).toMatchObject({
            aiGenerated,
            publishedRevision: { number: 1, aiGenerated },
          });
        }
      });

      it('公開中の版と同じ題と本文に戻すと、セッションが開いていても公開していない変更はない', async () => {
        const f = await create();
        const c = await published(f, { title: '公開した題', body: '公開した本文' });
        await f.repository.update(c.id, () => write(f, { title: '公開した題', body: '書きかけ' }));
        await f.repository.update(c.id, () =>
          write(f, { title: '公開した題', body: '公開した本文' }),
        );
        expect(await f.repository.findDraft(c.id)).toMatchObject({ hasUnpublishedChanges: false });
        expect(await lockedRow(f, c.id)).toMatchObject({
          session: expect.any(Object),
          publishedRevision: { number: 1, title: '公開した題', body: '公開した本文' },
        });
      });

      it('セッションを開いた人を、持ち主でなくても覚え、区切りの候補にも返す', async () => {
        const f = await create();
        const c = creation(f);
        await f.repository.create(c);
        const session = { editorId: f.other.id, startedAt: at };
        await f.repository.update(c.id, () =>
          write(f, { body: '書きかけ', history: { kind: 'autosave', session } }),
        );
        const open = { ...session, lastEditedAt: later };
        expect((await lockedRow(f, c.id))?.session).toEqual(open);
        expect(await f.repository.listOpenSessions()).toContainEqual({
          noteId: c.id,
          session: open,
        });
      });

      it('開いているセッションへの自動保存は、開始の時刻を保ったまま最終編集の時刻を進める', async () => {
        const f = await create();
        const c = creation(f, { body: '書きかけ', history: { kind: 'session' } });
        await f.repository.create(c);
        await f.repository.update(c.id, () =>
          write(f, {
            body: '書き足し',
            history: autosaveBy(f.owner.id, at),
          }),
        );
        expect((await lockedRow(f, c.id))?.session).toEqual({
          editorId: f.owner.id,
          startedAt: at,
          lastEditedAt: later,
        });
      });

      it('公開すると、渡された HTML と見出しを公開する版に保存して返す。公開し直すと新しい版のものに変わる', async () => {
        const f = await create();
        const c = creation(f, { body: '本文', history: { kind: 'session' } });
        await f.repository.create(c);
        const headings = [{ depth: 2, text: '手順', anchor: '手順', offset: 3 }];
        await publish(f, c.id, publication(f, c.id, { renderedHtml: '<p>本文</p>', headings }));
        expect(await f.repository.findById(c.id)).toMatchObject({
          renderedHtml: '<p>本文</p>',
          headings,
          revision: 1,
        });
        await f.repository.update(c.id, () =>
          write(f, {
            body: '書き直した本文',
            history: autosaveBy(f.owner.id, later),
          }),
        );
        // 下書きを変えても、公開し直すまで公開中の HTML は変わらない
        expect(await f.repository.findById(c.id)).toMatchObject({ renderedHtml: '<p>本文</p>' });
        await publish(
          f,
          c.id,
          publication(f, c.id, { number: 2, renderedHtml: '<p>書き直した本文</p>' }),
        );
        expect(await f.repository.findRevision(c.id, 1, 'all', true)).toMatchObject({
          renderedHtml: '<p>本文</p>',
        });
        expect(await f.repository.findRevision(c.id, 2, 'all', true)).toMatchObject({
          renderedHtml: '<p>書き直した本文</p>',
        });
        expect(await f.repository.findById(c.id)).toMatchObject({
          body: '書き直した本文',
          renderedHtml: '<p>書き直した本文</p>',
          headings: [],
          revision: 2,
        });
      });

      it('AI の書き込みは、割り込まれた人の版を閉じてから AI の版を作り、セッションを閉じる。公開はしない', async () => {
        const f = await create();
        const c = creation(f, {
          body: '人の本文',
          history: { kind: 'session' },
        });
        await f.repository.create(c);
        const interrupted = revision(f, {
          number: 1,
          authorType: 'human',
          tokenId: null,
          startedAt: at,
          endedAt: at,
          trigger: 'interrupted',
        });
        const agentRevision = revision(f, { number: 2 });
        await f.repository.update(c.id, () =>
          write(f, {
            body: 'AI の本文',
            history: { kind: 'standalone', interrupted, revision: agentRevision },
            events: [
              { type: 'note.revision_created', noteId: c.id, revisionId: interrupted.id },
              { type: 'note.revision_created', noteId: c.id, revisionId: agentRevision.id },
            ],
          }),
        );

        expect(await f.repository.findById(c.id)).toBeNull();
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          body: 'AI の本文',
          version: 1,
        });
        expect(await lockedRow(f, c.id)).toMatchObject({
          session: null,
          latestRevision: {
            id: agentRevision.id,
            number: 2,
            body: 'AI の本文',
            authorType: 'agent',
          },
        });
        // AI の版をそのまま公開すると、AI が書いた内容と HTML が見える
        await publish(
          f,
          c.id,
          publication(f, c.id, { revision: null, renderedHtml: '<p>AI の本文</p>' }),
        );
        expect(await f.repository.findById(c.id)).toMatchObject({
          body: 'AI の本文',
          renderedHtml: '<p>AI の本文</p>',
          revision: 2,
          createdByType: 'human',
          lastEditedByType: 'agent',
        });
      });

      it('人の独立した版を作る書き込み（版の復元）では、下書きを最後に書いた人を人にする', async () => {
        const f = await create();
        const c = creation(f, {
          authorType: 'agent',
          body: 'AI の本文',
          history: { kind: 'revision', revision: revision(f, { startedAt: at, endedAt: at }) },
        });
        await f.repository.create(c);
        const restored = revision(f, {
          number: 2,
          authorType: 'human',
          tokenId: null,
          trigger: 'restore',
        });
        await f.repository.update(c.id, () =>
          write(f, {
            body: '戻した本文',
            history: { kind: 'standalone', interrupted: null, revision: restored },
          }),
        );
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          body: '戻した本文',
          version: 1,
          lastEditedByType: 'human',
        });
        expect(await lockedRow(f, c.id)).toMatchObject({
          session: null,
          latestRevision: { id: restored.id, number: 2, body: '戻した本文', authorType: 'human' },
        });
      });

      it('decide が書かないと決めたら、何も変えずにその決定を返す', async () => {
        const f = await create();
        const c = creation(f, { title: '元の題', body: '元の本文', history: { kind: 'session' } });
        await f.repository.create(c);
        const draft = await f.repository.findDraft(c.id);
        const row = await lockedRow(f, c.id);
        for (const kind of ['unchanged', 'not_found', 'forbidden', 'conflict'] as const) {
          expect(await f.repository.update(c.id, () => ({ kind }))).toEqual({
            decision: { kind },
            draft,
          });
          expect(await f.repository.findDraft(c.id)).toEqual(draft);
          expect(await lockedRow(f, c.id)).toEqual(row);
        }
      });
    });

    describe('listRevisions と findRevision', () => {
      /** AI が書いた時刻 */
      const writtenAt = new Date('2026-11-26T11:00:00.321+09:00');

      /**
       * 版を 3 つ持つノート。版 1 は人が公開した版、版 2 は AI に割り込まれた共同編集者（other）の版、版 3 は AI の版。
       * 下書きはいま版 3 と同じ
       */
      const withRevisions = async (f: NoteRepositoryFixture) => {
        const c = await published(f, {
          title: '一の題',
          tags: ['一'],
          emoji: '📘',
          body: '一の本文',
        });
        await f.repository.update(c.id, () =>
          write(f, {
            title: '二の題',
            tags: ['二', '一'],
            emoji: '🧪',
            aiGenerated: true,
            body: '二の本文',
            history: autosaveBy(f.owner.id, later),
          }),
        );
        const interrupted = revision(f, {
          number: 2,
          authorId: f.other.id,
          authorType: 'human',
          tokenId: null,
          charsAdded: 3,
          charsRemoved: 3,
          trigger: 'interrupted',
        });
        const agentRevision = revision(f, {
          agentRevision: 3,
          number: 3,
          startedAt: writtenAt,
          endedAt: writtenAt,
          charsAdded: 4,
        });
        await f.repository.update(c.id, () =>
          write(f, {
            version: 2,
            title: '三の題',
            tags: ['三'],
            body: '三の本文',
            at: writtenAt,
            history: { kind: 'standalone', interrupted, revision: agentRevision },
          }),
        );
        return c;
      };

      /** withRevisions の版。本文は含めない */
      const summariesOf = (f: NoteRepositoryFixture) => [
        {
          number: 3,
          author: f.owner,
          title: '三の題',
          authorType: 'agent',
          trigger: 'agent',
          charsAdded: 4,
          charsRemoved: 0,
          startedAt: writtenAt,
          endedAt: writtenAt,
          createdAt: writtenAt,
          agentRevision: 3,
        },
        {
          number: 2,
          author: f.other,
          title: '二の題',
          authorType: 'human',
          trigger: 'interrupted',
          charsAdded: 3,
          charsRemoved: 3,
          startedAt: later,
          endedAt: later,
          createdAt: writtenAt,
          agentRevision: null,
        },
        {
          number: 1,
          author: f.owner,
          title: '一の題',
          authorType: 'human',
          trigger: 'publish',
          charsAdded: 0,
          charsRemoved: 0,
          startedAt: at,
          endedAt: later,
          createdAt: publishedAt,
          agentRevision: null,
        },
      ];

      it('listRevisions は、版を番号の大きい順に、題・書いた人とその種類・きっかけ・文字数・時刻とともにすべて返す。本文は返さない', async () => {
        const f = await create();
        const c = await withRevisions(f);
        expect(await f.repository.listRevisions(c.id, 'all')).toEqual(summariesOf(f));
      });

      it('listRevisions は、ほかのノートの版を含めず、版のないノート・ないノート・形の正しくない ID では空', async () => {
        const f = await create();
        const c = await withRevisions(f);
        await published(f, { title: 'ほかのノート' });
        expect(await f.repository.listRevisions(c.id, 'all')).toHaveLength(3);
        const empty = creation(f, { history: { kind: 'session' } });
        await f.repository.create(empty);
        for (const id of [empty.id, crypto.randomUUID(), 'not-a-uuid']) {
          expect(await f.repository.listRevisions(id, 'all')).toEqual([]);
        }
      });

      it('findRevision は、その番号の版を、版を作った時点の下書きのタグ・絵文字・AI 生成の印・本文とともに返す', async () => {
        const f = await create();
        const c = await withRevisions(f);
        expect(await f.repository.findRevision(c.id, 2, 'all')).toEqual({
          ...summariesOf(f)[1],
          tags: ['二', '一'],
          emoji: '🧪',
          aiGenerated: true,
          body: '二の本文',
          relations: [],
        });
        expect(await f.repository.findRevision(c.id, 1, 'all')).toMatchObject({
          title: '一の題',
          tags: ['一'],
          emoji: '📘',
          aiGenerated: false,
          body: '一の本文',
        });
        expect(await f.repository.findRevision(c.id, 3, 'all')).toMatchObject({
          tags: ['三'],
          emoji: null,
          aiGenerated: false,
        });
      });

      it('findRevision は、ない番号・版の番号になりえない数・ないノート・形の正しくない ID では null', async () => {
        const f = await create();
        const c = await withRevisions(f);
        const other = await published(f, { title: 'ほかのノート' });
        for (const number of [4, 0, -1, 1.5, 2 ** 31, Number.MAX_SAFE_INTEGER, Number.NaN]) {
          expect(await f.repository.findRevision(c.id, number, 'all')).toBeNull();
        }
        expect(await f.repository.findRevision(other.id, 2, 'all')).toBeNull();
        for (const id of [crypto.randomUUID(), 'not-a-uuid']) {
          expect(await f.repository.findRevision(id, 1, 'all')).toBeNull();
        }
      });
    });

    describe('ほかの人に見せた版', () => {
      /** 自動保存で下書きを body にし、開いたセッションを版 number にして公開する。share を渡せばほかの人に見せる */
      const publishNext = async (
        f: NoteRepositoryFixture,
        noteId: string,
        number: number,
        body: string,
        share: NotePublication['share'],
      ) => {
        const draft = await f.repository.findDraft(noteId);
        await f.repository.update(noteId, () =>
          write(f, {
            version: (draft?.version ?? 0) + 1,
            title: `${number} の題`,
            body,
            history: autosaveBy(f.owner.id, later),
          }),
        );
        await publish(f, noteId, publication(f, noteId, { number, share }));
      };

      /** 版 1 をほかの人に見せずに、版 2 を見せて公開したノート */
      const sharedFromTwo = async (f: NoteRepositoryFixture) => {
        const c = await published(f, { title: '1 の題', body: '作業途中' });
        await publishNext(f, c.id, 2, '見せた本文', { added: 5, removed: 0 });
        return c;
      };

      it('公開で share を渡すと公開する版をほかの人に見せた版にし、shared の範囲では渡した文字数で返す。all の範囲の文字数は変えない', async () => {
        const f = await create();
        const c = await sharedFromTwo(f);
        const all = await f.repository.listRevisions(c.id, 'all');
        expect(all.map((r) => r.number)).toEqual([2, 1]);
        expect(await f.repository.listRevisions(c.id, 'shared')).toEqual([
          { ...all[0], charsAdded: 5, charsRemoved: 0 },
        ]);
        expect(await f.repository.findRevision(c.id, 2, 'shared')).toEqual({
          ...(await f.repository.findRevision(c.id, 2, 'all')),
          charsAdded: 5,
          charsRemoved: 0,
        });
        expect(await lockedRow(f, c.id)).toMatchObject({
          sharedRevision: { number: 2, body: '見せた本文' },
        });
      });

      it('isPublishedRevision は、公開したことのある版だけを、scope の範囲で true にする', async () => {
        const f = await create();
        // 版 1 は見せずに公開した版、版 2 は見せて公開した版、版 3 は公開しない版
        const c = await sharedFromTwo(f);
        await f.repository.update(c.id, () =>
          write(f, {
            version: 2,
            body: '版 3',
            history: {
              kind: 'standalone',
              interrupted: null,
              revision: revision(f, { number: 3 }),
            },
          }),
        );
        const publishedIn = async (scope: 'all' | 'shared') => {
          const numbers = [0, 1, 2, 3, 4, 1.5, 2 ** 40];
          const found = await Promise.all(
            numbers.map((number) => f.repository.isPublishedRevision(c.id, number, scope)),
          );
          return numbers.filter((_, i) => found[i]);
        };
        expect(await publishedIn('all')).toEqual([1, 2]);
        expect(await publishedIn('shared')).toEqual([2]);
        const other = await sharedFromTwo(f);
        expect(
          await f.repository.sharedPublishedRevisions(
            new Map([
              [c.id, 2],
              [other.id, 1],
            ]),
          ),
        ).toEqual(new Set([c.id]));
        expect(
          await f.repository.sharedPublishedRevisions(
            new Map([
              [c.id, 3],
              [other.id, 2],
            ]),
          ),
        ).toEqual(new Set([other.id]));
        for (const id of [crypto.randomUUID(), 'x']) {
          expect(await f.repository.isPublishedRevision(id, 1, 'all')).toBe(false);
        }
      });

      it('share を渡さない公開の版と、公開しなかった版は、shared の範囲に含めない', async () => {
        const f = await create();
        const c = await sharedFromTwo(f);
        expect(await f.repository.findRevision(c.id, 1, 'shared')).toBeNull();
        expect(await f.repository.findRevision(c.id, 1, 'all')).toMatchObject({ body: '作業途中' });
        // 版 3 は公開しない版、版 4 は share を渡さない公開
        await f.repository.update(c.id, () =>
          write(f, {
            version: 2,
            body: '版 3',
            history: {
              kind: 'standalone',
              interrupted: null,
              revision: revision(f, { number: 3 }),
            },
          }),
        );
        await publishNext(f, c.id, 4, '版 4', null);
        expect((await f.repository.listRevisions(c.id, 'shared')).map((r) => r.number)).toEqual([
          2,
        ]);
        for (const number of [3, 4]) {
          expect(await f.repository.findRevision(c.id, number, 'shared')).toBeNull();
        }
        expect(await lockedRow(f, c.id)).toMatchObject({
          sharedRevision: { number: 2, body: '見せた本文' },
        });
        await publishNext(f, c.id, 5, '版 5', { added: 2, removed: 4 });
        expect((await f.repository.listRevisions(c.id, 'shared')).map((r) => r.number)).toEqual([
          5, 2,
        ]);
        expect(await lockedRow(f, c.id)).toMatchObject({ sharedRevision: { number: 5 } });
      });

      it('公開と一緒に、公開範囲・読める人・共同編集者を替える。渡さなければどれも変えない', async () => {
        const f = await create();
        const third = await f.addUser({ displayName: '三人目' });
        const c = creation(f, { title: '題', body: '本文', history: { kind: 'session' } });
        await f.repository.create(c);
        await share(f, c.id, 'restricted', [f.other.id], null, [f.other.id]);
        const before = await f.repository.latestChangeSeq();
        await publish(
          f,
          c.id,
          publication(f, c.id, {
            access: { visibility: 'restricted', readerIds: [third.id], coEditorIds: [] },
          }),
        );
        const now = {
          visibility: 'restricted',
          readers: [expect.objectContaining({ id: third.id })],
          coEditors: [],
        };
        expect(await f.repository.findDraft(c.id)).toMatchObject(now);
        expect((await f.repository.listChanges(before, 10)).map(({ kind }) => kind)).toEqual([
          'visibility',
          'publish',
        ]);

        await f.repository.update(c.id, () =>
          write(f, { body: '続き', history: autosaveBy(f.owner.id, later) }),
        );
        const then = await f.repository.latestChangeSeq();
        await publish(f, c.id, publication(f, c.id, { number: 2 }));
        expect(await f.repository.findDraft(c.id)).toMatchObject(now);
        expect((await f.repository.listChanges(then, 10)).map(({ kind }) => kind)).toEqual([
          'publish',
        ]);
      });

      it('公開と一緒に「この情報は古い」の印を外し、選んだ新しいノートも忘れる。外さなければどちらも残る', async () => {
        const f = await create();
        const c = await published(f);
        const marked = { status: 'outdated', successorId: (await published(f)).id } as const;
        await f.repository.setStatus(c.id, f.owner.id, marked, at);
        const republish = async (
          number: number,
          clearOutdated: boolean,
          expected: { successorId: string } | null,
        ) => {
          await f.repository.update(c.id, () =>
            write(f, { body: `続き ${number}`, history: autosaveBy(f.owner.id, later) }),
          );
          await f.repository.publish(c.id, (_current, outdated) => {
            expect(outdated).toEqual(expected);
            return {
              kind: 'publish',
              publication: publication(f, c.id, { number, clearOutdated }),
            };
          });
          return f.repository.findById(c.id);
        };
        const link = { successorId: marked.successorId };
        expect(await republish(2, false, link)).toMatchObject(marked);
        expect(await republish(3, true, link)).toMatchObject({
          status: 'normal',
          successorId: null,
        });
        expect(await republish(4, true, null)).toMatchObject({
          status: 'normal',
          successorId: null,
        });
      });

      /** 公開ノートにする変更。over で書き換える */
      const makePublic = (over: Partial<NoteAccessChange>): NoteAccessDecision => ({
        kind: 'write',
        change: {
          visibility: 'public',
          readerIds: [],
          coEditorIds: [],
          at: later,
          trash: null,
          share: null,
          events: [],
          ...over,
        },
      });

      it('コメントが増えたら公開先を変えず、確認し直した一覧なら公開する', async () => {
        const f = await create();
        const { id } = await published(f, { visibility: 'restricted' });
        const version = () => f.comments.versionOf(id);
        const widen = (expectedCommentVersion: string) =>
          f.repository.changeAccess(id, () => makePublic({ expectedCommentVersion }));
        const before = await version();
        await f.comments.add({
          id: crypto.randomUUID(),
          noteId: id,
          parentId: null,
          authorId: f.owner.id,
          authorType: 'human',
          body: '確認後の投稿',
          html: '<p>確認後の投稿</p>',
          mentionedUserIds: [],
          quote: null,
          at,
          idempotency: null,
        });
        expect(await widen(before)).toMatchObject({
          decision: { kind: 'target_changed', commentsChanged: true },
          draft: { visibility: 'restricted' },
        });
        expect((await f.repository.findDraft(id))?.visibility).toBe('restricted');
        expect((await widen(await version())).draft?.visibility).toBe('public');
      });

      it('公開範囲の変更で share を渡すと、公開中の版をほかの人に見せた版にする。null なら見せた版を変えない', async () => {
        const f = await create();
        const c = await published(f, { visibility: 'private', title: '1 の題', body: '版 1' });
        await publishNext(f, c.id, 2, '版 2', null);
        await f.repository.changeAccess(c.id, () => makePublic({}));
        expect(await f.repository.listRevisions(c.id, 'shared')).toEqual([]);
        await f.repository.changeAccess(c.id, () =>
          makePublic({ share: { added: 2, removed: 0 } }),
        );
        expect(await f.repository.listRevisions(c.id, 'shared')).toMatchObject([
          { number: 2, charsAdded: 2, charsRemoved: 0 },
        ]);
        expect(await lockedRow(f, c.id)).toMatchObject({
          visibility: 'public',
          sharedRevision: { number: 2, body: '版 2' },
        });
      });

      it('公開範囲の変更で lastFeedAt を渡すと、最後にフィードに流れた時刻にする。省けば変えない', async () => {
        const f = await create();
        const c = await published(f, { visibility: 'private', title: '1 の題', body: '版 1' });
        await f.repository.changeAccess(c.id, () => makePublic({ lastFeedAt: later }));
        await f.repository.changeAccess(c.id, () => makePublic({}));
        expect(await lockedRow(f, c.id)).toMatchObject({ lastFeedAt: later });
      });
    });

    describe('listOpenSessions と closeSession', () => {
      /** 区切りのジョブが版を作る時刻 */
      const closedAt = new Date('2026-11-26T10:20:00.789+09:00');

      /** 開いている人のセッションを版 number にして閉じる */
      const closing = (f: NoteRepositoryFixture, noteId: string, number = 1): SessionClosing => {
        const r = revision(f, {
          number,
          authorType: 'human',
          tokenId: null,
          startedAt: at,
          endedAt: later,
          trigger: 'idle',
        });
        return {
          revision: r,
          next: null,
          at: closedAt,
          events: [{ type: 'note.revision_created', noteId, revisionId: r.id }],
        };
      };

      it('listOpenSessions は、編集セッションが開いているノートだけを、開始と最終編集の時刻とともに返す', async () => {
        const f = await create();
        const open = creation(f, { body: '書きかけ', history: { kind: 'session' } });
        const empty = creation(f);
        const byAgent = creation(f, {
          authorType: 'agent',
          body: 'AI の本文',
          history: { kind: 'revision', revision: revision(f, {}) },
        });
        for (const c of [open, empty, byAgent]) await f.repository.create(c);
        // ほかのテストのノートも返るので、ここで作ったものだけを見る
        const ids = [open.id, empty.id, byAgent.id];
        const listed = await f.repository.listOpenSessions();
        expect(listed.filter((e) => ids.includes(e.noteId))).toEqual([
          { noteId: open.id, session: { editorId: f.owner.id, startedAt: at, lastEditedAt: at } },
        ]);
      });

      it('closeSession は、next があれば、前のセッションを版にして閉じ、まだ書いていないその人のセッションを開く', async () => {
        const f = await create();
        const c = creation(f, { body: '書きかけ', history: { kind: 'session' } });
        await f.repository.create(c);
        expect((await f.repository.findDraft(c.id))?.editing).toEqual({
          generation: 0,
          editor: f.owner,
          startedAt: at,
          lastEditedAt: at,
        });
        const next = { editorId: f.other.id, startedAt: later };
        const { draft } = await f.repository.closeSession(c.id, () => ({
          ...closing(f, c.id),
          next,
        }));
        expect(draft).toMatchObject({
          version: 0,
          body: '書きかけ',
          editing: { generation: 1, editor: f.other, startedAt: later, lastEditedAt: null },
        });
        expect(await f.repository.findDraft(c.id)).toEqual(draft);
        const session = { ...next, lastEditedAt: null };
        expect(await lockedRow(f, c.id)).toMatchObject({ session, latestRevision: { number: 1 } });
        expect(await f.repository.listOpenSessions()).toContainEqual({ noteId: c.id, session });
      });

      it('closeSession は、版が null なら、版を作らずにセッションだけを閉じる', async () => {
        const f = await create();
        const c = creation(f, { body: '書きかけ', history: { kind: 'session' } });
        await f.repository.create(c);
        const next = { editorId: f.other.id, startedAt: later };
        await f.repository.closeSession(c.id, () => ({ ...closing(f, c.id), next }));
        await f.repository.closeSession(c.id, () => ({
          revision: null,
          next: null,
          at: closedAt,
          events: [],
        }));
        expect(await lockedRow(f, c.id)).toMatchObject({
          session: null,
          latestRevision: { number: 1, body: '書きかけ' },
        });
        expect(await f.repository.listRevisions(c.id, 'all')).toHaveLength(1);
      });

      it('closeSession は、ロックして読んだ内容を decide に渡し、いまの下書きで版を作ってセッションを閉じる。下書き・バージョン番号・公開中の版は変えない', async () => {
        const f = await create();
        const c = await published(f, { title: '題', body: '公開した本文' });
        // 自動保存で下書きとバージョン番号を進めておく
        await f.repository.update(c.id, () =>
          write(f, {
            title: '題',
            body: '書き足した本文',
            history: autosaveBy(f.owner.id, at),
          }),
        );
        const note = await f.repository.findById(c.id);
        const draft = await f.repository.findDraft(c.id);
        const closed = closing(f, c.id, 2);
        let seen: NoteForUpdate | null = null;
        const result = await f.repository.closeSession(c.id, (current) => {
          seen = current;
          return closed;
        });

        expect(result).toEqual({ decision: closed, draft: { ...draft, editing: null } });
        expect(seen).toMatchObject({
          version: 1,
          body: '書き足した本文',
          session: { editorId: f.owner.id, startedAt: at, lastEditedAt: later },
          latestRevision: { number: 1, body: '公開した本文', authorType: 'human' },
          publishedRevision: {
            id: expect.any(String),
            number: 1,
            body: '公開した本文',
            authorType: 'human',
          },
        });
        expect(await f.repository.findById(c.id)).toEqual(note);
        // 版はできたが、まだ公開していない変更がある
        expect(await f.repository.findDraft(c.id)).toEqual({ ...draft, editing: null });
        expect(await lockedRow(f, c.id)).toMatchObject({
          version: 1,
          body: '書き足した本文',
          session: null,
          latestRevision: {
            id: closed.revision?.id,
            number: 2,
            body: '書き足した本文',
            authorType: 'human',
          },
          publishedRevision: { number: 1, body: '公開した本文' },
        });
        const listed = await f.repository.listOpenSessions();
        expect(listed.map((e) => e.noteId)).not.toContain(c.id);
      });

      it('decide が null を返したら、何も変えずに null といまの下書きを返す', async () => {
        const f = await create();
        const c = creation(f, { body: '書きかけ', history: { kind: 'session' } });
        await f.repository.create(c);
        const draft = await f.repository.findDraft(c.id);
        const row = await lockedRow(f, c.id);
        expect(await f.repository.closeSession(c.id, () => null)).toEqual({
          decision: null,
          draft,
        });
        expect(await f.repository.findDraft(c.id)).toEqual(draft);
        expect(await lockedRow(f, c.id)).toEqual(row);
      });

      it('ノートがないか ID の形が正しくなければ、decide に null を渡す', async () => {
        const f = await create();
        for (const id of [crypto.randomUUID(), 'not-a-uuid']) {
          let seen: NoteForUpdate | null | undefined;
          const result = await f.repository.closeSession(id, (current) => {
            seen = current;
            return null;
          });
          expect(result).toEqual({ decision: null, draft: null });
          expect(seen).toBeNull();
        }
      });
    });

    describe('publish', () => {
      it('開いているセッションがあれば、いまの下書きで版を作ってセッションを閉じ、その版を公開中の版にする', async () => {
        const f = await create();
        const tag = `公開-${crypto.randomUUID()}`;
        const c = creation(f, {
          title: '設計メモ',
          tags: [tag, 'db'],
          emoji: '📘',
          aiGenerated: true,
          body: '本文 #設計',
          visibility: 'private',
          history: { kind: 'session' },
        });
        await f.repository.create(c);
        const p = publication(f, c.id, {
          renderedHtml: '<p>本文</p>',
          lastFeedAt: publishedAt,
        });
        let seen: NoteForUpdate | null = null;
        const { decision, draft } = await f.repository.publish(c.id, (current) => {
          seen = current;
          return { kind: 'publish', publication: p };
        });

        expect(decision).toEqual({ kind: 'publish', publication: p });
        // 公開したあとの下書きを、同じトランザクションで読んで返す
        expect(draft).toEqual(await f.repository.findDraft(c.id));
        expect(draft).toMatchObject({ publishedRevision: 1 });
        expect(seen).toMatchObject({ version: 0, latestRevision: null, publishedRevision: null });
        const note = await f.repository.findById(c.id);
        expect(note).toEqual({
          id: c.id,
          number: expect.any(Number),
          owner: f.owner,
          published: true,
          title: '設計メモ',
          // 下書きのタグを付けた順に写す。本文の # はタグにしない
          tags: [tag, 'db'],
          // 下書きの絵文字と AI 生成の印も公開する版に写す
          emoji: '📘',
          aiGenerated: true,
          visibility: 'private',
          status: 'normal',
          createdByType: 'human',
          lastEditedByType: 'human',
          createdAt: at,
          updatedAt: publishedAt,
          body: '本文 #設計',
          renderedHtml: '<p>本文</p>',
          headings: [],
          revision: 1,
          firstPublishedAt: publishedAt,
          deletedAt: null,
          acceptsComments: true,
          successorId: null,
          readerIds: [],
          coEditorIds: [],
        });
        // 下書きはそのままで、バージョン番号も上げない
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          title: '設計メモ',
          version: 0,
          publishedRevision: 1,
          hasUnpublishedChanges: false,
          updatedAt: at,
        });
        expect(await lockedRow(f, c.id)).toMatchObject({
          session: null,
          latestRevision: {
            id: p.revision?.id,
            number: 1,
            body: '本文 #設計',
            authorType: 'human',
          },
          publishedRevision: { number: 1, title: '設計メモ', body: '本文 #設計' },
          lastFeedAt: publishedAt,
        });
        expect((await f.repository.listOpenSessions()).map((e) => e.noteId)).not.toContain(c.id);
      });

      it('revision が null なら、最新の版をそのまま公開中の版にする', async () => {
        const f = await create();
        const c = creation(f, {
          authorType: 'agent',
          title: 'AI のメモ',
          body: 'AI の本文',
          history: { kind: 'revision', revision: revision(f, {}) },
        });
        await f.repository.create(c);
        await publish(
          f,
          c.id,
          publication(f, c.id, { revision: null, renderedHtml: '<p>AI の本文</p>' }),
        );
        expect(await f.repository.findById(c.id)).toMatchObject({
          title: 'AI のメモ',
          body: 'AI の本文',
          renderedHtml: '<p>AI の本文</p>',
          revision: 1,
          lastEditedByType: 'agent',
        });
      });

      it('公開し直すと、公開中の版とタグを新しいものに置き換える', async () => {
        const f = await create();
        const c = await published(f, { body: '一回目', tags: ['消える', '残る'] });
        await f.repository.update(c.id, () =>
          write(f, {
            title: '題',
            tags: ['残る', '増える'],
            body: '二回目',
            history: autosaveBy(f.owner.id, at),
          }),
        );
        await publish(f, c.id, publication(f, c.id, { number: 2 }));
        const note = await f.repository.findById(c.id);
        expect(note).toMatchObject({ body: '二回目', tags: ['残る', '増える'], revision: 2 });
      });

      it('decide が公開しないと決めたら、何も変えずにその決定を返す', async () => {
        const f = await create();
        const c = creation(f, { body: '書きかけ', history: { kind: 'session' } });
        await f.repository.create(c);
        const draft = await f.repository.findDraft(c.id);
        const row = await lockedRow(f, c.id);
        const kinds = [
          'unchanged',
          'not_found',
          'forbidden',
          'conflict',
          'target_changed',
        ] as const;
        for (const kind of kinds) {
          expect(await f.repository.publish(c.id, () => ({ kind }))).toEqual({
            decision: { kind },
            draft,
          });
          expect(await f.repository.findById(c.id)).toBeNull();
          expect(await f.repository.findDraft(c.id)).toEqual(draft);
          expect(await lockedRow(f, c.id)).toEqual(row);
        }
      });

      it('ノートがないか ID の形が正しくなければ、decide に null を渡す', async () => {
        const f = await create();
        for (const id of [crypto.randomUUID(), 'not-a-uuid']) {
          let seen: NoteForUpdate | null | undefined;
          const result = await f.repository.publish(id, (current) => {
            seen = current;
            return { kind: 'not_found' };
          });
          expect(result).toEqual({ decision: { kind: 'not_found' }, draft: null });
          expect(seen).toBeNull();
        }
      });
    });

    describe('list', () => {
      /**
       * このテストだけで使うタグ。リポジトリにはほかのテストのノートも残るので、
       * 一覧はこのタグで絞ってから確かめる
       */
      const ownTag = () => `一覧-${crypto.randomUUID()}`;

      const query = (
        f: NoteRepositoryFixture,
        { tag, ...over }: Partial<Omit<NoteListQuery, 'tag'>> & { tag?: string },
      ): NoteListQuery => ({
        readableBy: f.owner.id,
        limit: 100,
        ...over,
        tag: tag === undefined ? undefined : tagKey(tag),
      });

      const idsOf = (page: NoteListPage) => page.notes.map((n) => n.id);

      /** 一覧に並べる形。findById で読んだノートから、本文と版にかかわるものを除いたもの */
      const summaryOf = ({
        body: _body,
        renderedHtml: _html,
        headings: _headings,
        firstPublishedAt: _firstPublishedAt,
        deletedAt: _deleted,
        acceptsComments: _acceptsComments,
        successorId: _successorId,
        readerIds: _readerIds,
        coEditorIds: _coEditorIds,
        ...summary
      }: Note): NoteSummary => summary;

      /** tag を付けて公開したノート */
      const tagged = (
        f: NoteRepositoryFixture,
        tags: string[],
        over: Partial<NoteCreation> = {},
        p: Partial<NotePublication> = {},
      ) => published(f, { tags, ...over }, p);

      it('公開した公開ノートと読む人のノートを返し、他人の非公開ノートは返さない', async () => {
        const f = await create();
        const tag = ownTag();
        const mine = await tagged(f, [tag]);
        const minePrivate = await tagged(f, [tag], { visibility: 'private' });
        const others = await tagged(f, [tag], { ownerId: f.other.id });
        const othersPrivate = await tagged(f, [tag], {
          ownerId: f.other.id,
          visibility: 'private',
        });

        const forOwner = await f.repository.list(query(f, { tag }));
        expect(idsOf(forOwner).toSorted()).toEqual([mine.id, minePrivate.id, others.id].toSorted());
        const forOther = await f.repository.list(query(f, { tag, readableBy: f.other.id }));
        expect(idsOf(forOther).toSorted()).toEqual(
          [mine.id, others.id, othersPrivate.id].toSorted(),
        );
      });

      it('まだ公開していないノートは、本人にだけ、下書きの題と AI 生成の印で、タグなしの「未公開」として並べる', async () => {
        const f = await create();
        const handle = f.owner.handle;
        const draft = creation(f, {
          title: '書きかけ',
          aiGenerated: true,
          body: '#設計',
          history: { kind: 'session' },
        });
        await f.repository.create(draft);
        const mine = await f.repository.list(query(f, { ownerHandle: handle }));
        expect(mine.notes.find((n) => n.id === draft.id)).toMatchObject({
          published: false,
          title: '書きかけ',
          tags: [],
          aiGenerated: true,
          revision: null,
          updatedAt: at,
        });
        const forOther = await f.repository.list(
          query(f, { ownerHandle: handle, readableBy: f.other.id }),
        );
        expect(idsOf(forOther)).not.toContain(draft.id);
        expect((await f.repository.findSummaries([draft.id], f.other.id)).map((n) => n.id)).toEqual(
          [],
        );
      });

      it('publishedOnly なら、本人のまだ公開していないノートを除く。公開したことのある非公開ノートは残る', async () => {
        const f = await create();
        const minePrivate = await published(f, { visibility: 'private' });
        const draft = creation(f, { title: '書きかけ', history: { kind: 'session' } });
        await f.repository.create(draft);
        const mine = query(f, { ownerHandle: f.owner.handle });
        expect(idsOf(await f.repository.list(mine)).toSorted()).toEqual(
          [minePrivate.id, draft.id].toSorted(),
        );
        expect(idsOf(await f.repository.list({ ...mine, publishedOnly: true }))).toEqual([
          minePrivate.id,
        ]);
      });

      it('publicOnly なら、読める人でも、公開範囲が公開でないノートを除く', async () => {
        const f = await create();
        const tag = ownTag();
        const shown = await tagged(f, [tag]);
        await tagged(f, [tag], { visibility: 'private' });
        const mine = query(f, { tag, readableBy: f.owner.id });
        expect(idsOf(await f.repository.list(mine))).toHaveLength(2);
        expect(idsOf(await f.repository.list({ ...mine, publicOnly: true }))).toEqual([shown.id]);
      });

      it('公開したノートは、公開中の版の題で並べ、そのあとの下書きの題は見せない', async () => {
        const f = await create();
        const tag = ownTag();
        const c = await tagged(f, [tag], { title: '公開した題' });
        await f.repository.update(c.id, () => write(f, { title: '書きかけの題' }));
        const page = await f.repository.list(query(f, { tag, readableBy: f.other.id }));
        expect(page.notes).toMatchObject([{ id: c.id, published: true, title: '公開した題' }]);
      });

      it('ノートは、findById で読んだものから本文・変換済みの HTML・見出し・ゴミ箱に移した日時・コメントを受け付けるか・指定した人を除いた形で返す', async () => {
        const f = await create();
        const tag = ownTag();
        const c = creation(f, {
          authorType: 'agent',
          title: '設計メモ',
          tags: ['z-あと', tag],
          body: '本文',
          history: { kind: 'revision', revision: revision(f, { startedAt: at, endedAt: at }) },
        });
        await f.repository.create(c);
        await publish(f, c.id, publication(f, c.id, { revision: null }));
        const note = await f.repository.findById(c.id);
        if (note === null) throw new Error('公開したノートが読めない');

        const page = await f.repository.list(query(f, { tag }));
        expect(page).toEqual({ notes: [summaryOf(note)], next: null });
        // 絞り込みに使ったタグだけでなく、ノートのタグをすべて付けた順に返す
        expect(page.notes[0]?.tags).toEqual(['z-あと', tag]);
      });

      it('公開した日時の新しい順に返し、同じ日時なら ID の大きい順に返す', async () => {
        const f = await create();
        const tag = ownTag();
        const oldest = await tagged(
          f,
          [tag],
          {},
          { at: new Date('2026-11-20T09:00:00.000+09:00') },
        );
        const newest = await tagged(
          f,
          [tag],
          {},
          { at: new Date('2026-11-27T09:00:00.000+09:00') },
        );
        const sameTime = [await tagged(f, [tag]), await tagged(f, [tag])];

        const page = await f.repository.list(query(f, { tag }));
        expect(idsOf(page)).toEqual([
          newest.id,
          ...sameTime.map((c) => c.id).toSorted((a, b) => (a < b ? 1 : -1)),
          oldest.id,
        ]);
      });

      it('指定した ID と持ち主と閲覧権限で絞ってからページを切る。空の ID 一覧には何も返さない', async () => {
        const f = await create();
        const tag = ownTag();
        const visible = await tagged(
          f,
          [tag],
          {},
          { at: new Date('2026-11-21T09:00:00.000+09:00') },
        );
        await tagged(f, [tag]);
        const hidden = await tagged(f, [tag], { visibility: 'private' });
        const other = await tagged(f, [tag], { ownerId: f.other.id });
        const base = query(f, {
          tag,
          ownerHandle: f.owner.handle,
          readableBy: f.other.id,
          limit: 1,
        });
        expect(await f.repository.list({ ...base, noteIds: [] })).toEqual({
          notes: [],
          next: null,
        });
        const page = await f.repository.list({
          ...base,
          noteIds: [visible.id, hidden.id, other.id],
        });
        expect(idsOf(page)).toEqual([visible.id]);
        expect(page.next).toBeNull();
      });

      it('limit 件ずつ返し、続きがあれば next の位置から次のページを返す。最後のページの next は null', async () => {
        const f = await create();
        const tag = ownTag();
        // 同じ日時のノートをページの境目にまたがらせる
        await tagged(f, [tag], {}, { at: new Date('2026-11-21T09:00:00.000+09:00') });
        for (let i = 0; i < 3; i++) await tagged(f, [tag]);
        await tagged(f, [tag], {}, { at: new Date('2026-11-27T09:00:00.000+09:00') });
        const all = idsOf(await f.repository.list(query(f, { tag })));
        expect(all).toHaveLength(5);

        const first = await f.repository.list(query(f, { tag, limit: 2 }));
        expect(idsOf(first)).toEqual(all.slice(0, 2));
        expect(first.next).not.toBeNull();
        const second = await f.repository.list(
          query(f, { tag, limit: 2, after: first.next ?? undefined }),
        );
        expect(idsOf(second)).toEqual(all.slice(2, 4));
        const last = await f.repository.list(
          query(f, { tag, limit: 2, after: second.next ?? undefined }),
        );
        expect(last).toMatchObject({ next: null });
        expect(idsOf(last)).toEqual(all.slice(4));
      });

      it('ちょうど limit 件で終わるなら、next は null', async () => {
        const f = await create();
        const tag = ownTag();
        await tagged(f, [tag]);
        await tagged(f, [tag]);
        const page = await f.repository.list(query(f, { tag, limit: 2 }));
        expect(page.notes).toHaveLength(2);
        expect(page.next).toBeNull();
      });

      it('持ち主のユーザー名で絞り込む。いないユーザー名なら空', async () => {
        const f = await create();
        const tag = ownTag();
        const mine = await tagged(f, [tag]);
        const others = await tagged(f, [tag], { ownerId: f.other.id });

        expect(idsOf(await f.repository.list(query(f, { ownerHandle: f.other.handle })))).toEqual([
          others.id,
        ]);
        expect(
          idsOf(await f.repository.list(query(f, { tag, ownerHandle: f.owner.handle }))),
        ).toEqual([mine.id]);
        expect(
          await f.repository.list(query(f, { ownerHandle: `no-such-${crypto.randomUUID()}` })),
        ).toEqual({ notes: [], next: null });
      });

      it('タグで絞り込む', async () => {
        const f = await create();
        const tag = ownTag();
        const another = ownTag();
        const one = await tagged(f, [tag]);
        const both = await tagged(f, [another, tag]);
        await tagged(f, [another]);

        expect(idsOf(await f.repository.list(query(f, { tag }))).toSorted()).toEqual(
          [one.id, both.id].toSorted(),
        );
      });

      it('大文字と小文字だけが違うタグの付いたノートを、付けた表記のまま返す。鍵は渡されたものだけで比べる', async () => {
        const f = await create();
        // İ と語末の Σ は、PostgreSQL の lower() と小文字が違う
        const tag = `${ownTag()} İΣ C++`;
        const upper = await tagged(f, [tag, 'GitHub Copilot']);
        const lower = await tagged(f, [tag.toLowerCase()]);
        const page = await f.repository.list(query(f, { tag }));
        expect(new Map(page.notes.map((n) => [n.id, n.tags]))).toEqual(
          new Map([
            [upper.id, [tag, 'GitHub Copilot']],
            [lower.id, [tag.toLowerCase()]],
          ]),
        );
        const drafts = await f.repository.listDrafts({
          ...{ userId: f.owner.id, state: 'all', limit: 20 },
          tag: tagKey(tag),
        });
        expect(new Set(drafts.drafts.map((d) => d.id))).toEqual(new Set([upper.id, lower.id]));
      });

      it('下書きのタグの表記だけを変えると、公開していない変更になり、自分のノートの絞り込みはそのまま当たる', async () => {
        const f = await create();
        const tag = ownTag();
        const c = await tagged(f, [`${tag} llm`]);
        expect((await f.repository.findDraft(c.id))?.hasUnpublishedChanges).toBe(false);
        await f.repository.update(c.id, () => write(f, { tags: [`${tag} LLM`] }));
        expect(await f.repository.findDraft(c.id)).toMatchObject({
          tags: [`${tag} LLM`],
          hasUnpublishedChanges: true,
        });
        const { drafts } = await f.repository.listDrafts({
          ...{ userId: f.owner.id, state: 'all', limit: 20 },
          tag: tagKey(`${tag} llm`),
        });
        expect(drafts.map((d) => d.id)).toEqual([c.id]);
      });

      it('followed は、持ち主が ownerIds のだれかか、公開中の版に tags のどれかが付いた、読む人に並べるノートを返す。両方に当たっても 1 件', async () => {
        const f = await create();
        const [followedTag, otherTag] = [ownTag(), ownTag()];
        const author = await f.addUser({ displayName: 'フォローした人' });
        const byTag = await tagged(f, [followedTag], { ownerId: f.other.id });
        const byAuthor = await tagged(f, [], { ownerId: author.id });
        const byBoth = await tagged(f, [otherTag, followedTag], { ownerId: author.id });
        await tagged(f, [otherTag], { ownerId: f.other.id });
        // 読む人に並べない他人の非公開ノートは、当たっても返さない
        await tagged(f, [followedTag], { ownerId: author.id, visibility: 'private' });
        // 下書きでタグを外しても、公開し直すまでは公開中の版のタグで当たる
        const draftUntagged = await tagged(f, [followedTag], { ownerId: f.other.id });
        await f.repository.update(draftUntagged.id, () => write(f, { tags: [] }));
        // 公開し直してタグを外したら当たらない
        const republished = await tagged(f, [followedTag], { ownerId: f.other.id });
        await f.repository.update(republished.id, () => write(f, { tags: [] }));
        await publish(f, republished.id, publication(f, republished.id, { number: 2 }));

        const page = await f.repository.list(
          query(f, { followed: { ownerIds: [author.id], tags: [tagKey(followedTag)] } }),
        );
        expect(idsOf(page)).toEqual(
          [byTag.id, byAuthor.id, byBoth.id, draftUntagged.id].toSorted((a, b) => (a < b ? 1 : -1)),
        );
        expect(await f.repository.list(query(f, { followed: { ownerIds: [], tags: [] } }))).toEqual(
          { notes: [], next: null },
        );
      });

      it('muted は、持ち主が authorIds のだれかか、公開中の版に tags のどれかが付いたノートを除く。読む人のノートと、下書きだけに付いたノートは残す', async () => {
        const f = await create();
        const [hidden, other] = [ownTag(), ownTag()];
        const author = await f.addUser({ displayName: '書いた人' });
        const mutedAuthor = await f.addUser({ displayName: 'ミュートした人' });
        const byTag = await tagged(f, [other, hidden], { ownerId: author.id });
        const byAuthor = await tagged(f, [other], { ownerId: mutedAuthor.id });
        const kept = await tagged(f, [other], { ownerId: author.id });
        const own = await tagged(f, [other, hidden]);
        const draftTagged = await tagged(f, [other], { ownerId: author.id });
        await f.repository.update(draftTagged.id, () => write(f, { tags: [other, hidden] }));
        const visible = [kept.id, own.id, draftTagged.id];

        const idsWith = async (tags: string[], authorIds: string[]) =>
          idsOf(
            await f.repository.list(
              query(f, { tag: other, muted: { tags: tags.map(tagKey), authorIds, noteIds: [] } }),
            ),
          ).toSorted();
        expect(await idsWith([hidden], [])).toEqual([...visible, byAuthor.id].toSorted());
        expect(await idsWith([], [mutedAuthor.id])).toEqual([...visible, byTag.id].toSorted());
        expect(await idsWith([hidden], [mutedAuthor.id, f.owner.id])).toEqual(visible.toSorted());
        expect(await idsWith([], [])).toEqual([...visible, byTag.id, byAuthor.id].toSorted());
      });

      it('muted は、noteIds のノートも除く。読む人のノートは残し、数が多くても除ける', async () => {
        const f = await create();
        const tag = ownTag();
        const author = await f.addUser({ displayName: '書いた人' });
        const muted = await tagged(f, [tag], { ownerId: author.id });
        const kept = await tagged(f, [tag], { ownerId: author.id });
        const own = await tagged(f, [tag]);
        const others = Array.from({ length: 3000 }, () => crypto.randomUUID());
        const page = await f.repository.list(
          query(f, {
            tag,
            muted: { tags: [], authorIds: [], noteIds: [...others, muted.id, own.id] },
          }),
        );
        expect(idsOf(page).toSorted()).toEqual([kept.id, own.id].toSorted());
      });

      it('unread は、読む人のノートと、readNoteIds のノートを除く。公開し直しても、読んだノートは戻らない', async () => {
        const f = await create();
        const tag = ownTag();
        const read = await tagged(f, [tag], { ownerId: f.other.id });
        const unread = await tagged(f, [tag], { ownerId: f.other.id });
        await tagged(f, [tag], { ownerId: f.other.id, visibility: 'private' });
        const own = await tagged(f, [tag]);
        await publish(f, read.id, publication(f, read.id, { number: 2 }));

        const listed = async (readNoteIds: string[]) =>
          idsOf(
            await f.repository.list(query(f, { tag, unread: { readNoteIds, since: new Date(0) } })),
          ).toSorted();
        expect(await listed([])).toEqual([read.id, unread.id].toSorted());
        // 読んだノートは増え続けるので、数が多くても除ける
        const others = Array.from({ length: 3000 }, () => crypto.randomUUID());
        expect(await listed([...others, read.id, own.id])).toEqual([unread.id]);
        expect(await listed([read.id, unread.id])).toEqual([]);
      });

      it('excludeAiGenerated は、公開中の版が AI 生成のノートを除く。読む人のノートも除き、公開していない下書きの変更では変わらない', async () => {
        const f = await create();
        const tag = ownTag();
        const ai = await tagged(f, [tag], { aiGenerated: true, ownerId: f.other.id });
        const ownAi = await tagged(f, [tag], { aiGenerated: true });
        const kept = await tagged(f, [tag]);
        await f.repository.update(kept.id, () =>
          write(f, { title: '題', tags: [tag], aiGenerated: true, body: '本文' }),
        );
        const listed = async (over: Partial<NoteListQuery>) =>
          idsOf(await f.repository.list(query(f, { ...over, tag }))).toSorted();
        expect(await listed({ excludeAiGenerated: true })).toEqual([kept.id]);
        expect(await listed({})).toEqual([ai.id, ownAi.id, kept.id].toSorted());
      });

      it('unread の since は、その前に公開したきりのノートを除き、そのあとに公開し直したか読める人が増えたノートは含める', async () => {
        const f = await create();
        const tag = ownTag();
        const from = (publishedAt: Date, visibility: Visibility = 'public') =>
          tagged(f, [tag], { ownerId: f.other.id, visibility }, { at: publishedAt });
        const before = (ms: number) => new Date(later.getTime() - ms);
        await from(before(2));
        const onTime = await from(before(1));
        const again = await from(before(3));
        await publish(f, again.id, publication(f, again.id, { number: 2, at: later }));
        const opened = await from(before(4), 'private');
        await share(f, opened.id, 'restricted', [f.owner.id], null, [], before(1));
        const openedBefore = await from(before(5), 'private');
        await share(f, openedBefore.id, 'restricted', [f.owner.id], null, [], before(2));
        const returned = await from(before(6));
        await share(f, returned.id, 'public', [], { deletedAt: before(3), purgeAfter: later });
        await share(f, returned.id, 'public', []);
        // 読める人が増えない変更。全員が読めるノートの共同編集者と、読める人を外すこと
        const coEdited = await from(before(7));
        await share(f, coEdited.id, 'public', [], null, [f.owner.id]);
        const removed = await from(before(8));
        await share(f, removed.id, 'restricted', [f.owner.id, f.other.id], null, [], before(3));
        await share(f, removed.id, 'restricted', [f.owner.id]);

        const unread = { readNoteIds: [], since: before(1) };
        expect(idsOf(await f.repository.list(query(f, { tag, unread })))).toEqual([
          again.id,
          onTime.id,
          opened.id,
          returned.id,
        ]);
      });

      it('listIds は、list と同じ絞り込みと並びの ID を、sharedUntil までに公開し、そのあと読める人も増えていないものだけ limit 件まで返す', async () => {
        const f = await create();
        const tag = ownTag();
        const notes = [];
        for (const ms of [3, 2, 1, 0]) {
          const publishedAt = new Date(later.getTime() - ms);
          notes.unshift(await tagged(f, [tag], { ownerId: f.other.id }, { at: publishedAt }));
        }
        await tagged(f, [tag], { ownerId: f.other.id, visibility: 'private' });
        const ids = notes.map((note) => note.id);
        const { limit, ...q } = query(f, { tag });
        expect(await f.repository.listIds(q)).toEqual(ids);
        expect(await f.repository.listIds({ ...q, limit: 2 })).toEqual(ids.slice(0, 2));
        const sharedUntil = new Date(later.getTime() - 1);
        expect(await f.repository.listIds({ ...q, sharedUntil })).toEqual(ids.slice(1));
        const unread = { readNoteIds: ids.slice(0, 1), since: new Date(0) };
        expect(await f.repository.listIds({ ...q, unread })).toEqual(ids.slice(1));
        const [, justInTime = '', tooLate = '', oldest = ''] = ids;
        for (const id of [justInTime, tooLate]) await share(f, id, 'private', []);
        await share(f, justInTime, 'public', [], null, [], sharedUntil);
        await share(f, tooLate, 'public', []);
        await share(f, oldest, 'public', [], null, [f.owner.id]);
        expect(await f.repository.listIds({ ...q, sharedUntil })).toEqual([justInTime, oldest]);
      });

      it('unread は、ミュートや続きの位置と合わせて使える', async () => {
        const f = await create();
        const tag = ownTag();
        const from = () => tagged(f, [tag], { ownerId: f.other.id });
        const [read, muted] = [await from(), await from()];
        const rest = [await from(), await from(), await from()].map((n) => n.id);
        await tagged(f, [tag]);
        const over = {
          tag,
          muted: { tags: [], authorIds: [], noteIds: [muted.id] },
          unread: { readNoteIds: [read.id], since: new Date(0) },
          limit: 2,
        };
        const first = await f.repository.list(query(f, over));
        const next = await f.repository.list(query(f, { ...over, after: first.next ?? undefined }));
        expect(next.next).toBeNull();
        expect([...idsOf(first), ...idsOf(next)]).toEqual(
          rest.toSorted((a, b) => (a < b ? 1 : -1)),
        );
      });

      it('followed は、ほかの絞り込みや続きの位置と合わせて使える', async () => {
        const f = await create();
        const tag = ownTag();
        const author = await f.addUser({ displayName: 'フォローした人' });
        const notes = [
          await tagged(f, [tag], { ownerId: author.id }),
          await tagged(f, [tag], { ownerId: f.other.id }),
          await tagged(f, [], { ownerId: author.id }),
        ];
        await tagged(f, [ownTag()], { ownerId: f.other.id });
        const followed = { ownerIds: [author.id], tags: [tagKey(tag)] };
        const all = idsOf(await f.repository.list(query(f, { followed })));
        expect(all.toSorted()).toEqual(notes.map((n) => n.id).toSorted());
        const first = await f.repository.list(query(f, { followed, limit: 2 }));
        expect(idsOf(first)).toEqual(all.slice(0, 2));
        const rest = await f.repository.list(
          query(f, { followed, limit: 2, after: first.next ?? undefined }),
        );
        expect(rest).toMatchObject({ next: null });
        expect(idsOf(rest)).toEqual(all.slice(2));
        expect(idsOf(await f.repository.list(query(f, { followed, tag })))).toEqual(
          all.filter((id) => id !== notes[2]?.id),
        );
      });

      it('updatedSince 以降（その時刻を含む）に公開したノートだけを返す', async () => {
        const f = await create();
        const tag = ownTag();
        const since = new Date('2026-11-26T09:00:00.000+09:00');
        await tagged(f, [tag], {}, { at: new Date(since.getTime() - 1) });
        const exactly = await tagged(f, [tag], {}, { at: since });
        const after = await tagged(f, [tag], {}, { at: new Date(since.getTime() + 1) });

        expect(idsOf(await f.repository.list(query(f, { tag, updatedSince: since })))).toEqual([
          after.id,
          exactly.id,
        ]);
      });

      it('公開し直すと新しい日時の位置に並び、下書きの自動保存では動かない', async () => {
        const f = await create();
        const tag = ownTag();
        const edited = await tagged(f, [tag], {}, { at });
        const republished = await tagged(f, [tag], {}, { at });
        const untouched = await tagged(f, [tag], {}, { at: later });
        await f.repository.update(edited.id, () =>
          write(f, {
            tags: [tag],
            history: autosaveBy(f.owner.id, publishedAt),
          }),
        );
        await f.repository.update(republished.id, () =>
          write(f, {
            tags: [tag],
            history: autosaveBy(f.owner.id, publishedAt),
          }),
        );
        await publish(f, republished.id, publication(f, republished.id, { number: 2 }));

        const page = await f.repository.list(query(f, { tag }));
        expect(idsOf(page)).toEqual([republished.id, untouched.id, edited.id]);
        expect(page.notes[0]?.updatedAt).toEqual(publishedAt);
      });

      describe('findSummaries', () => {
        const byId = (a: NoteSummary, b: NoteSummary) => (a.id < b.id ? -1 : 1);

        it('ids のノートのうち読む人に並べるものを、一覧と同じ形で返す。他人の非公開ノートとないノートは返さない', async () => {
          const f = await create();
          const mine = await published(f, { title: '自分の', tags: ['設計'] });
          const minePrivate = await published(f, { visibility: 'private' });
          const others = await published(f, { ownerId: f.other.id });
          const othersPrivate = await published(f, { ownerId: f.other.id, visibility: 'private' });
          const all = [mine, minePrivate, others, othersPrivate];
          const summary = async (id: string) => {
            const note = await f.repository.findById(id);
            if (note === null) throw new Error('公開したノートが読めない');
            return summaryOf(note);
          };

          const found = await f.repository.findSummaries(
            [...all.map((c) => c.id), crypto.randomUUID()],
            f.owner.id,
          );
          expect(found.toSorted(byId)).toEqual(
            [
              await summary(mine.id),
              await summary(minePrivate.id),
              await summary(others.id),
            ].toSorted(byId),
          );
          const forOther = await f.repository.findSummaries(
            all.map((c) => c.id),
            f.other.id,
          );
          expect(forOther.map((n) => n.id).toSorted()).toEqual(
            [mine.id, others.id, othersPrivate.id].toSorted(),
          );
        });

        it('ids が空なら空', async () => {
          const f = await create();
          expect(await f.repository.findSummaries([], f.owner.id)).toEqual([]);
          // 要求で届いた ID をそのまま渡せる
          expect(await f.repository.findSummaries(['ない'], f.owner.id)).toEqual([]);
        });
      });

      describe('findPublishedBodies', () => {
        const byId = (a: PublishedBody, b: PublishedBody) => (a.id < b.id ? -1 : 1);

        it('検索の見出しを読んだあとで共同編集者を外したら、そのノートの本文は返さない', async () => {
          const f = await create();
          const reader = await f.addUser({ displayName: '読める人' });
          const removed = await published(f, { body: '外したあとは読めない本文' });
          const keep = await published(f, { body: '引き続き読める本文' });
          await share(f, removed.id, 'restricted', [reader.id], null, [f.other.id]);
          await share(f, keep.id, 'restricted', [], null, [f.other.id]);
          const ids = [removed.id, keep.id];
          const summaries = await f.repository.findSummaries(ids, f.other.id);
          expect(summaries.map((n) => n.id).toSorted()).toEqual(ids.toSorted());
          const bodies = async (userId: string) =>
            (await f.repository.findPublishedBodies(ids, userId)).map((b) => b.id).toSorted();
          expect(await bodies(f.other.id)).toEqual(ids.toSorted());

          await share(f, removed.id, 'restricted', [reader.id]);
          expect(await bodies(f.other.id)).toEqual([keep.id]);
          expect(await bodies(reader.id)).toEqual([removed.id]);
          expect(await bodies(f.owner.id)).toEqual(ids.toSorted());
        });

        it('ids のノートのうち読む人に並べる公開したノートの、公開中の版の番号と本文と見出しを返す。公開していない下書きの本文は返さない', async () => {
          const f = await create();
          const headings = [{ depth: 2, text: '手順', anchor: '手順', offset: 0 }];
          const mine = await published(f, { body: '## 手順\n\n自分の本文' }, { headings });
          const others = await published(f, { ownerId: f.other.id, body: '公開した本文' });
          await f.repository.update(others.id, () => write(f, { body: 'まだ公開していない本文' }));

          const found = await f.repository.findPublishedBodies([mine.id, others.id], f.owner.id);
          expect(found.toSorted(byId)).toEqual(
            [
              { id: mine.id, revision: 1, body: '## 手順\n\n自分の本文', headings },
              { id: others.id, revision: 1, body: '公開した本文', headings: [] },
            ].toSorted(byId),
          );
        });

        it('他人の非公開ノート、まだ公開していないノート、ゴミ箱のノート、ないノートは返さない', async () => {
          const f = await create();
          const othersPrivate = await published(f, { ownerId: f.other.id, visibility: 'private' });
          const draft = creation(f, { body: '下書き', history: { kind: 'session' } });
          await f.repository.create(draft);
          const trashed = await published(f);
          await f.repository.changeAccess(trashed.id, () => ({
            kind: 'write',
            change: {
              visibility: 'public',
              readerIds: [],
              coEditorIds: [],
              at,
              trash: { deletedAt: later, purgeAfter: new Date(later.getTime() + 30 * 86_400_000) },
              share: null,
              events: [],
            },
          }));
          const minePrivate = await published(f, { visibility: 'private', body: '自分の非公開' });

          const ids = [othersPrivate.id, draft.id, trashed.id, minePrivate.id, crypto.randomUUID()];
          expect(await f.repository.findPublishedBodies(ids, f.owner.id)).toEqual([
            { id: minePrivate.id, revision: 1, body: '自分の非公開', headings: [] },
          ]);
          expect(
            (await f.repository.findPublishedBodies(ids, f.other.id)).map((b) => b.id),
          ).toEqual([othersPrivate.id]);
        });

        it('ids が空なら空', async () => {
          const f = await create();
          expect(await f.repository.findPublishedBodies([], f.owner.id)).toEqual([]);
          // 要求で届いた ID をそのまま渡せる
          expect(await f.repository.findPublishedBodies(['ない'], f.owner.id)).toEqual([]);
        });
      });
    });

    describe('listOwnDraftsAfter', () => {
      it('ゴミ箱と他人のノートを除き、公開範囲によらず持ち主の最新の下書きを返す', async () => {
        const f = await create();
        const open = await published(f);
        await f.repository.update(open.id, () => write(f, { title: '改訂', body: '公開前の本文' }));
        const restricted = await published(f);
        await share(f, restricted.id, 'restricted', [f.other.id]);
        const hidden = await published(f, { visibility: 'private' });
        const draft = creation(f, { body: '未公開', history: { kind: 'session' } });
        await f.repository.create(draft);
        const other = await published(f, { ownerId: f.other.id });
        await share(f, other.id, 'public', [], null, [f.owner.id]);
        const trashed = await published(f);
        await share(f, trashed.id, 'public', [], {
          deletedAt: later,
          purgeAfter: new Date('2999-01-01T00:00:00.000Z'),
        });
        const ids = [open.id, restricted.id, hidden.id, draft.id].sort();
        const page = (after: string | null, limit: number, selected?: string[]) =>
          f.repository.listOwnDraftsAfter(f.owner.id, after, limit, selected);
        const first = await page(null, 2);
        expect(first.map((n) => n.id)).toEqual(ids.slice(0, 2));
        const rest = await page(first.at(-1)?.id ?? null, 10);
        expect(rest.map((n) => n.id)).toEqual(ids.slice(2));
        expect([...first, ...rest].find((n) => n.id === open.id)).toMatchObject({
          title: '改訂',
          body: '公開前の本文',
        });
        expect((await page(null, 10, [other.id, draft.id, trashed.id])).map((n) => n.id)).toEqual([
          draft.id,
        ]);
      });
    });

    describe('listOwnRestricted', () => {
      it('「指定した人だけ」に公開している自分のノートを、公開した日時の新しい順に、読める人を添えて返す', async () => {
        const f = await create();
        const minutes = (n: number) => new Date(publishedAt.getTime() + n * 60_000);
        const old = await published(f, { title: '前の回' });
        const recent = await published(f, { title: '今回' }, { at: minutes(1) });
        const hidden = await published(f, {}, { at: minutes(2) });
        const alone = await published(f, {}, { at: minutes(3) });
        const trashed = await published(f, {}, { at: minutes(4) });
        const theirs = await published(f, { ownerId: f.other.id }, { at: minutes(5) });
        const draft = creation(f, { body: '未公開', history: { kind: 'session' } });
        await f.repository.create(draft);
        for (const { id } of [old, recent, draft]) await share(f, id, 'restricted', [f.other.id]);
        await share(f, hidden.id, 'private', []);
        await share(f, alone.id, 'restricted', []);
        await share(f, theirs.id, 'restricted', [f.owner.id]);
        await share(f, trashed.id, 'restricted', [f.other.id], {
          deletedAt: later,
          purgeAfter: new Date('2999-01-01T00:00:00.000Z'),
        });
        // 公開していない書き直しのタイトルは返さない
        await f.repository.update(recent.id, () => write(f, { title: '次回の下書き' }));
        const expected = [recent, old].map(({ id, title }) => ({
          id,
          title,
          readers: [expect.objectContaining({ id: f.other.id })],
        }));
        expect(await f.repository.listOwnRestricted(f.owner.id, 10)).toEqual(expected);
        expect(await f.repository.listOwnRestricted(f.owner.id, 1)).toEqual(expected.slice(0, 1));
      });
    });

    describe('listPublicAfter', () => {
      const trash = {
        deletedAt: later,
        purgeAfter: new Date(later.getTime() + 30 * 86_400_000),
      };
      /** ほかのテストのノートと同じ DB に並ぶ実装でも、このテストのノートだけを見る */
      const idsAfter = async (f: NoteRepositoryFixture, afterNumber: number, limit = 100) =>
        (await f.repository.listPublicAfter(afterNumber, limit)).map((note) => note.id);
      const numberOf = async (f: NoteRepositoryFixture, id: string) => {
        const note = await f.repository.findById(id);
        if (note === null) throw new Error(`公開したノート ${id} がない`);
        return note.number;
      };

      it('公開ノートを番号の小さい順に、公開中の版の見出しと本文で返す。公開していない書き直しは返さない', async () => {
        const f = await create();
        const first = await published(f, { title: '一つ目', tags: ['設計'], body: '公開した本文' });
        const second = await published(f, { ownerId: f.other.id, body: '二つ目の本文' });
        await f.repository.update(first.id, () =>
          write(f, { title: '書きかけ', body: '書きかけ' }),
        );
        const before = (await numberOf(f, first.id)) - 1;

        const [summary] = await f.repository.findSummaries([first.id], f.owner.id);
        const notes = await f.repository.listPublicAfter(before, 100);
        expect(notes.map((note) => note.id)).toEqual([first.id, second.id]);
        expect(notes[0]).toEqual({ ...summary, body: '公開した本文' });
        expect(notes[0]).toMatchObject({ title: '一つ目', tags: ['設計'] });
        expect(notes[1]).toMatchObject({ owner: { id: f.other.id }, body: '二つ目の本文' });
      });

      it('afterNumber より大きい番号だけを limit 件まで返す。公開し直しても番号の位置は変わらない', async () => {
        const f = await create();
        const ids: string[] = [];
        for (let i = 0; i < 3; i++) ids.push((await published(f)).id);
        const [a = '', b = '', c = ''] = ids;
        const before = (await numberOf(f, a)) - 1;

        expect(await idsAfter(f, before, 2)).toEqual([a, b]);
        await f.repository.update(c, () => write(f, { title: '題', body: '書き直した本文' }));
        const again = publication(f, c, {
          number: 2,
          at: new Date(publishedAt.getTime() + 60_000),
        });
        await publish(f, c, again);
        expect(await idsAfter(f, await numberOf(f, b), 2)).toEqual([c]);
        expect(await idsAfter(f, await numberOf(f, c), 2)).toEqual([]);
      });

      it('非公開ノート、まだ公開していないノート、ゴミ箱のノートは返さない', async () => {
        const f = await create();
        const shown = await published(f);
        const before = (await numberOf(f, shown.id)) - 1;
        await published(f, { visibility: 'private' });
        await f.repository.create(creation(f, { body: '下書き', history: { kind: 'session' } }));
        const trashed = await published(f);
        await f.repository.changeAccess(trashed.id, () => ({
          kind: 'write',
          change: {
            visibility: 'public',
            readerIds: [],
            coEditorIds: [],
            at,
            trash,
            share: null,
            events: [],
          },
        }));

        expect(await idsAfter(f, before)).toEqual([shown.id]);
      });
    });

    describe('listTaskNotes', () => {
      const yesterday = new Date('2026-12-15T18:00:00.000+09:00');
      const task = '- [ ] 用事';
      const calls = (person: NoteOwner) => ({ mentions: [{ userId: person.id, sentence: '' }] });
      const trashed = { deletedAt: later, purgeAfter: later };
      const list = (f: NoteRepositoryFixture, query: Omit<TaskNoteQuery, 'userId' | 'limit'>) =>
        f.repository.listTaskNotes({ userId: f.owner.id, limit: 20, ...query });

      it('自分のノートは、公開したかによらず下書きを、更新の新しい順に返す。[ ] のないノート、ゴミ箱のノート、ほかの人のノートは返さない', async () => {
        const f = await create();
        const note = await published(f, { title: '手順書', tags: ['定例'], body: task });
        await f.repository.update(note.id, () =>
          write(f, { title: '改訂中', tags: ['設計'], body: `${task}\n- [ ] 追加`, at: yesterday }),
        );
        const memo = creation(f, { body: task });
        await f.repository.create(memo);
        await f.repository.create(creation(f, { body: '- [x] 済み' }));
        const trash = await published(f, { body: task });
        await share(f, trash.id, 'public', [], trashed);
        await published(f, { ownerId: f.other.id, body: task });

        const page = await list(f, { assigned: true });
        expect(page).toEqual({
          notes: [
            {
              id: note.id,
              owner: f.owner,
              title: '改訂中',
              tags: ['設計'],
              body: `${task}\n- [ ] 追加`,
              version: 1,
              published: true,
              updatedAt: yesterday,
            },
            {
              id: memo.id,
              owner: f.owner,
              title: '',
              tags: [],
              body: task,
              version: 0,
              published: false,
              updatedAt: at,
            },
          ],
          next: null,
        });
        // 自分しか読まないものは、公開中の版があっても「ほかの人が読める」とはしない
        await share(f, note.id, 'private', []);
        expect((await list(f, { assigned: true })).notes.map((n) => n.published)).toEqual([
          false,
          false,
        ]);
        // タグは下書きで見る
        const tagged = async (tag: string) =>
          (await list(f, { assigned: false, tag: tagKey(tag) })).notes.map((n) => n.id);
        expect(await tagged('設計')).toEqual([note.id]);
        expect(await tagged('定例')).toEqual([]);
      });

      it('assigned なら、ほかの人のノートのうち、共同編集者になっているものの下書きと、自分を呼んでいて読めるものの公開中の版を足す', async () => {
        const f = await create();
        const others = { ownerId: f.other.id, body: task };
        const called = await published(f, { ...others, title: '議事録' }, calls(f.owner));
        // 公開したあとの書きかけは見せない
        await f.repository.update(called.id, () =>
          write(f, { title: '書きかけ', body: `${task}\n秘密`, at: yesterday }),
        );
        const limited = await published(f, others, calls(f.owner));
        await share(f, limited.id, 'restricted', [f.owner.id]);
        const together = creation(f, { ...others, title: '草案' });
        await f.repository.create(together);
        await share(f, together.id, 'public', [], null, [f.owner.id]);

        // 読めないもの、自分を呼んでいないもの、公開中の版では済んでいるもの、ゴミ箱のもの
        const unreadable = await published(f, others, calls(f.owner));
        await share(f, unreadable.id, 'restricted', []);
        const hidden = await published(f, others, calls(f.owner));
        await share(f, hidden.id, 'private', []);
        await published(f, others, calls(f.other));
        const done = await published(f, { ...others, body: '- [x] 用事' }, calls(f.owner));
        await f.repository.update(done.id, () => write(f, { body: task, at: yesterday }));
        const trash = await published(f, others, calls(f.owner));
        await share(f, trash.id, 'public', [], trashed);

        const { notes } = await list(f, { assigned: true });
        const byId = new Map(notes.map((note) => [note.id, note]));
        expect(new Set(byId.keys())).toEqual(new Set([called.id, limited.id, together.id]));
        expect(byId.get(called.id)).toEqual({
          id: called.id,
          owner: f.other,
          title: '議事録',
          tags: [],
          body: task,
          version: null,
          published: true,
          updatedAt: publishedAt,
        });
        expect(byId.get(together.id)).toMatchObject({
          title: '草案',
          version: 0,
          published: false,
        });
        expect((await list(f, { assigned: false })).notes).toEqual([]);
      });

      it('limit 件ずつ、抜けも重なりもなく続きを読める', async () => {
        const f = await create();
        const ids: string[] = [];
        for (let i = 0; i < 2; i++) {
          const own = creation(f, { body: task });
          await f.repository.create(own);
          const called = await published(f, { ownerId: f.other.id, body: task }, calls(f.owner));
          ids.push(own.id, called.id);
        }
        const found: string[] = [];
        let after: NoteCursor | undefined;
        do {
          const page = await f.repository.listTaskNotes({
            userId: f.owner.id,
            assigned: true,
            limit: 1,
            ...(after && { after }),
          });
          expect(page.notes).toHaveLength(1);
          found.push(...page.notes.map((n) => n.id));
          after = page.next ?? undefined;
        } while (after);
        expect(found).toEqual((await list(f, { assigned: true })).notes.map((n) => n.id));
        expect(new Set(found)).toEqual(new Set(ids));
      });
    });

    describe('listDrafts', () => {
      const yesterday = new Date('2026-12-15T18:00:00.000+09:00');
      const today = new Date('2026-12-16T09:00:00.000+09:00');

      /** ゴミ箱に移す。公開範囲はそのまま */
      const trash = (f: NoteRepositoryFixture, id: string) =>
        f.repository.changeAccess(id, (current) => ({
          kind: 'write',
          change: {
            visibility: current?.visibility ?? 'public',
            readerIds: [],
            coEditorIds: [],
            at: today,
            trash: { deletedAt: today, purgeAfter: new Date('2027-01-15T09:00:00.000+09:00') },
            share: null,
            events: [],
          },
        }));

      const draftOf = async (f: NoteRepositoryFixture, id: string) => {
        const draft = await f.repository.findDraft(id);
        if (draft === null) throw new Error(`ノート ${id} の下書きが読めない`);
        return draft;
      };

      it('まだ公開していないノートと、公開していない変更があるノートの下書きを、下書きを更新した日時の新しい順に findDraft と同じ形に通し番号を付けて返す', async () => {
        const f = await create();
        // 前に公開し、昨日に下書きだけを改訂した手順書
        const revised = await published(f, { title: '手順書' }, { at: publishedAt });
        await f.repository.update(revised.id, () =>
          write(f, { title: '手順書', body: '改訂中の本文', at: yesterday }),
        );
        // 今日書き始めた無題のメモと、作っただけで何も書いていないノート
        const memo = creation(f, { body: '今日のメモ', history: { kind: 'session' }, at: today });
        await f.repository.create(memo);
        const empty = creation(f);
        await f.repository.create(empty);
        const number = await numberOf(f, revised.id);

        const page = await f.repository.listDrafts({ userId: f.owner.id, limit: 20 });
        expect(page).toEqual({
          drafts: [
            { ...(await draftOf(f, memo.id)), number: number + 1 },
            { ...(await draftOf(f, revised.id)), number },
            { ...(await draftOf(f, empty.id)), number: number + 2 },
          ],
          next: null,
        });
        expect(page.drafts.map((d) => d.updatedAt)).toEqual([today, yesterday, at]);
      });

      it('公開中の版と同じ内容のノート（変更のない公開済み、同じ内容に戻したもの）、ゴミ箱のノート、ほかの人のノートは返さない', async () => {
        const f = await create();
        await published(f);
        const reverted = await published(f, { title: '戻した' });
        await f.repository.update(reverted.id, () =>
          write(f, { title: '戻した', body: '本文', at: yesterday }),
        );
        const trashedDraft = creation(f, { title: 'ゴミ箱', history: { kind: 'session' } });
        await f.repository.create(trashedDraft);
        await trash(f, trashedDraft.id);
        const trashedRevision = await published(f, { title: 'ゴミ箱の改訂' });
        await f.repository.update(trashedRevision.id, () => write(f, { body: '改訂', at: today }));
        await trash(f, trashedRevision.id);
        await f.repository.create(
          creation(f, { ownerId: f.other.id, title: '他人の下書き', history: { kind: 'session' } }),
        );

        expect(await f.repository.listDrafts({ userId: f.owner.id, limit: 20 })).toEqual({
          drafts: [],
          next: null,
        });
      });

      it('terms があれば、どの語も下書きの題か本文にそのまま含むものだけを返す。英字の大小は区別せず、% と _ は文字として探す', async () => {
        const f = await create();
        const make = async (title: string, body: string, minute: number) => {
          const c = creation(f, {
            title,
            body,
            at: new Date(yesterday.getTime() + minute * 60_000),
          });
          await f.repository.create(c);
          return c.id;
        };
        const both = await make('Alpaca 計画', '予算は来週決める', 1);
        const inBody = await make('', 'alpaca の予算 50%', 2);
        await make('Alpaca だけ', '本文', 3);
        const found = async (...terms: string[]) =>
          (await f.repository.listDrafts({ userId: f.owner.id, terms, limit: 20 })).drafts.map(
            (d) => d.id,
          );
        expect(await found('ALPACA', '予算')).toEqual([inBody, both]);
        expect(await found('0%')).toEqual([inBody]);
        expect(await found('5_%')).toEqual([]);

        const first = await f.repository.listDrafts({
          userId: f.owner.id,
          terms: ['alpaca', '予算'],
          limit: 1,
        });
        expect(first.drafts.map((d) => d.id)).toEqual([inBody]);
        const rest = await f.repository.listDrafts({
          userId: f.owner.id,
          terms: ['alpaca', '予算'],
          limit: 1,
          after: first.next ?? undefined,
        });
        expect(rest.drafts.map((d) => d.id)).toEqual([both]);
        expect(rest.next).toBeNull();
      });

      it('wholeIdentifiers なら、語の識別子を識別子全体で照合する。省けば識別子の途中にも一致する', async () => {
        const f = await create();
        const make = async (title: string, body: string, minute: number) => {
          const c = creation(f, {
            title,
            body,
            at: new Date(yesterday.getTime() + minute * 60_000),
          });
          await f.repository.create(c);
          return c.id;
        };
        const other = await make('ERR_420 の復旧', '別の番号', 1);
        const inTitle = await make('err_42 の復旧', '本文', 2);
        const inBody = await make('復旧', '手順ERR_42。', 3);
        const found = async (over: { wholeIdentifiers?: boolean }) =>
          (
            await f.repository.listDrafts({
              userId: f.owner.id,
              terms: ['ERR_42', '復旧'],
              limit: 20,
              ...over,
            })
          ).drafts.map((d) => d.id);
        expect(await found({ wholeIdentifiers: true })).toEqual([inBody, inTitle]);
        expect(await found({})).toEqual([inBody, inTitle, other]);
      });

      it('濁点を分けて書いた（NFD の）下書きも、ふつうに書いた（NFC の）語で探せる', async () => {
        const f = await create();
        const make = async (title: string, body: string, minute: number) => {
          const c = creation(f, {
            title,
            body,
            at: new Date(yesterday.getTime() + minute * 60_000),
          });
          await f.repository.create(c);
          return c.id;
        };
        const inTitle = await make('ガイド'.normalize('NFD'), '本文', 1);
        const inBody = await make('題', 'ガイドを読む'.normalize('NFD'), 2);
        // 濁点のない語は別の語
        await make('カイト', '本文', 3);
        const { drafts } = await f.repository.listDrafts({
          userId: f.owner.id,
          terms: ['ガイド'],
          limit: 20,
        });
        expect(drafts.map((d) => d.id)).toEqual([inBody, inTitle]);
      });

      it('公開したあとの改訂は、公開中の版ではなく下書きの言葉で探す', async () => {
        const f = await create();
        const revised = await published(f, { title: '手順書', body: '古い言葉' });
        await f.repository.update(revised.id, () =>
          write(f, { title: '手順書', body: '新しい言葉', at: yesterday }),
        );
        const found = async (term: string) =>
          (
            await f.repository.listDrafts({ userId: f.owner.id, terms: [term], limit: 20 })
          ).drafts.map((d) => d.id);
        expect(await found('新しい言葉')).toEqual([revised.id]);
        expect(await found('古い言葉')).toEqual([]);
      });

      it('state が unpublished なら、公開したことのあるノートを除き、件数にも数えない', async () => {
        const f = await create();
        const memo = creation(f, { title: 'まだ公開していない', at: yesterday });
        await f.repository.create(memo);
        const revised = await published(f);
        await f.repository.update(revised.id, () =>
          write(f, { title: '題', body: '改訂', at: today }),
        );
        const page = await f.repository.listDrafts({
          userId: f.owner.id,
          state: 'unpublished',
          limit: 1,
        });
        expect(page.drafts.map((d) => d.id)).toEqual([memo.id]);
        expect(page.next).toBeNull();
      });

      it('公開の状態とタグで自分のノートを分け、countOwn はそれぞれの件数を返す。ゴミ箱とほかの人のノートは数えない', async () => {
        const f = await create();
        const memo = creation(f, {
          title: 'メモ',
          tags: ['定例'],
          history: { kind: 'session' },
          at: yesterday,
        });
        await f.repository.create(memo);
        const shared = await published(f, { tags: ['定例', '設計'] });
        const hidden = await published(f, { visibility: 'private' });
        await f.repository.update(hidden.id, () => write(f, { body: '改訂', at: today }));
        await trash(f, (await published(f, { tags: ['定例'] })).id);
        await published(f, { ownerId: f.other.id, tags: ['定例'] });
        const found = async (query: Omit<DraftListQuery, 'userId' | 'limit'>) =>
          (await f.repository.listDrafts({ userId: f.owner.id, limit: 20, ...query })).drafts.map(
            (d) => d.id,
          );

        expect(new Set(await found({ state: 'all' }))).toEqual(
          new Set([memo.id, shared.id, hidden.id]),
        );
        expect(await found({ state: 'unpublished' })).toEqual([memo.id]);
        expect(await found({ state: 'public' })).toEqual([shared.id]);
        expect(await found({ state: 'private' })).toEqual([hidden.id]);
        // 書いたものがあっても、まだ公開していないノートは含めない
        expect(await found({ state: 'changed' })).toEqual([hidden.id]);
        expect(new Set(await found({ state: 'all', tag: tagKey('定例') }))).toEqual(
          new Set([memo.id, shared.id]),
        );
        expect(await found({ state: 'public', tag: tagKey('定') })).toEqual([]);

        const counts = await f.repository.countOwn(f.owner.id);
        expect({ ...counts, tags: new Map(counts.tags.map((t) => [t.name, t.count])) }).toEqual({
          all: 3,
          unpublished: 1,
          changed: 1,
          public: 1,
          restricted: 0,
          private: 1,
          co_editing: 0,
          tags: new Map([
            ['定例', 2],
            ['設計', 1],
          ]),
        });
      });

      it('co_editing なら、自分のノートの代わりに、共同編集者になっているノートを公開したかによらず返す。ゴミ箱のノートと外されたノートは除き、countOwn は all に入れずに数える', async () => {
        const f = await create();
        const invite = (id: string, trash: NoteAccessChange['trash'] = null) =>
          share(f, id, 'public', [], trash, [f.other.id]);
        const shared = await published(f, { title: '手順', tags: ['設計'] });
        const memo = creation(f, { title: '草案', at: yesterday, dailyDate: '2026-11-26' });
        await f.repository.create(memo);
        const trashed = await published(f);
        const removed = await published(f);
        await published(f);
        const own = await published(f, { ownerId: f.other.id });
        for (const { id } of [shared, memo, trashed, removed]) await invite(id);
        await invite(trashed.id, { deletedAt: later, purgeAfter: later });
        await share(f, removed.id, 'public', []);

        const found = async (query: Omit<DraftListQuery, 'userId' | 'limit'>) =>
          new Set(
            (await f.repository.listDrafts({ userId: f.other.id, limit: 20, ...query })).drafts.map(
              (d) => d.id,
            ),
          );
        const sharedList = await f.repository.listDrafts({
          userId: f.other.id,
          state: 'co_editing',
          limit: 20,
        });
        expect(sharedList.drafts.find((d) => d.id === memo.id)).not.toHaveProperty('dailyDate');
        expect(await found({ state: 'co_editing' })).toEqual(new Set([shared.id, memo.id]));
        expect(await found({ state: 'co_editing', tag: tagKey('設計') })).toEqual(
          new Set([shared.id]),
        );
        expect(await found({ state: 'co_editing', terms: ['草案'] })).toEqual(new Set([memo.id]));
        expect(await found({ state: 'all' })).toEqual(new Set([own.id]));
        expect(await f.repository.countOwn(f.other.id)).toMatchObject({
          all: 1,
          co_editing: 2,
          tags: [],
        });
        expect(await f.repository.countOwn(f.owner.id)).toMatchObject({ all: 4, co_editing: 0 });
      });

      it('title なら、下書きの題がそのまま同じ自分のノートだけを返す', async () => {
        const f = await create();
        const memo = creation(f, { title: '2026-11-26', at: yesterday });
        await f.repository.create(memo);
        const shared = await published(f, { title: '2026-11-26' });
        const renamed = await published(f, { title: '2026-11-26' });
        await f.repository.update(renamed.id, () => write(f, { title: '変えた題', at: today }));
        await f.repository.create(creation(f, { title: '2026-11-26 定例', at: today }));
        await published(f, { ownerId: f.other.id, title: '2026-11-26' });
        const page = await f.repository.listDrafts({
          userId: f.owner.id,
          state: 'all',
          title: '2026-11-26',
          limit: 20,
        });
        expect(new Set(page.drafts.map((d) => d.id))).toEqual(new Set([memo.id, shared.id]));
      });

      it('ノートが 1 つもなければ、countOwn はどれも 0', async () => {
        const f = await create();
        expect(await f.repository.countOwn(f.owner.id)).toEqual({
          all: 0,
          unpublished: 0,
          changed: 0,
          public: 0,
          restricted: 0,
          private: 0,
          co_editing: 0,
          tags: [],
        });
      });

      it('公開し直して変更がなくなったノートは返さない', async () => {
        const f = await create();
        const c = await published(f);
        await f.repository.update(c.id, () =>
          write(f, { title: '題', body: '改訂', at: yesterday }),
        );
        expect(
          (await f.repository.listDrafts({ userId: f.owner.id, limit: 20 })).drafts.map(
            (d) => d.id,
          ),
        ).toEqual([c.id]);
        await publish(f, c.id, publication(f, c.id, { number: 2, at: today }));
        expect(await f.repository.listDrafts({ userId: f.owner.id, limit: 20 })).toEqual({
          drafts: [],
          next: null,
        });
      });

      it('下書きを更新した日時が同じなら ID の大きい順。limit 件ずつ返し、続きがあれば next の位置から次のページを返す', async () => {
        const f = await create();
        const sameTime = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()].toSorted(
          (a, b) => (a < b ? 1 : -1),
        );
        for (const id of sameTime) await f.repository.create(creation(f, { id, at: yesterday }));
        const newest = creation(f, { at: today });
        await f.repository.create(newest);
        const all = [newest.id, ...sameTime];

        const first = await f.repository.listDrafts({ userId: f.owner.id, limit: 2 });
        expect(first.drafts.map((d) => d.id)).toEqual(all.slice(0, 2));
        expect(first.next).toEqual({ updatedAt: yesterday, id: all[1] });
        const last = await f.repository.listDrafts({
          userId: f.owner.id,
          limit: 2,
          after: first.next ?? undefined,
        });
        // ちょうど limit 件で終わるなら、next は null
        expect(last.drafts.map((d) => d.id)).toEqual(all.slice(2));
        expect(last.next).toBeNull();
      });
    });

    describe('setRelationHidden', () => {
      it('持ち主が外した関係だけを、付けられたノートの側で外したものとして返す。戻せて、更新した日時と版は変わらない', async () => {
        const f = await create();
        const [target, source] = [await published(f), await published(f)];
        const [hidden, kept] = [relationTo(target.id), relationTo(target.id, { kind: 'resolves' })];
        await relate(f, source.id, [hidden, kept]);
        const before = await f.repository.findDraft(target.id);
        const set = (value: boolean) =>
          f.repository.setRelationHidden(target.id, f.owner.id, hidden.id, value);
        const read = async (id: string) =>
          (await f.repository.listRelations(id, f.other.id)).map((r) => [r.relation.id, r.hidden]);

        // 2 回外しても、1 回戻せば戻る
        expect([await set(true), await set(true)]).toEqual([true, true]);
        expect(await read(target.id)).toEqual([
          [hidden.id, true],
          [kept.id, false],
        ]);
        expect(await read(source.id)).toEqual([
          [hidden.id, false],
          [kept.id, false],
        ]);
        expect(await f.repository.findDraft(target.id)).toEqual(before);

        expect([await set(false), await set(false)]).toEqual([true, true]);
        expect(await read(target.id)).toEqual([
          [hidden.id, false],
          [kept.id, false],
        ]);
      });

      it('ノートを引き継いでも、前の持ち主が外した関係は外したまま', async () => {
        const f = await create();
        const left = await f.addUser({ displayName: '利用を終了した人', disabled: true });
        const [target, source] = [await published(f, { ownerId: left.id }), await published(f)];
        const relation = relationTo(target.id);
        await relate(f, source.id, [relation]);
        await f.repository.setRelationHidden(target.id, left.id, relation.id, true);
        await f.repository.transferNotes({
          fromId: left.id,
          toId: f.other.id,
          audit: {
            actorId: null,
            action: 'user.notes_transferred',
            targetId: left.id,
            at: later,
          },
          detail: () => '',
        });
        expect((await f.repository.findDraft(target.id))?.ownerId).toBe(f.other.id);
        expect((await f.repository.listRelations(target.id, f.owner.id))[0]?.hidden).toBe(true);
      });

      it('ほかの人のノート・ゴミ箱のノート・ないノートは変えずに false を返す', async () => {
        const f = await create();
        const [target, source] = [await published(f), await published(f)];
        const relation = relationTo(target.id);
        await relate(f, source.id, [relation]);
        const hide = (id: string, ownerId = f.owner.id) =>
          f.repository.setRelationHidden(id, ownerId, relation.id, true);
        expect(await hide(target.id, f.other.id)).toBe(false);
        expect(await hide(crypto.randomUUID())).toBe(false);
        expect(await hide('no-such-note')).toBe(false);
        expect((await f.repository.listRelations(target.id, f.owner.id))[0]?.hidden).toBe(false);
        await discard(f, target.id);
        expect(await hide(target.id)).toBe(false);
      });
    });

    describe('setPinned', () => {
      const day = (n: number) => new Date(`2026-12-0${n}T09:00:00.000+09:00`);

      it('留めたノートを pinnedFirst の一覧の先頭に集め、組の中は新しい順にして、組をまたいで続きを読める。外すと元の位置に戻る', async () => {
        const f = await create();
        const [a, b, c, d] = [4, 3, 2, 1].map((n) => creation(f, { at: day(n) })) as [
          NoteCreation,
          NoteCreation,
          NoteCreation,
          NoteCreation,
        ];
        for (const note of [a, b, c, d]) await f.repository.create(note);
        // 2 回留めても同じ
        for (const { id } of [d, b, b]) {
          expect(await f.repository.setPinned(id, f.owner.id, true)).toBe(true);
        }
        /** 1 件ずつ、続きがなくなるまで読む */
        const read = async (query: Partial<DraftListQuery>) => {
          const found: string[] = [];
          let after: DraftListQuery['after'];
          do {
            const page = await f.repository.listDrafts({
              userId: f.owner.id,
              limit: 1,
              after,
              ...query,
            });
            found.push(...page.drafts.map((draft) => draft.id));
            after = page.next ?? undefined;
          } while (after !== undefined);
          return found;
        };
        expect(await read({ pinnedFirst: true })).toEqual([b.id, d.id, a.id, c.id]);
        expect(await read({})).toEqual([a.id, b.id, c.id, d.id]);

        expect(await f.repository.setPinned(b.id, f.owner.id, false)).toBe(true);
        expect(await read({ pinnedFirst: true })).toEqual([d.id, a.id, b.id, c.id]);
      });

      it('留めても更新した日時とバージョン番号は変わらず、書いても留めたまま', async () => {
        const f = await create();
        const c = creation(f, { at: day(1) });
        await f.repository.create(c);
        const before = await f.repository.findDraft(c.id);
        await f.repository.setPinned(c.id, f.owner.id, true);
        expect(await f.repository.findDraft(c.id)).toEqual({ ...before, pinned: true });
        await f.repository.update(c.id, () => write(f, { title: '題', body: '本文', at: day(2) }));
        expect(await f.repository.findDraft(c.id)).toMatchObject({ title: '題', pinned: true });
      });

      it('ほかの人のノート・ゴミ箱のノート・ないノートは留めずに false を返す', async () => {
        const f = await create();
        const c = creation(f);
        await f.repository.create(c);
        expect(await f.repository.setPinned(c.id, f.other.id, true)).toBe(false);
        await f.repository.changeAccess(c.id, () => ({
          kind: 'write',
          change: {
            visibility: 'public',
            readerIds: [],
            coEditorIds: [],
            at: day(2),
            trash: { deletedAt: day(2), purgeAfter: day(9) },
            share: null,
            events: [],
          },
        }));
        expect(await f.repository.setPinned(c.id, f.owner.id, true)).toBe(false);
        expect(await f.repository.setPinned(crypto.randomUUID(), f.owner.id, true)).toBe(false);
        expect(await f.repository.setPinned('no-such-note', f.owner.id, true)).toBe(false);
        expect(await f.repository.findDraft(c.id)).toMatchObject({ pinned: false });
      });
    });

    describe('setStatus', () => {
      /** このノートの「この情報は古い」の切り替えの記録 */
      const statusChanges = async (f: NoteRepositoryFixture, id: string) =>
        (await f.repository.listChanges(null, 10_000))
          .filter((change) => change.noteId === id && change.kind === 'status')
          .map((change) => change.at);

      it('印はノートを読むどの形にも出て、ほかの値は変えない。変わったときだけ変更履歴に残す', async () => {
        const f = await create();
        const c = await published(f);
        const read = async () => ({
          note: await f.repository.findById(c.id),
          draft: await f.repository.findDraft(c.id),
          summaries: await f.repository.findSummaries([c.id], f.other.id),
        });
        const before = await read();
        expect(before.note).toMatchObject({ status: 'normal' });

        for (const time of [at, later]) {
          expect(
            await f.repository.setStatus(c.id, f.owner.id, { status: 'outdated' }, time),
          ).toEqual({
            status: 'outdated',
            successorId: null,
          });
        }
        expect(await read()).toEqual({
          note: { ...before.note, status: 'outdated' },
          draft: { ...before.draft, status: 'outdated' },
          summaries: before.summaries.map((note) => ({ ...note, status: 'outdated' })),
        });
        expect(await statusChanges(f, c.id)).toEqual([at]);

        expect(await f.repository.setStatus(c.id, f.owner.id, { status: 'normal' }, later)).toEqual(
          {
            status: 'normal',
            successorId: null,
          },
        );
        expect(await read()).toEqual(before);
        expect(await statusChanges(f, c.id)).toEqual([at, later]);
      });

      it('新しいノートを選ぶと公開したノートに出る。印がなければ選べない。省けば変えず、null か印を外せば忘れる。変わったときだけ変更履歴に残す', async () => {
        const f = await create();
        const c = await published(f);
        const first = (await published(f)).id;
        const second = (await published(f)).id;
        const steps: [StatusChange, string | null, changed: boolean][] = [
          [{ successorId: first }, null, false],
          [{ status: 'outdated', successorId: first }, first, true],
          [{ status: 'outdated' }, first, false],
          [{ successorId: second }, second, true],
          [{ status: 'outdated', successorId: null }, null, true],
          [{ status: 'outdated', successorId: first }, first, true],
          [{ status: 'normal', expectedSuccessorId: first }, null, true],
          [{ status: 'outdated' }, null, true],
        ];
        let status: NoteStatus = 'normal';
        for (const [change, successorId, changed] of steps) {
          const before = (await statusChanges(f, c.id)).length;
          status = change.status ?? status;
          const state = { status, successorId };
          expect(await f.repository.setStatus(c.id, f.owner.id, change, at)).toEqual(state);
          expect(await f.repository.findById(c.id)).toMatchObject(state);
          expect((await statusChanges(f, c.id)).length - before).toBe(changed ? 1 : 0);
        }
      });

      it('まだ公開していないノートにも付けられ、書いても公開しても付いたまま', async () => {
        const f = await create();
        const c = creation(f);
        await f.repository.create(c);
        await f.repository.setStatus(c.id, f.owner.id, { status: 'outdated' }, at);
        await f.repository.update(c.id, () => write(f, { title: '題', body: '本文' }));
        await publish(f, c.id, publication(f, c.id));
        expect(await f.repository.findById(c.id)).toMatchObject({
          title: '題',
          status: 'outdated',
        });
      });

      it('表示されなくなった案内先はリンクがない場合と同じように選び直せる', async () => {
        const f = await create();
        const old = await published(f);
        const a = await published(f, { ownerId: f.other.id });
        const b = await published(f);
        const set = (change: StatusChange) =>
          f.repository.setStatus(old.id, f.owner.id, change, at);
        await set({ status: 'outdated', successorId: a.id });
        await share(f, a.id, 'private', []);
        expect(
          await set({ successorId: b.id, expectedSuccessorId: null, successorRevision: 1 }),
        ).toEqual({ status: 'outdated', successorId: b.id });
      });

      it('別画面で同じ案内先から差し替えると一方だけが保存される', async () => {
        const f = await create();
        const old = await published(f);
        const a = await published(f);
        const b = await published(f);
        const c = await published(f);
        const set = (change: StatusChange) =>
          f.repository.setStatus(old.id, f.owner.id, change, at);
        await set({ status: 'outdated', successorId: a.id });
        const results = await Promise.all(
          [b, c].map((note) =>
            set({ successorId: note.id, expectedSuccessorId: a.id, successorRevision: 1 }),
          ),
        );
        const saved = (await f.repository.findById(old.id))?.successorId;
        expect([b.id, c.id]).toContain(saved);
        expect(results).toContainEqual({ status: 'outdated', successorId: saved });
        expect(results).toContain('successor_replaced');
        expect(await statusChanges(f, old.id)).toHaveLength(2);
      });

      it('表示中のリンクや選んだ版が変わっていたら、案内も履歴も変えない', async () => {
        const f = await create();
        const a = await published(f);
        const b = await published(f);
        const c = await published(f);
        const set = (change: StatusChange) => f.repository.setStatus(a.id, f.owner.id, change, at);
        await set({ status: 'outdated', successorId: c.id, successorRevision: 1 });
        expect(await set({ successorId: null, expectedSuccessorId: b.id })).toBe(
          'successor_replaced',
        );
        expect(
          await set({ successorId: b.id, expectedSuccessorId: null, successorRevision: 1 }),
        ).toBe('successor_replaced');
        expect(await set({ successorId: b.id, successorRevision: 2 })).toBe(
          'successor_republished',
        );
        expect((await f.repository.findById(a.id))?.successorId).toBe(c.id);
        expect(await statusChanges(f, a.id)).toEqual([at]);
        expect(await set({ successorId: null, expectedSuccessorId: c.id })).toEqual({
          status: 'outdated',
          successorId: null,
        });
      });

      it('途中のノートを読めない人には、案内がどこへ戻るかを知らせない', async () => {
        const f = await create();
        const a = await published(f);
        const b = await published(f, { ownerId: f.other.id });
        const c = await published(f, { ownerId: f.other.id, visibility: 'private' });
        const link = (id: string, ownerId: string, successorId: string) =>
          f.repository.setStatus(id, ownerId, { status: 'outdated', successorId }, at);
        await link(b.id, f.other.id, c.id);
        const saved = { status: 'outdated', successorId: b.id };
        expect(await link(a.id, f.owner.id, b.id)).toEqual(saved);
        expect(await f.repository.setStatus(a.id, f.owner.id, { status: 'normal' }, at)).toBe(
          'successor_replaced',
        );
        await f.repository.setStatus(
          a.id,
          f.owner.id,
          { status: 'normal', expectedSuccessorId: b.id },
          at,
        );
        await link(c.id, f.other.id, a.id);
        expect(await link(a.id, f.owner.id, b.id)).toEqual(saved);
        const step = (from: string, viewer: string) =>
          f.repository.findSuccessorStep(c.id, from, viewer);
        expect(await step(f.owner.id, f.other.id)).toBeNull();
        expect(await step(f.other.id, f.owner.id)).toBeNull();
        expect(await step(f.other.id, f.other.id)).toMatchObject({
          id: c.id,
          ownerId: f.other.id,
          successorId: a.id,
          status: 'outdated',
        });
        await share(f, c.id, 'public', []);
        expect(await step(f.other.id, f.owner.id)).toMatchObject({
          id: c.id,
          ownerId: f.other.id,
          successorId: a.id,
          status: 'outdated',
        });
        expect(await link(a.id, f.owner.id, b.id)).toBe('successor_cycle');
        expect(await statusChanges(f, a.id)).toEqual([at, at, at]);
      });

      it('互いを案内する書き込みが同時に届いても一方だけを保存し、3件で戻る案内も止める', async () => {
        const f = await create();
        const a = await published(f);
        const b = await published(f);
        const c = await published(f);
        const link = (id: string, successorId: string) =>
          f.repository.setStatus(id, f.owner.id, { status: 'outdated', successorId }, at);
        const results = await Promise.all([link(a.id, b.id), link(b.id, a.id)]);
        expect(results).toContain('successor_cycle');
        const [first, last] = results[0] === 'successor_cycle' ? [b, a] : [a, b];
        expect((await f.repository.findById(first.id))?.successorId).toBe(last.id);
        expect(await statusChanges(f, last.id)).toEqual([]);
        await link(last.id, c.id);
        expect(await link(c.id, first.id)).toBe('successor_cycle');
        expect(await statusChanges(f, c.id)).toEqual([]);
      });

      it('同じ切り替えが同時に届いても、変更履歴に残すのは 1 回だけ', async () => {
        const f = await create();
        const c = await published(f);
        const results = await Promise.all(
          Array.from({ length: 5 }, () =>
            f.repository.setStatus(c.id, f.owner.id, { status: 'outdated' }, later),
          ),
        );
        expect(results).toEqual(Array(5).fill({ status: 'outdated', successorId: null }));
        expect(await statusChanges(f, c.id)).toEqual([later]);
      });

      it('ほかの人のノート・ゴミ箱のノート・ないノートは変えずに null を返し、変更履歴にも残さない', async () => {
        const f = await create();
        const c = await published(f);
        expect(
          await f.repository.setStatus(c.id, f.other.id, { status: 'outdated' }, at),
        ).toBeNull();
        await f.repository.changeAccess(c.id, () => ({
          kind: 'write',
          change: {
            visibility: 'public',
            readerIds: [],
            coEditorIds: [],
            at: later,
            trash: { deletedAt: later, purgeAfter: later },
            share: null,
            events: [],
          },
        }));
        for (const id of [c.id, crypto.randomUUID(), 'no-such-note']) {
          expect(
            await f.repository.setStatus(id, f.owner.id, { status: 'outdated' }, at),
          ).toBeNull();
        }
        expect(await f.repository.findDraft(c.id)).toMatchObject({ status: 'normal' });
        expect(await statusChanges(f, c.id)).toEqual([]);
      });
    });

    describe('setAcceptsComments', () => {
      it('受け付けるかは公開したノートと下書きの両方に出て、ほかの値も変更履歴も変えない。何度しても同じ', async () => {
        const f = await create();
        const c = await published(f);
        const read = async () => ({
          note: await f.repository.findById(c.id),
          draft: await f.repository.findDraft(c.id),
        });
        const changes = async () =>
          (await f.repository.listChanges(null, 10_000)).filter((change) => change.noteId === c.id);
        const before = { ...(await read()), changes: await changes() };
        expect(before.note).toMatchObject({ acceptsComments: true });

        for (let i = 0; i < 2; i++) {
          expect(await f.repository.setAcceptsComments(c.id, f.owner.id, false)).toBe(true);
        }
        expect({ ...(await read()), changes: await changes() }).toEqual({
          note: { ...before.note, acceptsComments: false },
          draft: { ...before.draft, acceptsComments: false },
          changes: before.changes,
        });

        expect(await f.repository.setAcceptsComments(c.id, f.owner.id, true)).toBe(true);
        expect({ ...(await read()), changes: await changes() }).toEqual(before);
      });

      it('まだ公開していないノートでも変えられ、書いても公開しても変えたまま', async () => {
        const f = await create();
        const c = creation(f);
        await f.repository.create(c);
        await f.repository.setAcceptsComments(c.id, f.owner.id, false);
        await f.repository.update(c.id, () => write(f, { title: '題', body: '本文' }));
        await publish(f, c.id, publication(f, c.id));
        expect(await f.repository.findById(c.id)).toMatchObject({
          title: '題',
          acceptsComments: false,
        });
      });

      it('ほかの人のノート・ゴミ箱のノート・ないノートは変えずに false を返す', async () => {
        const f = await create();
        const c = await published(f);
        expect(await f.repository.setAcceptsComments(c.id, f.other.id, false)).toBe(false);
        await f.repository.changeAccess(c.id, () => ({
          kind: 'write',
          change: {
            visibility: 'public',
            readerIds: [],
            coEditorIds: [],
            at: later,
            trash: { deletedAt: later, purgeAfter: later },
            share: null,
            events: [],
          },
        }));
        for (const id of [c.id, crypto.randomUUID(), 'no-such-note']) {
          expect(await f.repository.setAcceptsComments(id, f.owner.id, false)).toBe(false);
        }
        expect(await f.repository.findDraft(c.id)).toMatchObject({ acceptsComments: true });
      });
    });

    describe('countTags', () => {
      /**
       * このテストだけで使うタグの名前の頭。リポジトリにはほかのテストのノートも残るので、
       * タグの一覧はこの頭で始まるタグに絞ってから確かめる
       */
      const ownPrefix = () => `タグ-${crypto.randomUUID()}`;

      const byName = (a: TagNameCount, b: TagNameCount) => (a.name < b.name ? -1 : 1);

      /** query の範囲で返すタグのうち prefix で始まるものを、名前の順に並べたもの（順番は決めない） */
      const tagsOf = async (f: NoteRepositoryFixture, query: TagCountQuery, prefix: string) =>
        (await f.repository.countTags(query))
          .filter((t) => t.name.startsWith(prefix))
          .toSorted(byName);

      it('タグごとに、読む人に並べるノートの数を返す。他人の非公開ノートは数えず、自分の非公開ノートは数える', async () => {
        const f = await create();
        const prefix = ownPrefix();
        const [shared, own] = [`${prefix}-a`, `${prefix}-b`];
        await published(f, { tags: [shared, own] });
        await published(f, { visibility: 'private', tags: [shared] });
        await published(f, { ownerId: f.other.id, tags: [shared] });
        for (let i = 0; i < 2; i++) {
          await published(f, { ownerId: f.other.id, visibility: 'private', tags: [shared] });
        }

        expect(await tagsOf(f, { readableBy: f.owner.id }, prefix)).toEqual([
          { ...tagOf(shared), count: 3 },
          { ...tagOf(own), count: 1 },
        ]);
        expect(await tagsOf(f, { readableBy: f.other.id }, prefix)).toEqual([
          { ...tagOf(shared), count: 4 },
          { ...tagOf(own), count: 1 },
        ]);
      });

      it('限定ノートの共同編集者から外すと、引き続き読めるノートのタグだけを表記ごとに数える', async () => {
        const f = await create();
        const prefix = ownPrefix();
        const [shared, upper, lower] = [`${prefix}-1`, `${prefix}-API`, `${prefix}-api`];
        const kept = await published(f, { tags: [shared, upper] });
        const removed = await published(f, { tags: [shared, lower] });
        const reader = await f.addUser({ displayName: '読める人' });
        await share(f, kept.id, 'restricted', [f.other.id]);
        await share(f, removed.id, 'restricted', [reader.id], null, [f.other.id]);

        const query = { readableBy: f.other.id };
        expect(await tagsOf(f, query, prefix)).toEqual([
          { ...tagOf(shared), count: 2 },
          { ...tagOf(upper), count: 1 },
          { ...tagOf(lower), count: 1 },
        ]);

        await share(f, removed.id, 'restricted', [reader.id]);
        expect(await tagsOf(f, query, prefix)).toEqual([
          { ...tagOf(shared), count: 1 },
          { ...tagOf(upper), count: 1 },
        ]);
      });

      it('author を付けると、その人のノートだけを数える', async () => {
        const f = await create();
        const prefix = ownPrefix();
        await published(f, { tags: [`${prefix}-a`] });
        await published(f, { ownerId: f.other.id, tags: [`${prefix}-a`, `${prefix}-b`] });
        await published(f, { ownerId: f.other.id, visibility: 'private', tags: [`${prefix}-c`] });
        const readableBy = f.owner.id;
        const tags = await f.repository.countTags({ readableBy, author: f.other.handle });
        expect(tags.toSorted(byName)).toEqual([
          { ...tagOf(`${prefix}-a`), count: 1 },
          { ...tagOf(`${prefix}-b`), count: 1 },
        ]);
        expect(await f.repository.countTags({ readableBy, author: 'no-such-user' })).toEqual([]);
      });

      it('publicOnly を付けると、読める人でも、公開範囲が公開でないノートを数えない', async () => {
        const f = await create();
        const prefix = ownPrefix();
        await published(f, { tags: [prefix] });
        await published(f, { visibility: 'private', tags: [prefix] });
        const mine = { readableBy: f.owner.id };
        expect(await tagsOf(f, mine, prefix)).toEqual([{ ...tagOf(prefix), count: 2 }]);
        expect(await tagsOf(f, { ...mine, publicOnly: true }, prefix)).toEqual([
          { ...tagOf(prefix), count: 1 },
        ]);
      });

      it('大文字と小文字だけが違うタグは、同じ鍵のまま、付けた表記ごとに分けて数える。keys を付けると、そのタグだけを返す', async () => {
        const f = await create();
        const prefix = ownPrefix();
        const [upper, lower, other] = [`${prefix} C++`, `${prefix} c++`, `${prefix} /?#%`];
        await published(f, { tags: [upper, other] });
        await published(f, { ownerId: f.other.id, tags: [lower] });
        await published(f, { ownerId: f.other.id, tags: [lower] });
        expect(tagKey(upper)).toBe(tagKey(lower));
        const counts = [
          { ...tagOf(upper), count: 1 },
          { ...tagOf(lower), count: 2 },
        ];
        expect(await tagsOf(f, { readableBy: f.owner.id }, prefix)).toEqual([
          { ...tagOf(other), count: 1 },
          ...counts,
        ]);
        const keys = [tagKey(upper), tagKey(`${prefix} なし`)];
        expect(
          (await f.repository.countTags({ readableBy: f.owner.id, keys })).toSorted(byName),
        ).toEqual(counts);
        expect(await f.repository.countTags({ readableBy: f.owner.id, keys: [] })).toEqual([]);
      });

      it('ほかの人の非公開ノートと、まだ公開していない付け直しにだけある表記は返さない', async () => {
        const f = await create();
        const prefix = ownPrefix();
        const [shown, hidden, drafted] = [`${prefix} llm`, `${prefix} LLM`, `${prefix} Llm`];
        const c = await published(f, { ownerId: f.other.id, tags: [shown] });
        await published(f, { ownerId: f.other.id, visibility: 'private', tags: [hidden] });
        await f.repository.update(c.id, () =>
          write(f, { tags: [drafted], history: autosaveBy(f.other.id, publishedAt) }),
        );
        const expected = [{ ...tagOf(shown), count: 1 }];
        expect(await tagsOf(f, { readableBy: f.owner.id }, prefix)).toEqual(expected);
        const keys = [tagKey(shown)];
        expect(await f.repository.countTags({ readableBy: f.owner.id, keys })).toEqual(expected);
        // 公開し直すと、付け直した表記に変わる
        await publish(f, c.id, publication(f, c.id, { number: 2 }));
        expect(await tagsOf(f, { readableBy: f.owner.id }, prefix)).toEqual([
          { ...tagOf(drafted), count: 1 },
        ]);
      });

      it('読む人に並べるノートが 1 つもないタグ（他人の非公開ノートだけのもの、公開し直して外したもの）は返さない', async () => {
        const f = await create();
        const prefix = ownPrefix();
        const [hidden, removed, kept] = [`${prefix}-a`, `${prefix}-b`, `${prefix}-c`];
        await published(f, { ownerId: f.other.id, visibility: 'private', tags: [hidden] });
        const c = await published(f, { tags: [removed, kept] });
        await f.repository.update(c.id, () =>
          write(f, {
            tags: [kept],
            history: autosaveBy(f.owner.id, publishedAt),
          }),
        );
        await publish(f, c.id, publication(f, c.id, { number: 2 }));

        expect(await tagsOf(f, { readableBy: f.owner.id }, prefix)).toEqual([
          { ...tagOf(kept), count: 1 },
        ]);
      });
    });

    describe('listAuthors', () => {
      /**
       * このテストだけで使う表示名の頭。リポジトリにはほかのテストの人も残るので、表示名はこの頭で始め、
       * 探す文字にもこの頭を入れて、ほかのテストの人に当てはまらないようにする
       */
      const ownPrefix = () => `著者${crypto.randomUUID().slice(0, 8)}`;
      const ofCounts = (authors: { handle: string; count: number }[]) =>
        authors.map(({ handle, count }) => ({ handle, count }));

      it('英字氏名の表記が違っても同じ人が見つかり、同名の別人も元の表示名で返す', async () => {
        const f = await create();
        const prefix = ownPrefix();
        const first = await f.addUser({ displayName: `${prefix} Renée O’Connor` });
        const second = await f.addUser({ displayName: `${prefix} Renée O'Connor` });
        await published(f, { ownerId: first.id });
        await published(f, { ownerId: first.id });
        await published(f, { ownerId: second.id });
        const search = (q: string, exact = false) =>
          f.repository.listAuthors({
            text: authorSearchText(q),
            readableBy: f.other.id,
            limit: 10,
            exact,
          });
        for (const q of [
          'O’Connor',
          "O'Connor",
          'Renée',
          'renée',
          'Renee',
          'Rene\u0301e',
          first.displayName,
          first.handle,
        ]) {
          expect(await search(q)).toContainEqual({ ...first, count: 2 });
        }
        expect(await search(first.displayName, true)).toEqual([
          { ...first, count: 2 },
          { ...second, count: 1 },
        ]);
      });

      it('表示名に text を含む人を、読む人に並べるノートの数を添えて、数の多い順に返す。他人の非公開ノートは数えず、自分の非公開ノートは数える', async () => {
        const f = await create();
        const prefix = ownPrefix();
        const miki = await f.addUser({ displayName: `${prefix} 佐藤 美紀` });
        const ryo = await f.addUser({ displayName: `${prefix} 佐藤 亮` });
        for (let i = 0; i < 2; i++) await published(f, { ownerId: miki.id });
        await published(f, { ownerId: ryo.id });
        for (let i = 0; i < 2; i++) await published(f, { ownerId: ryo.id, visibility: 'private' });

        const found = await f.repository.listAuthors({
          text: `${prefix} 佐藤`.toLowerCase(),
          readableBy: f.other.id,
          limit: 10,
        });
        expect(found).toEqual([
          { ...miki, count: 2 },
          { ...ryo, count: 1 },
        ]);
        const asRyo = await f.repository.listAuthors({
          text: prefix.toLowerCase(),
          readableBy: ryo.id,
          limit: 10,
        });
        expect(ofCounts(asRyo)).toEqual([
          { handle: ryo.handle, count: 3 },
          { handle: miki.handle, count: 2 },
        ]);
      });

      it('完全一致のときは表示名かユーザー名が一致する人だけを数の多い順に並べる', async () => {
        const f = await create();
        const prefix = ownPrefix();
        const exact = await f.addUser({ displayName: `${prefix} Ａ` });
        const partial = await f.addUser({ displayName: `${prefix} ABC` });
        await published(f, { ownerId: exact.id });
        for (let i = 0; i < 2; i++) await published(f, { ownerId: partial.id });
        for (const text of [`${prefix} a`, exact.handle.toLowerCase()]) {
          const found = await f.repository.listAuthors({
            text,
            readableBy: f.other.id,
            limit: 1,
            exact: true,
          });
          expect(ofCounts(found)).toEqual([{ handle: exact.handle, count: 1 }]);
        }
      });

      it('ユーザー名に text を含む人も返す', async () => {
        const f = await create();
        await published(f);
        const found = await f.repository.listAuthors({
          text: f.owner.handle.toLowerCase(),
          readableBy: f.other.id,
          limit: 10,
        });
        expect(found).toEqual([{ ...f.owner, count: 1 }]);
      });

      it('表示名とユーザー名は、全角と半角をそろえ英字を小文字にしてから比べる', async () => {
        const f = await create();
        const prefix = ownPrefix();
        const wide = await f.addUser({ displayName: `${prefix} ＳＡＴＯ Ｍｉｋｉ` });
        await published(f, { ownerId: wide.id });
        const found = await f.repository.listAuthors({
          text: `${prefix} sato miki`.toLowerCase(),
          readableBy: f.other.id,
          limit: 10,
        });
        expect(ofCounts(found)).toEqual([{ handle: wide.handle, count: 1 }]);
      });

      it('読む人に並べるノートのない人（他人の非公開ノートだけ・ゴミ箱のノートだけ・まだ公開していないノートだけ）と、無効な人は返さない', async () => {
        const f = await create();
        const prefix = ownPrefix();
        const secret = await f.addUser({ displayName: `${prefix} 非公開だけ` });
        await published(f, { ownerId: secret.id, visibility: 'private' });
        const trashed = await f.addUser({ displayName: `${prefix} ゴミ箱だけ` });
        const c = await published(f, { ownerId: trashed.id });
        await f.repository.changeAccess(c.id, () => ({
          kind: 'write',
          change: {
            visibility: 'public',
            readerIds: [],
            coEditorIds: [],
            at: publishedAt,
            trash: {
              deletedAt: publishedAt,
              purgeAfter: new Date('2027-01-15T09:00:00.000+09:00'),
            },
            share: null,
            events: [],
          },
        }));
        const drafting = await f.addUser({ displayName: `${prefix} 下書きだけ` });
        await f.repository.create(creation(f, { ownerId: drafting.id, title: '書きかけ' }));
        const retired = await f.addUser({
          displayName: `${prefix} 利用を終了した人`,
          disabled: true,
        });
        await published(f, { ownerId: retired.id });

        const query = { text: prefix.toLowerCase(), limit: 10 };
        expect(await f.repository.listAuthors({ ...query, readableBy: f.other.id })).toEqual([]);
        // 自分の非公開ノートとまだ公開していないノートは、一覧（list）と同じく自分には並ぶので数える
        expect(
          ofCounts(await f.repository.listAuthors({ ...query, readableBy: secret.id })),
        ).toEqual([{ handle: secret.handle, count: 1 }]);
        expect(
          ofCounts(await f.repository.listAuthors({ ...query, readableBy: drafting.id })),
        ).toEqual([{ handle: drafting.handle, count: 1 }]);
      });

      it('limit 人まで返す。数が同じならユーザー名の文字コードの順', async () => {
        const f = await create();
        const prefix = ownPrefix();
        const people = [];
        for (let i = 0; i < 3; i++) {
          const person = await f.addUser({ displayName: `${prefix} ${i}` });
          await published(f, { ownerId: person.id });
          people.push(person);
        }
        const found = await f.repository.listAuthors({
          text: prefix.toLowerCase(),
          readableBy: f.other.id,
          limit: 2,
        });
        const handles = people.map((p) => p.handle).toSorted((a, b) => (a < b ? -1 : 1));
        expect(found.map((a) => a.handle)).toEqual(handles.slice(0, 2));
      });
    });

    /** 題で指す内部リンク */
    const byTitle = (title: string): NoteLinkRef => ({ kind: 'title', title });
    /** ID で指す内部リンク */
    const byId = (id: string): NoteLinkRef => ({ kind: 'id', id });
    /** 題のリンクを resolveLinks で解決し、見つかったものを題とノート ID の組にする */
    const resolveTitles = async (f: NoteRepositoryFixture, titles: string[], readableBy: string) =>
      new Map(
        (await f.repository.resolveLinks(titles.map(byTitle), readableBy)).flatMap((l) =>
          l.kind === 'title' && l.targetId !== null ? [[l.title, l.targetId]] : [],
        ),
      );
    /** ID のリンクを resolveLinks で解決し、リンク先に決まった ID を返す */
    const resolveIds = async (f: NoteRepositoryFixture, ids: string[], readableBy: string) =>
      (await f.repository.resolveLinks(ids.map(byId), readableBy)).flatMap((l) =>
        l.targetId === null ? [] : [l.targetId],
      );

    describe('resolveLinks', () => {
      /** このテストだけで使う題。リポジトリにはほかのテストのノートも残るので、題が重ならないようにする */
      const ownTitle = () => `題-${crypto.randomUUID()}`;

      it('公開中の版の題とそのまま一致する、読む人に並べるノートの ID を返す。見つからない題は含めない', async () => {
        const f = await create();
        const [mine, minePrivate, others, othersPrivate, unpublished, missing] = [
          ownTitle(),
          ownTitle(),
          ownTitle(),
          ownTitle(),
          ownTitle(),
          ownTitle(),
        ];
        const ids = {
          mine: (await published(f, { title: mine })).id,
          minePrivate: (await published(f, { title: minePrivate, visibility: 'private' })).id,
          others: (await published(f, { title: others, ownerId: f.other.id })).id,
          othersPrivate: (
            await published(f, { title: othersPrivate, ownerId: f.other.id, visibility: 'private' })
          ).id,
        };
        // まだ公開していないノートは、ほかの人がリンクをたどっても読めないので、本人にも解決しない
        await f.repository.create(
          creation(f, { title: unpublished, body: '本文', history: { kind: 'session' } }),
        );
        const titles = [mine, minePrivate, others, othersPrivate, unpublished, missing];

        expect(await resolveTitles(f, titles, f.owner.id)).toEqual(
          new Map([
            [mine, ids.mine],
            [minePrivate, ids.minePrivate],
            [others, ids.others],
          ]),
        );
        expect(await resolveTitles(f, titles, f.other.id)).toEqual(
          new Map([
            [mine, ids.mine],
            [others, ids.others],
            [othersPrivate, ids.othersPrivate],
          ]),
        );
        // 英字の大文字と小文字も区別する
        expect(await resolveTitles(f, [mine.toUpperCase()], f.owner.id)).toEqual(new Map());
        expect(await resolveTitles(f, [], f.owner.id)).toEqual(new Map());
      });

      it('題は公開中の版のもの。下書きで題を変えても、公開し直すまでは前の題で解決する', async () => {
        const f = await create();
        const [before, after] = [ownTitle(), ownTitle()];
        const c = await published(f, { title: before });
        await f.repository.update(c.id, () => write(f, { title: after, body: '本文' }));
        expect(await resolveTitles(f, [before, after], f.other.id)).toEqual(
          new Map([[before, c.id]]),
        );

        await publish(f, c.id, publication(f, c.id, { number: 2 }));
        expect(await resolveTitles(f, [before, after], f.other.id)).toEqual(
          new Map([[after, c.id]]),
        );
      });

      it('同じ題の公開ノートが複数あれば題だけでは選ばず、ID で選んだリンクはそのまま解決する', async () => {
        const f = await create();
        const title = ownTitle();
        const first = await published(f, { title });
        const second = await published(f, { title });
        const unique = ownTitle();
        const single = await published(f, { title: unique, ownerId: f.other.id });

        const refs = [byTitle(title), byId(first.id), byId(second.id), byTitle(unique)];
        for (const reader of [f.owner.id, f.other.id, null]) {
          const links = await f.repository.resolveLinks(refs, reader);
          expect(links).toEqual([
            { ...byTitle(title), targetId: null, unresolved: 'ambiguous' },
            { ...byId(first.id), targetId: first.id },
            { ...byId(second.id), targetId: second.id },
            { ...byTitle(unique), targetId: single.id },
          ]);
        }
      });

      it('ID のリンクは、その ID の公開中の版があって読む人に並べるノートに解決する。まだ公開していないノート、ないノート、形の正しくない ID は解決しない', async () => {
        const f = await create();
        const mine = await published(f);
        const minePrivate = await published(f, { visibility: 'private' });
        const others = await published(f, { ownerId: f.other.id });
        const othersPrivate = await published(f, { ownerId: f.other.id, visibility: 'private' });
        const unpublished = creation(f, { body: '本文', history: { kind: 'session' } });
        await f.repository.create(unpublished);
        const ids = [
          mine.id,
          minePrivate.id,
          others.id,
          othersPrivate.id,
          unpublished.id,
          crypto.randomUUID(),
          'not-a-uuid',
        ];

        expect(await resolveIds(f, ids, f.owner.id)).toEqual([mine.id, minePrivate.id, others.id]);
        expect(await resolveIds(f, ids, f.other.id)).toEqual([
          mine.id,
          others.id,
          othersPrivate.id,
        ]);
      });

      it('#番号 のリンクは、その番号の公開中の版があって読む人に並べるノートに解決する。まだ公開していないノートとない番号は解決しない', async () => {
        const f = await create();
        const mine = await published(f);
        const minePrivate = await published(f, { visibility: 'private' });
        const others = await published(f, { ownerId: f.other.id });
        const unpublished = creation(f, { body: '本文', history: { kind: 'session' } });
        await f.repository.create(unpublished);
        const numbers = {
          mine: await numberOf(f, mine.id),
          minePrivate: await numberOf(f, minePrivate.id),
          others: await numberOf(f, others.id),
          unpublished: await numberOf(f, unpublished.id),
        };
        const refs: NoteLinkRef[] = [
          ...Object.values(numbers),
          Math.max(...Object.values(numbers)) + 1000,
        ].map((number) => ({ kind: 'number', number }));
        const targets = async (readableBy: string) =>
          (await f.repository.resolveLinks(refs, readableBy)).map((l) => l.targetId);

        expect(await targets(f.owner.id)).toEqual([mine.id, minePrivate.id, others.id, null, null]);
        expect(await targets(f.other.id)).toEqual([mine.id, null, others.id, null, null]);
      });

      it('writers を渡すと、その全員にも読めるノートだけに解決する。題は、読めないノートを飛ばして選ぶ', async () => {
        const f = await create();
        const title = ownTitle();
        const others = await published(f, { title, ownerId: f.other.id });
        const mine = await published(f, { title, visibility: 'private' });
        const refs = [byTitle(title), byId(mine.id), byId(others.id)];
        const targets = async (writers?: string[]) =>
          (await f.repository.resolveLinks(refs, f.owner.id, writers)).map((l) => l.targetId);
        expect(await targets()).toEqual([null, mine.id, others.id]);
        expect(await targets([f.owner.id])).toEqual([null, mine.id, others.id]);
        expect(await targets([f.owner.id, f.other.id])).toEqual([others.id, null, others.id]);
      });

      it('readableBy が null なら、だれでも読める公開したノートだけに解決する', async () => {
        const f = await create();
        const title = ownTitle();
        const open = await published(f, { title, ownerId: f.other.id });
        const mine = await published(f, { title, visibility: 'private' });
        const draft = creation(f, { title });
        await f.repository.create(draft);
        const refs = [byTitle(title), byId(mine.id), byId(draft.id), byId(open.id)];
        const links = await f.repository.resolveLinks(refs, null);
        expect(links.map((l) => l.targetId)).toEqual([open.id, null, null, open.id]);
      });

      it('通し番号は作った順に大きくなり、ノートごとに違う', async () => {
        const f = await create();
        const first = await published(f);
        const second = await published(f, { ownerId: f.other.id });
        const numbers = new Map(
          (await f.repository.findSummaries([first.id, second.id], f.owner.id)).map((n) => [
            n.id,
            n.number,
          ]),
        );
        expect((numbers.get(second.id) ?? 0) > (numbers.get(first.id) ?? 0)).toBe(true);
      });

      it('リンクを渡した順に、見つからなかったものは null にして返す。ID のリンクは同じ題の別のノートや改題に左右されない', async () => {
        const f = await create();
        const title = ownTitle();
        const colleagues = await published(f, { title, ownerId: f.other.id });
        const mine = await published(f, { title });
        const missing = ownTitle();
        const unknown = crypto.randomUUID();
        // 同僚が改題しても、ID のリンクは同僚のノートのまま
        await f.repository.update(colleagues.id, () =>
          write(f, { title: ownTitle(), body: '本文' }),
        );
        await publish(f, colleagues.id, publication(f, colleagues.id, { number: 2 }));

        expect(
          await f.repository.resolveLinks(
            [byId(colleagues.id), byTitle(title), byTitle(missing), byId(unknown)],
            f.owner.id,
          ),
        ).toEqual([
          { kind: 'id', id: colleagues.id, targetId: colleagues.id },
          { kind: 'title', title, targetId: mine.id },
          { kind: 'title', title: missing, targetId: null },
          { kind: 'id', id: unknown, targetId: null },
        ]);
        expect(await f.repository.resolveLinks([], f.owner.id)).toEqual([]);
      });
    });

    describe('latestPublicLink', () => {
      const day = (d: number) => new Date(`2026-11-2${d}T09:00:00.000+09:00`);

      it('公開ノートどうしのリンクのうち、リンク元をいちばん新しく公開したものを、向きごとに返す', async () => {
        const f = await create();
        const { id: other } = await f.addUser({ displayName: '相手' });
        const { id: reader } = await f.addUser({ displayName: '読む人' });
        const target = await published(f, { ownerId: other, title: '相手のノート' });
        const hidden = await published(f, { ownerId: other, visibility: 'private' });
        const link = (over: Partial<NoteCreation>, to: string, d: number, title = '') =>
          published(f, { ownerId: reader, title, ...over }, { links: linksTo(to), at: day(d) });
        await link({}, target.id, 1, '古い');
        const latest = await link({}, target.id, 2, '新しい');
        // 数えないもの：非公開のノートから、非公開のノートへ、自分のノートへ、ほかの人から
        await link({ visibility: 'private' }, target.id, 3);
        await link({}, hidden.id, 4);
        await link({}, latest.id, 5);
        await link({ ownerId: f.owner.id }, target.id, 6);

        expect(await f.repository.latestPublicLink(reader, other)).toEqual({
          from: { id: latest.id, title: '新しい' },
          to: { id: target.id, title: '相手のノート' },
        });
        expect(await f.repository.latestPublicLink(other, reader)).toBeNull();
      });
    });

    describe('listBacklinks', () => {
      const day = (d: number) => new Date(`2026-11-2${d}T09:00:00.000+09:00`);

      it('公開中の版でそのノートへリンクしているノートのうち、読む人に並べるものを、一覧と同じ形で公開した日時の新しい順に返す', async () => {
        const f = await create();
        const target = await published(f);
        const mine = await published(f, {}, { links: linksTo(target.id), at: day(1) });
        const minePrivate = await published(
          f,
          { visibility: 'private' },
          { links: linksTo(target.id), at: day(2) },
        );
        const othersPrivate = await published(
          f,
          { ownerId: f.other.id, visibility: 'private' },
          { links: linksTo(target.id), at: day(3) },
        );
        const others = await published(
          f,
          { ownerId: f.other.id },
          { links: linksTo(mine.id, target.id), at: day(4) },
        );
        // ほかのノートへのリンクだけのノート
        await published(f, {}, { links: linksTo(mine.id) });

        const forOwner = await f.repository.listBacklinks(target.id, f.owner.id);
        const summaries = await f.repository.findSummaries(
          [others.id, minePrivate.id, mine.id],
          f.owner.id,
        );
        expect(forOwner).toEqual(
          [others, minePrivate, mine].map((c) => ({
            note: summaries.find((s) => s.id === c.id),
            revision: 1,
            context: contextOf(target.id),
          })),
        );
        expect(
          (await f.repository.listBacklinks(target.id, f.other.id)).map((b) => b.note.id),
        ).toEqual([others.id, othersPrivate.id, mine.id]);
      });

      it('リンクのまわりは、リンク元の公開中の版を公開したときに渡したもの。下書きを書き換えても変わらず、公開し直すと置き換わる', async () => {
        const f = await create();
        const target = await published(f);
        const source = await published(f, {}, { links: linksTo(target.id) });
        await f.repository.update(source.id, () =>
          write(f, { body: '下書きだけで書き換えた本文' }),
        );
        expect(await f.repository.listBacklinks(target.id, f.other.id)).toEqual([
          expect.objectContaining({ revision: 1, context: contextOf(target.id) }),
        ]);

        const rewritten: LinkContext = { heading: null, sentence: '書き直した文。' };
        await publish(
          f,
          source.id,
          publication(f, source.id, {
            number: 2,
            links: [{ targetId: target.id, context: rewritten }],
          }),
        );
        expect(await f.repository.listBacklinks(target.id, f.other.id)).toEqual([
          expect.objectContaining({ revision: 2, context: rewritten }),
        ]);
      });

      it('まわりのないリンク（この機能より前に公開したまま）は、まわりを null で返す', async () => {
        const f = await create();
        const target = await published(f);
        await published(f, {}, { links: [{ targetId: target.id, context: null }] });
        expect(await f.repository.listBacklinks(target.id, f.owner.id)).toEqual([
          expect.objectContaining({ revision: 1, context: null }),
        ]);
      });

      it('自分へのリンクは含めない。リンク先を改題して公開し直しても、ID でつながっているので返す', async () => {
        const f = await create();
        const target = await published(f, { title: '前の題' }, {});
        const source = await published(f, {}, { links: linksTo(target.id) });
        await f.repository.update(target.id, () => write(f, { title: '新しい題', body: '本文' }));
        await publish(
          f,
          target.id,
          publication(f, target.id, { number: 2, links: linksTo(target.id) }),
        );

        expect(
          (await f.repository.listBacklinks(target.id, f.owner.id)).map((b) => b.note.id),
        ).toEqual([source.id]);
      });

      it('公開し直してリンクを外したノートは返さない', async () => {
        const f = await create();
        const target = await published(f);
        const source = await published(f, {}, { links: linksTo(target.id) });
        await publish(f, source.id, publication(f, source.id, { number: 2, links: linksTo() }));

        expect(await f.repository.listBacklinks(target.id, f.owner.id)).toEqual([]);
      });

      it('リンクしているノートがないか、ID の形が正しくなければ空', async () => {
        const f = await create();
        const target = await published(f);
        expect(await f.repository.listBacklinks(target.id, f.owner.id)).toEqual([]);
        expect(await f.repository.listBacklinks('not-a-uuid', f.owner.id)).toEqual([]);
      });

      it('countBacklinks は、ノートごとに listBacklinks が返すノートの数を返す。リンクされていないノートは含めない', async () => {
        const f = await create();
        const [target, lonely] = [await published(f), await published(f)];
        const other = await published(f, { ownerId: f.other.id });
        await published(f, {}, { links: linksTo(target.id, other.id) });
        await published(f, { visibility: 'private' }, { links: linksTo(target.id) });
        await published(
          f,
          { ownerId: f.other.id, visibility: 'private' },
          { links: linksTo(target.id, other.id) },
        );
        // 自分へのリンクは数えない
        await publish(
          f,
          lonely.id,
          publication(f, lonely.id, { number: 2, links: linksTo(lonely.id) }),
        );
        const ids = [target.id, lonely.id, other.id, 'not-a-uuid'];

        for (const readableBy of [f.owner.id, f.other.id]) {
          const expected = new Map<string, number>();
          for (const c of [target, lonely, other]) {
            const n = (await f.repository.listBacklinks(c.id, readableBy)).length;
            if (n > 0) expected.set(c.id, n);
          }
          expect(await f.repository.countBacklinks(ids, readableBy)).toEqual(expected);
        }
        expect(await f.repository.countBacklinks(ids, f.owner.id)).toEqual(
          new Map([
            [target.id, 2],
            [other.id, 1],
          ]),
        );
        expect(await f.repository.countBacklinks([], f.owner.id)).toEqual(new Map());
      });
    });

    describe('listOutgoingLinks', () => {
      const day = (d: number) => new Date(`2026-11-2${d}T09:00:00.000+09:00`);

      it('公開中の版からリンクしている公開済みのノートのうち、読む人に並べるものを、一覧と同じ形で公開した日時の新しい順に、リンク先の版の番号とまわりを添えて返す', async () => {
        const f = await create();
        const mine = await published(f, {}, { at: day(1) });
        const minePrivate = await published(f, { visibility: 'private' }, { at: day(2) });
        const othersPrivate = await published(
          f,
          { ownerId: f.other.id, visibility: 'private' },
          { at: day(3) },
        );
        const others = await published(f, { ownerId: f.other.id }, { at: day(4) });
        await f.repository.update(others.id, () => write(f, { body: '書き直した本文' }));
        await publish(f, others.id, publication(f, others.id, { number: 2, at: day(5) }));
        // 本人のものでも、まだ公開していないノートは返さない
        const unpublished = creation(f, { title: '書きかけ', history: { kind: 'session' } });
        await f.repository.create(unpublished);
        const targets = [mine, minePrivate, othersPrivate, others, unpublished];
        const source = await published(f, {}, { links: linksTo(...targets.map((c) => c.id)) });

        const summaries = await f.repository.findSummaries(
          [others.id, minePrivate.id, mine.id],
          f.owner.id,
        );
        expect(await f.repository.listOutgoingLinks(source.id, f.owner.id)).toEqual(
          [others, minePrivate, mine].map((c) => ({
            note: summaries.find((s) => s.id === c.id),
            revision: c === others ? 2 : 1,
            context: contextOf(c.id),
          })),
        );
        expect(
          (await f.repository.listOutgoingLinks(source.id, f.other.id)).map((l) => l.note.id),
        ).toEqual([others.id, othersPrivate.id, mine.id]);
      });

      it('まわりのないリンク（リンクの位置を保存する前に公開したまま）は null で返し、自分へのリンクは含めない', async () => {
        const f = await create();
        const target = await published(f);
        const source = await published(f);
        await publish(
          f,
          source.id,
          publication(f, source.id, {
            number: 2,
            links: [{ targetId: target.id, context: null }, ...linksTo(source.id)],
          }),
        );

        expect(await f.repository.listOutgoingLinks(source.id, f.owner.id)).toEqual([
          { note: expect.objectContaining({ id: target.id }), revision: 1, context: null },
        ]);
      });

      it('リンクがないか、ID の形が正しくなければ空', async () => {
        const f = await create();
        const source = await published(f);
        expect(await f.repository.listOutgoingLinks(source.id, f.owner.id)).toEqual([]);
        expect(await f.repository.listOutgoingLinks('not-a-uuid', f.owner.id)).toEqual([]);
      });
    });

    describe('listRelations', () => {
      const day = (d: number) => new Date(`2026-11-2${d}T09:00:00.000+09:00`);
      const briefOf = async (f: NoteRepositoryFixture, id: string, readableBy = f.owner.id) =>
        (await f.repository.listRelations(id, readableBy)).map((r) => [
          r.direction,
          r.note.id,
          r.revision,
          r.relation.id,
        ]);

      it('公開中の版の関係を付けた順に、付けられた関係を付けたノートの公開した日時の新しい順に返す。相手は一覧と同じ形で、公開中の版の番号を添える', async () => {
        const f = await create();
        const [a, b, old, recent] = [
          await published(f, {}, { at: day(1) }),
          await published(f, {}, { at: day(2) }),
          await published(f),
          await published(f),
        ];
        const center = await published(f);
        const relations = [
          relationTo(a.id),
          relationTo(b.id),
          relationTo(a.id, { condition: null, kind: 'resolves' as const }),
        ];
        await relate(f, center.id, relations);
        const [fromOld, first, second] = [
          relationTo(center.id),
          relationTo(center.id),
          relationTo(center.id, { kind: 'depends_on' as const }),
        ];
        await relate(f, old.id, [fromOld], { at: day(3) });
        await relate(f, recent.id, [first, relationTo(a.id), second], { at: day(4) });

        const found = await f.repository.listRelations(center.id, f.owner.id);
        expect(found.slice(0, 3).map((r) => r.relation)).toEqual(relations);
        expect(found.slice(0, 3).map((r) => [r.direction, r.note.id, r.revision])).toEqual([
          ['outgoing', a.id, 1],
          ['outgoing', b.id, 1],
          ['outgoing', a.id, 1],
        ]);
        expect(found.slice(3).map((r) => [r.direction, r.note.id, r.revision, r.relation])).toEqual(
          [
            ['incoming', recent.id, 2, first],
            ['incoming', recent.id, 2, second],
            ['incoming', old.id, 2, fromOld],
          ],
        );
        const [summary] = await f.repository.findSummaries([a.id], f.owner.id);
        expect(found[0]?.note).toEqual(summary);
      });

      it('下書きで付けても外しても、公開するまで変わらない。版から戻せる', async () => {
        const f = await create();
        const target = await published(f);
        const source = await published(f);
        const relation = relationTo(target.id);
        const draft = { version: 5, relations: [relation] };
        const { draft: written } = await f.repository.update(source.id, () => write(f, draft));
        expect(written).toMatchObject({
          relations: [relation],
          relationsChanged: true,
          hasUnpublishedChanges: true,
        });
        expect(await briefOf(f, source.id)).toEqual([]);
        expect(await briefOf(f, target.id)).toEqual([]);

        const shown = await publish(f, source.id, publication(f, source.id, { number: 2 }));
        expect(shown.draft).toMatchObject({
          relations: [relation],
          relationsChanged: false,
          hasUnpublishedChanges: false,
        });
        const body = await f.repository.update(source.id, () =>
          write(f, { version: 6, relations: [relation], body: '本文だけ変えた' }),
        );
        expect(body.draft).toMatchObject({ relationsChanged: false, hasUnpublishedChanges: true });
        await f.repository.update(source.id, () => write(f, { version: 7, relations: [] }));
        expect(await f.repository.findDraft(source.id)).toMatchObject({ relationsChanged: true });
        expect(await lockedRow(f, source.id)).toMatchObject({
          relations: [],
          publishedRevision: { relations: [relation] },
        });
        expect(await briefOf(f, source.id)).toEqual([['outgoing', target.id, 1, relation.id]]);
        expect(await briefOf(f, target.id)).toEqual([['incoming', source.id, 2, relation.id]]);

        await publish(f, source.id, publication(f, source.id, { number: 3 }));
        expect(await briefOf(f, source.id)).toEqual([]);
        expect(await briefOf(f, target.id)).toEqual([]);
        expect(await f.repository.findRevision(source.id, 2, 'all')).toMatchObject({
          relations: [relation],
        });
      });

      it('相手が読めないか公開していないか、ゴミ箱にあれば、どちら向きも返さない。戻すとまた返す', async () => {
        const f = await create();
        const target = await published(f);
        const source = await published(f);
        const relation = relationTo(target.id);
        await relate(f, source.id, [relation, relationTo(crypto.randomUUID())]);
        const both = async (readableBy: string) => [
          ...(await briefOf(f, source.id, readableBy)),
          ...(await briefOf(f, target.id, readableBy)),
        ];
        const outgoing = ['outgoing', target.id, 1, relation.id];
        const incoming = ['incoming', source.id, 2, relation.id];
        expect(await both(f.other.id)).toEqual([outgoing, incoming]);

        await share(f, target.id, 'private', []);
        expect(await both(f.other.id)).toEqual([incoming]);
        expect(await both(f.owner.id)).toEqual([outgoing, incoming]);
        await share(f, target.id, 'public', []);
        await share(f, source.id, 'private', []);
        expect(await both(f.other.id)).toEqual([outgoing]);
        await share(f, source.id, 'public', []);
        await discard(f, source.id);
        expect(await both(f.owner.id)).toEqual([outgoing]);
      });

      it.each(purgeWays)(
        '%s でどちらのノートも完全に消せて、残ったノートの関係には出なくなる',
        async (_, purge) => {
          const f = await create();
          for (const gone of ['source', 'target'] as const) {
            const notes = { target: await published(f), source: await published(f) };
            await relate(f, notes.source.id, [relationTo(notes.target.id)]);
            await discard(f, notes[gone].id);
            expect(await purge(f.repository, notes[gone], later)).toBeGreaterThan(0);
            expect(await briefOf(f, notes.source.id)).toEqual([]);
            expect(await briefOf(f, notes.target.id)).toEqual([]);
          }
        },
      );

      it('関係がないか、ID の形が正しくなければ空', async () => {
        const f = await create();
        const note = await published(f);
        expect(await briefOf(f, note.id)).toEqual([]);
        expect(await briefOf(f, 'not-a-uuid')).toEqual([]);
      });
    });

    describe('listMentions', () => {
      it('公開した本文で呼んだ人を一文と一緒に返し、公開し直すたびに置き換える', async () => {
        const f = await create();
        const [bob, carol] = [crypto.randomUUID(), crypto.randomUUID()];
        const asked = { userId: bob, sentence: '戻し方は @bob に聞く。' };
        const source = await published(
          f,
          {},
          { mentions: [asked, { userId: carol, sentence: '' }] },
        );
        const listed = async () =>
          (await f.repository.listMentions(source.id)).toSorted((a, b) =>
            a.sentence < b.sentence ? 1 : -1,
          );
        expect(await listed()).toEqual([asked, { userId: carol, sentence: '' }]);

        await publish(
          f,
          source.id,
          publication(f, source.id, {
            number: 2,
            mentions: [{ userId: carol, sentence: 'いまは @carol に聞く。' }],
          }),
        );
        expect(await listed()).toEqual([{ userId: carol, sentence: 'いまは @carol に聞く。' }]);
        await publish(f, source.id, publication(f, source.id, { number: 3 }));
        expect(await listed()).toEqual([]);
      });

      it('呼んだ人がいないか、ID の形が正しくなければ空。ほかのノートのものは返さない', async () => {
        const f = await create();
        const source = await published(f);
        await published(f, {}, { mentions: [{ userId: f.other.id, sentence: '' }] });
        expect(await f.repository.listMentions(source.id)).toEqual([]);
        expect(await f.repository.listMentions('not-a-uuid')).toEqual([]);
      });
    });

    describe('findPublishedByTitles', () => {
      const idsOf = (found: { note: NoteSummary }[]) => found.map((p) => p.note.id).toSorted();

      it('公開中の版の題がそのまま一致するノートのうち、読む人に並べるものを、同じ題がいくつあってもすべて返す', async () => {
        const f = await create();
        const title = `題-${crypto.randomUUID()}`;
        const mine = await published(f, { title });
        const minePrivate = await published(f, { title, visibility: 'private' });
        const others = await published(f, { title, ownerId: f.other.id });
        const othersPrivate = await published(f, {
          title,
          ownerId: f.other.id,
          visibility: 'private',
        });
        await f.repository.create(creation(f, { title, history: { kind: 'session' } }));
        await published(f, { title: `${title} の続き` });

        const found = await f.repository.findPublishedByTitles([title, 'ない題'], f.owner.id);
        expect(idsOf(found)).toEqual([mine.id, minePrivate.id, others.id].toSorted());
        const [summary] = await f.repository.findSummaries([others.id], f.owner.id);
        expect(found).toContainEqual({ note: summary, revision: 1 });
        expect(idsOf(await f.repository.findPublishedByTitles([title], f.other.id))).toEqual(
          [mine.id, others.id, othersPrivate.id].toSorted(),
        );
        // 英字の大文字と小文字も区別する
        expect(await f.repository.findPublishedByTitles([title.toUpperCase()], f.owner.id)).toEqual(
          [],
        );
        expect(await f.repository.findPublishedByTitles([], f.owner.id)).toEqual([]);
      });

      it('題は公開中の版のもの。下書きで題を変えても、公開し直すまでは前の題で見つける', async () => {
        const f = await create();
        const [before, after] = [`前-${crypto.randomUUID()}`, `後-${crypto.randomUUID()}`];
        const c = await published(f, { title: before });
        await f.repository.update(c.id, () => write(f, { title: after, body: '本文' }));
        const find = async (title: string) =>
          (await f.repository.findPublishedByTitles([title], f.other.id)).map((p) => [
            p.note.id,
            p.revision,
          ]);
        expect(await find(before)).toEqual([[c.id, 1]]);
        expect(await find(after)).toEqual([]);

        await publish(f, c.id, publication(f, c.id, { number: 2 }));
        expect(await find(before)).toEqual([]);
        expect(await find(after)).toEqual([[c.id, 2]]);
      });

      it('題の数に上限がない（PostgreSQL の引数の数の上限 65535 を超えても探せる）', async () => {
        const f = await create();
        const title = `題-${crypto.randomUUID()}`;
        const c = await published(f, { title });
        const titles = Array.from({ length: 70_000 }, (_, i) => `ない題 ${i}`);
        expect(
          idsOf(await f.repository.findPublishedByTitles([...titles, title], f.owner.id)),
        ).toEqual([c.id]);
      });
    });

    describe('findLinkPreviews', () => {
      it('公開したノートのうち読む人に並べるものの、一覧と同じ見出しと、公開中の版を公開したときに渡した抜粋を返す', async () => {
        const f = await create();
        const mine = await published(f, { title: '自分の' }, { excerpt: '自分の書き出し' });
        const minePrivate = await published(f, { visibility: 'private' }, { excerpt: '非公開' });
        const others = await published(f, { ownerId: f.other.id }, { excerpt: '同僚の書き出し' });
        const othersPrivate = await published(f, { ownerId: f.other.id, visibility: 'private' });
        const unpublished = creation(f, {
          title: '書きかけ',
          body: '本文',
          history: { kind: 'session' },
        });
        await f.repository.create(unpublished);
        const ids = [
          mine.id,
          minePrivate.id,
          others.id,
          othersPrivate.id,
          unpublished.id,
          crypto.randomUUID(),
          'not-a-uuid',
        ];

        const found = await f.repository.findLinkPreviews(ids, f.owner.id);
        const summaries = await f.repository.findSummaries(
          [mine.id, minePrivate.id, others.id],
          f.owner.id,
        );
        expect(found.toSorted((a, b) => (a.note.id < b.note.id ? -1 : 1))).toEqual(
          [
            { id: mine.id, excerpt: '自分の書き出し' },
            { id: minePrivate.id, excerpt: '非公開' },
            { id: others.id, excerpt: '同僚の書き出し' },
          ]
            .map(({ id, excerpt }) => ({ note: summaries.find((s) => s.id === id), excerpt }))
            .toSorted((a, b) => ((a.note?.id ?? '') < (b.note?.id ?? '') ? -1 : 1)),
        );
        expect(
          (await f.repository.findLinkPreviews(ids, f.other.id)).map((p) => p.note.id).sort(),
        ).toEqual([mine.id, others.id, othersPrivate.id].sort());
        expect(await f.repository.findLinkPreviews([], f.owner.id)).toEqual([]);
      });

      it('抜粋は公開中の版のもの。下書きを書き換えても変わらず、公開し直すと置き換わる', async () => {
        const f = await create();
        const n = await published(f, {}, { excerpt: '最初の書き出し' });
        await f.repository.update(n.id, () => write(f, { body: '下書きの本文' }));
        expect(await f.repository.findLinkPreviews([n.id], f.other.id)).toEqual([
          expect.objectContaining({ excerpt: '最初の書き出し' }),
        ]);
        await publish(
          f,
          n.id,
          publication(f, n.id, { number: 2, excerpt: '公開し直した書き出し' }),
        );
        expect(await f.repository.findLinkPreviews([n.id], f.other.id)).toEqual([
          expect.objectContaining({ excerpt: '公開し直した書き出し' }),
        ]);
      });
    });

    describe('findRevisionNumbers', () => {
      it('版の ID ごとに、その版の番号を返す。ない版と ID の形が正しくないものは含めない', async () => {
        const f = await create();
        const c = creation(f, { title: '題', body: '本文', history: { kind: 'session' } });
        await f.repository.create(c);
        const first = publication(f, c.id);
        await publish(f, c.id, first);
        const second = publication(f, c.id, { number: 2 });
        await publish(f, c.id, second);
        const firstId = first.revision?.id ?? '';
        const secondId = second.revision?.id ?? '';

        expect(
          await f.repository.findRevisionNumbers([
            secondId,
            firstId,
            crypto.randomUUID(),
            'not-a-uuid',
          ]),
        ).toEqual(
          new Map([
            [secondId, 2],
            [firstId, 1],
          ]),
        );
        expect(await f.repository.findRevisionNumbers([])).toEqual(new Map());
      });
    });

    describe('hasSharedNotes', () => {
      const share = { added: 5, removed: 0 };

      it('ほかの人に見せた版が 1 つでもあれば true（完全に消したノートの版は数えない）。見せずに公開した版だけの人と、ほかの人の版では false', async () => {
        const f = await create();
        expect(await f.repository.hasSharedNotes(f.owner.id)).toBe(false);
        const c = await published(f);
        await published(f, { ownerId: f.other.id }, { share });
        expect(await f.repository.hasSharedNotes(f.owner.id)).toBe(false);
        // 非公開にしたりゴミ箱に移したりしても、見せたことは変わらない
        await f.repository.changeAccess(c.id, () => ({
          kind: 'write',
          change: {
            visibility: 'public',
            readerIds: [],
            coEditorIds: [],
            at: later,
            trash: null,
            share,
            events: [],
          },
        }));
        await f.repository.changeAccess(c.id, () => ({
          kind: 'write',
          change: {
            visibility: 'private',
            readerIds: [],
            coEditorIds: [],
            at: later,
            trash: { deletedAt: later, purgeAfter: new Date(later.getTime() + 30 * 86_400_000) },
            share: null,
            events: [],
          },
        }));
        expect(await f.repository.hasSharedNotes(f.owner.id)).toBe(true);
        // 完全に消すと数えない
        await f.repository.purgeTrashed(new Date(later.getTime() + 31 * 86_400_000), () => []);
        expect(await f.repository.hasSharedNotes(f.owner.id)).toBe(false);
      });
    });

    describe('listPublished', () => {
      const day = (d: number) => new Date(`2026-11-2${d}T09:00:00.000+09:00`);

      it('持ち主の、公開したことがあってゴミ箱にないノートを、公開でも非公開でも、一覧と同じ形と並びですべて返す', async () => {
        const f = await create();
        const older = await published(f, {}, { at: day(1) });
        const hidden = await published(f, { visibility: 'private' }, { at: day(3) });
        const newer = await published(f, {}, { at: day(2) });
        // まだ公開していない、ゴミ箱にある、ほかの人のノートは返さない
        await f.repository.create(creation(f, { title: '下書き', history: { kind: 'session' } }));
        const trashed = await published(f, {}, { at: day(4) });
        await f.repository.changeAccess(trashed.id, () => ({
          kind: 'write',
          change: {
            visibility: 'public',
            readerIds: [],
            coEditorIds: [],
            at,
            trash: { deletedAt: later, purgeAfter: new Date(later.getTime() + 30 * 86_400_000) },
            share: null,
            events: [],
          },
        }));
        await published(f, { ownerId: f.other.id }, { at: day(5) });

        const listed = await f.repository.listPublished(f.owner.id);
        expect(listed.map((n) => n.id)).toEqual([hidden.id, newer.id, older.id]);
        const summaries = await f.repository.findSummaries(
          [hidden.id, newer.id, older.id],
          f.owner.id,
        );
        expect(listed).toEqual(
          listed.map((n) => ({ ...summaries.find((s) => s.id === n.id), inherited: false })),
        );
      });

      it('公開した日時が同じなら ID の大きい順。公開したノートがなければ空', async () => {
        const f = await create();
        expect(await f.repository.listPublished(f.owner.id)).toEqual([]);
        const a = await published(f);
        const b = await published(f);
        expect((await f.repository.listPublished(f.owner.id)).map((n) => n.id)).toEqual(
          [a.id, b.id].toSorted().toReversed(),
        );
      });
    });

    describe('countHumanRevisionsByDay', () => {
      /** 数え始める時刻（日本時間の 25 日の 0 時） */
      const since = new Date('2026-11-25T00:00:00+09:00');
      /** 日本時間の 25 日の終わり（UTC でも 25 日） */
      const endOf25 = new Date('2026-11-25T14:59:59.999Z');
      /** 日本時間では 26 日の 0 時（UTC ではまだ 25 日） */
      const startOf26 = new Date('2026-11-25T15:00:00Z');

      /** noteId のノートの人のセッションを、版 number にして at に閉じる */
      const close = (
        f: NoteRepositoryFixture,
        noteId: string,
        number: number,
        at: Date,
        authorId = f.owner.id,
      ) =>
        f.repository.closeSession(noteId, () => ({
          revision: revision(f, { number, authorId, authorType: 'human', tokenId: null }),
          next: null,
          at,
          events: [],
        }));

      it('人として作った版の数を、作った日本時間の日ごとに返す。AI の版、since より前の版、ほかの人の版は数えない', async () => {
        const f = await create();
        const note = creation(f, { body: '本文', history: { kind: 'session' } });
        await f.repository.create(note);
        await close(f, note.id, 1, new Date(since.getTime() - 1));
        await close(f, note.id, 2, since);
        await publish(f, note.id, publication(f, note.id, { number: 3, at: endOf25 }));
        // AI の書き込みが人のセッションに割り込むと、人の版（数える）と AI の版（数えない）ができる
        await f.repository.update(note.id, () =>
          write(f, {
            version: 2,
            body: 'AI が書いた本文',
            at: startOf26,
            history: {
              kind: 'standalone',
              interrupted: revision(f, { number: 4, authorType: 'human', tokenId: null }),
              revision: revision(f, { number: 5 }),
            },
          }),
        );
        // 非公開にしてゴミ箱に移したノートの版も、本人が書いたことに変わりはないので数える
        const hidden = creation(f, { visibility: 'private', history: { kind: 'session' } });
        await f.repository.create(hidden);
        await close(f, hidden.id, 1, startOf26);
        await f.repository.changeAccess(hidden.id, () => ({
          kind: 'write',
          change: {
            visibility: 'private',
            readerIds: [],
            coEditorIds: [],
            at,
            trash: { deletedAt: startOf26, purgeAfter: new Date(startOf26.getTime() + 86_400_000) },
            share: null,
            events: [],
          },
        }));
        const others = creation(f, { ownerId: f.other.id, history: { kind: 'session' } });
        await f.repository.create(others);
        await close(f, others.id, 1, since, f.other.id);

        const counted = await f.repository.countHumanRevisionsByDay(
          f.owner.id,
          since,
          'Asia/Tokyo',
        );
        expect(counted.toSorted((a, b) => (a.day < b.day ? -1 : 1))).toEqual([
          { day: '2026-11-25', count: 2 },
          { day: '2026-11-26', count: 2 },
        ]);
        expect(
          await f.repository.countHumanRevisionsByDay(f.other.id, since, 'Asia/Tokyo'),
        ).toEqual([{ day: '2026-11-25', count: 1 }]);
        // since は日本時間の 11 月 25 日 0 時なので、ニューヨークではまだ 24 日
        expect(
          await f.repository.countHumanRevisionsByDay(f.other.id, since, 'America/New_York'),
        ).toEqual([{ day: '2026-11-24', count: 1 }]);
      });

      it('版がなければ空', async () => {
        const f = await create();
        expect(
          await f.repository.countHumanRevisionsByDay(f.owner.id, since, 'Asia/Tokyo'),
        ).toEqual([]);
      });
    });

    describe('listTokenWrites', () => {
      const minutes = (n: number) => new Date(at.getTime() + n * 60_000);

      /** ノートの下書きに、独立した版を 1 つ足す */
      const append = (
        f: NoteRepositoryFixture,
        id: string,
        number: number,
        writtenAt: Date,
        over: Partial<NewRevision> = {},
        draft: Partial<NoteUpdate> = {},
      ) =>
        f.repository.update(id, () =>
          write(f, {
            version: number,
            title: `版 ${number} の題`,
            at: writtenAt,
            ...draft,
            history: {
              kind: 'standalone',
              interrupted: null,
              revision: revision(f, { number, ...over }),
            },
          }),
        );
      const byHuman = { authorType: 'human', tokenId: null } as const;

      it('トークンが版を書いたノートを、そのトークンが最後に書いた日時の新しい順に、最後に続けて書いた分の前の版とともに返す', async () => {
        const f = await create();
        const edited = creation(f);
        await f.repository.create(edited);
        await append(f, edited.id, 1, minutes(1), byHuman);
        await append(f, edited.id, 2, minutes(2));
        await append(f, edited.id, 3, minutes(3), byHuman);
        await append(f, edited.id, 4, minutes(4));
        await append(f, edited.id, 5, minutes(5));
        const made = creation(f, {
          authorType: 'agent',
          title: 'AI が作った',
          at: minutes(6),
          history: { kind: 'revision', revision: revision(f, {}) },
        });
        await f.repository.create(made);
        // トークンが書いていないノートは含めない
        await f.repository.create(creation(f, { history: { kind: 'session' } }));

        expect(await f.repository.listTokenWrites(f.owner.id, f.tokenId, null)).toEqual([
          {
            id: made.id,
            number: await numberOf(f, made.id),
            title: 'AI が作った',
            updatedAt: minutes(6),
            createdByType: 'agent',
            editing: false,
            latestRevision: 1,
            revisionBefore: null,
            beforeMoved: false,
            restoredSince: false,
            draftAsBefore: false,
            publishedAsBefore: false,
            publishedRevision: null,
          },
          {
            id: edited.id,
            number: await numberOf(f, edited.id),
            title: '版 5 の題',
            updatedAt: minutes(5),
            createdByType: 'human',
            editing: false,
            latestRevision: 5,
            revisionBefore: 3,
            beforeMoved: false,
            restoredSince: false,
            draftAsBefore: false,
            publishedAsBefore: false,
            publishedRevision: null,
          },
        ]);
      });

      it('共同編集者のトークンが書いたノートは、書けるあいだだけその人に返し、書いていない持ち主には返さない', async () => {
        const f = await create();
        const c = await published(f, { ownerId: f.other.id });
        await append(f, c.id, 2, minutes(2));
        const listed = async (userId: string) =>
          (await f.repository.listTokenWrites(userId, f.tokenId, null)).map((n) => n.id);
        expect(await listed(f.owner.id)).toEqual([]);
        await share(f, c.id, 'public', [], null, [f.owner.id]);
        expect(await listed(f.owner.id)).toEqual([c.id]);
        await share(f, c.id, 'public', []);
        expect(await listed(f.owner.id)).toEqual([]);
      });

      it('since を渡すと、その時刻以降に書いた版だけをトークンの書き込みとして数える', async () => {
        const f = await create();
        const c = creation(f);
        await f.repository.create(c);
        await append(f, c.id, 1, minutes(1));
        await append(f, c.id, 2, minutes(2));
        const before = async (since: Date) =>
          (await f.repository.listTokenWrites(f.owner.id, f.tokenId, since)).map(
            (n) => n.revisionBefore,
          );
        expect(await before(minutes(1))).toEqual([null]);
        expect(await before(minutes(2))).toEqual([1]);
        expect(await before(new Date(minutes(2).getTime() + 1))).toEqual([]);
      });

      it('トークンのあとの書き込み・開いているセッション・版の復元・公開中の版の番号を返す', async () => {
        const f = await create();
        const only = async () =>
          (await f.repository.listTokenWrites(f.owner.id, f.tokenId, null)).at(0);
        const c = creation(f);
        await f.repository.create(c);
        await append(f, c.id, 1, minutes(1));
        await publish(f, c.id, publication(f, c.id, { revision: null }));
        await append(f, c.id, 2, minutes(2), byHuman);
        expect(await only()).toMatchObject({
          latestRevision: 2,
          revisionBefore: 2,
          restoredSince: false,
          editing: false,
          publishedRevision: 1,
        });
        await append(f, c.id, 3, minutes(3), { ...byHuman, trigger: 'restore' });
        expect(await only()).toMatchObject({ latestRevision: 3, restoredSince: true });
        await append(f, c.id, 4, minutes(4));
        await f.repository.update(c.id, () => write(f, { version: 5 }));
        expect(await only()).toMatchObject({
          latestRevision: 4,
          revisionBefore: 3,
          restoredSince: false,
          editing: true,
        });
      });

      it('draftAsBefore と publishedAsBefore は、下書きと公開中の版の題・タグ・絵文字・AI 生成の印・本文・関係が、すべて前の版（なければ空）と同じか', async () => {
        const f = await create();
        const c = creation(f);
        await f.repository.create(c);
        const content = {
          title: '題',
          tags: ['a', 'b'],
          emoji: '📝',
          aiGenerated: true,
          body: '本文',
          relations: [relationTo(c.id)],
        };
        const same = async (draft: Partial<NoteUpdate>, number: number) => {
          await append(f, c.id, number, minutes(number), {}, { ...content, ...draft });
          const [note] = await f.repository.listTokenWrites(f.owner.id, f.tokenId, null);
          return [note?.draftAsBefore, note?.publishedAsBefore];
        };
        const release = () => publish(f, c.id, publication(f, c.id, { revision: null }));
        const empty = {
          title: '',
          tags: [],
          emoji: null,
          aiGenerated: false,
          body: '',
          relations: [],
        };
        expect(await same({}, 1)).toEqual([false, false]);
        expect(await same(empty, 2)).toEqual([true, false]);
        await release();
        expect(await same({}, 3)).toEqual([false, true]);
        await append(f, c.id, 4, minutes(4), byHuman, content);
        expect(await same({}, 5)).toEqual([true, false]);
        expect(await same({ title: '別の題' }, 6)).toEqual([false, false]);
        expect(await same({ tags: ['b', 'a'] }, 7)).toEqual([false, false]);
        expect(await same({ emoji: '🎉' }, 8)).toEqual([false, false]);
        expect(await same({ aiGenerated: false }, 9)).toEqual([false, false]);
        expect(await same({ body: '別の本文' }, 10)).toEqual([false, false]);
        expect(await same({ relations: [] }, 11)).toEqual([false, false]);
        expect(await same({}, 12)).toEqual([true, false]);
        await release();
        expect(await same({ title: '別の題' }, 13)).toEqual([false, true]);
      });

      it('ゴミ箱のノートと、ほかの人のノートは含めない。形の正しくない ID では空', async () => {
        const f = await create();
        const c = creation(f, { history: { kind: 'revision', revision: revision(f, {}) } });
        await f.repository.create(c);
        expect(await f.repository.listTokenWrites(f.other.id, f.tokenId, null)).toEqual([]);
        expect(await f.repository.listTokenWrites(f.owner.id, 'not-a-uuid', null)).toEqual([]);
        await f.repository.changeAccess(c.id, () => ({
          kind: 'write',
          change: {
            visibility: 'public',
            readerIds: [],
            coEditorIds: [],
            at,
            trash: { deletedAt: at, purgeAfter: later },
            share: null,
            events: [],
          },
        }));
        expect(await f.repository.listTokenWrites(f.owner.id, f.tokenId, null)).toEqual([]);
      });
    });

    describe('changeAccess・listTrash・purgeTrashed・purgeTrashedNote', () => {
      /** ゴミ箱に移した日時の 30 日後 */
      const thirtyDaysAfter = (d: Date) => new Date(d.getTime() + 30 * 86_400_000);

      /** 公開範囲はそのままで、deletedAt にゴミ箱に移す。完全に消す予定の日時は purgeAfter（既定は 30 日後） */
      const trash = (
        f: NoteRepositoryFixture,
        id: string,
        deletedAt = at,
        purgeAfter = thirtyDaysAfter(deletedAt),
      ) =>
        f.repository.changeAccess(id, (current) => ({
          kind: 'write',
          change: {
            visibility: current?.visibility ?? 'public',
            readerIds: [],
            coEditorIds: [],
            at: deletedAt,
            trash: { deletedAt, purgeAfter },
            share: null,
            events: [],
          },
        }));

      /** 公開範囲はそのままで、ゴミ箱から戻す */
      const restore = (f: NoteRepositoryFixture, id: string, restoreDailyDate?: string) =>
        f.repository.changeAccess(id, (current) => ({
          kind: 'write',
          change: {
            restoreDailyDate,
            visibility: current?.visibility ?? 'public',
            readerIds: [],
            coEditorIds: [],
            at,
            trash: null,
            share: null,
            events: [],
          },
        }));

      it('改題したメモを復元するとき、別の画面で同じ日の本体を作っても両方の原稿を守る', async () => {
        const f = await create();
        const dailyDate = '2026-11-26';
        const previous = await published(f, { dailyDate, title: '訪問' });
        await trash(f, previous.id);
        expect(await f.repository.listTrash(f.owner.id)).toMatchObject([
          { id: previous.id, dailyDate },
        ]);
        const next = creation(f, { dailyDate, title: '会議' });
        const [restored, created] = await Promise.all([
          restore(f, previous.id, dailyDate),
          f.repository.create(next),
        ]);
        const page = await f.repository.listDrafts({
          userId: f.owner.id,
          state: 'all',
          dailyDate,
          limit: 5,
        });
        if (created.kind === 'created') {
          expect(restored.decision.kind).toBe('target_changed');
          expect(page.drafts).toMatchObject([{ id: next.id, title: '会議' }]);
          expect(await f.repository.listTrash(f.owner.id)).toMatchObject([
            { id: previous.id, title: '訪問', dailyDate },
          ]);
        } else {
          expect(created.kind).toBe('daily_exists');
          expect(restored.decision.kind).toBe('write');
          expect(page.drafts).toMatchObject([{ id: previous.id, title: '訪問' }]);
          expect(await f.repository.listTrash(f.owner.id)).toEqual([]);
        }
      });
      it('日付が埋まっていれば復元を止め、空いたら元の本体に戻せる', async () => {
        const f = await create();
        const dailyDate = '2026-11-26';
        const previous = await published(f, { dailyDate, title: '訪問' });
        await trash(f, previous.id);
        const other = await published(f, { dailyDate });
        expect((await restore(f, previous.id, dailyDate)).decision.kind).toBe('target_changed');
        await trash(f, other.id);
        expect((await restore(f, previous.id, dailyDate)).decision.kind).toBe('write');
        const page = await f.repository.listDrafts({
          userId: f.owner.id,
          state: 'all',
          dailyDate,
          limit: 5,
        });
        expect(page.drafts).toMatchObject([{ id: previous.id, title: '訪問' }]);
      });

      it('今日のメモを捨てて作り直した後、ゴミ箱から戻しても新しいメモが開く', async () => {
        const f = await create();
        const dailyDate = '2026-11-26';
        const first = await published(f, { dailyDate });
        await trash(f, first.id);
        const next = creation(f, { dailyDate });
        expect((await f.repository.create(next)).kind).toBe('created');
        await restore(f, first.id);
        const page = await f.repository.listDrafts({
          userId: f.owner.id,
          state: 'all',
          dailyDate,
          limit: 5,
        });
        expect(page.drafts.map((d) => d.id)).toEqual([next.id]);
      });

      it('ロックして読んだノートの内容を decide に渡し、決めた公開範囲を書く。下書き・バージョン番号・更新日時・編集セッション・公開中の版は変えない', async () => {
        const f = await create();
        const c = await published(f);
        // 公開したあとに書き足し、編集セッションを開いたままにする
        await f.repository.update(c.id, () =>
          write(f, {
            title: '題',
            body: '書き足した本文',
            history: autosaveBy(f.owner.id, later),
          }),
        );
        const [draft, note] = [
          await f.repository.findDraft(c.id),
          await f.repository.findById(c.id),
        ];
        const sessions = await f.repository.listOpenSessions();

        let seen: NoteForUpdate | null = null;
        const decision: NoteAccessDecision = {
          kind: 'write',
          change: {
            visibility: 'private',
            readerIds: [],
            coEditorIds: [],
            at,
            trash: null,
            share: null,
            events: [],
          },
        };
        expect(
          await f.repository.changeAccess(c.id, (current) => {
            seen = current;
            return decision;
          }),
        ).toEqual({ decision, draft: { ...draft, visibility: 'private' } });
        expect(seen).toMatchObject({ visibility: 'public', deletedAt: null, version: 1 });

        expect(await f.repository.findDraft(c.id)).toEqual({ ...draft, visibility: 'private' });
        expect(await f.repository.findById(c.id)).toEqual({ ...note, visibility: 'private' });
        expect((await f.repository.listOpenSessions()).find((e) => e.noteId === c.id)).toEqual(
          sessions.find((e) => e.noteId === c.id),
        );
      });

      it('公開・公開範囲の変更・ゴミ箱への出し入れを、書いた順に変更履歴に残す。listChanges は afterSeq より後ろを limit 件まで返す', async () => {
        const f = await create();
        const c = await published(f);
        await f.repository.changeAccess(c.id, () => ({
          kind: 'write',
          change: {
            visibility: 'private',
            readerIds: [],
            coEditorIds: [],
            at: later,
            trash: null,
            share: null,
            events: [],
          },
        }));
        await trash(f, c.id, later);
        await restore(f, c.id);
        // 完全に消しても、履歴は残す
        await trash(f, c.id, later, later);
        await f.repository.purgeTrashed(later, () => []);

        const mine = (await f.repository.listChanges(null, 10_000)).filter(
          (r) => r.noteId === c.id,
        );
        expect(mine.map(({ kind, at }) => ({ kind, at }))).toEqual([
          { kind: 'publish', at: publishedAt },
          { kind: 'visibility', at: later },
          { kind: 'delete', at: later },
          { kind: 'visibility', at },
          { kind: 'delete', at: later },
        ]);
        const seqs = mine.map((r) => r.seq);
        expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
        const first = mine[0]?.seq ?? 0;
        const next = await f.repository.listChanges(first, 1);
        expect(next).toHaveLength(1);
        expect(next[0]?.seq).toBeGreaterThan(first);

        const untouched = await published(f);
        const unpublished = creation(f);
        await f.repository.create(unpublished);
        const latest = await f.repository.latestChangeSeqs([c.id, unpublished.id]);
        // 変更のないノートと、頼んでいないノート（untouched）は含めない
        expect(latest).toEqual(new Map([[c.id, seqs.at(-1)]]));
        expect((await f.repository.latestChangeSeqs([untouched.id])).size).toBe(1);
        expect(await f.repository.latestChangeSeqs([])).toEqual(new Map());
      });

      it('初めて公開した日時は、公開し直しても変わらない。非公開で公開したノートにもある', async () => {
        const f = await create();
        const c = await published(f, { visibility: 'private' });
        const again = new Date(publishedAt.getTime() + 60_000);
        await publish(f, c.id, publication(f, c.id, { number: 2, at: again }));
        expect(await f.repository.findById(c.id)).toMatchObject({
          createdAt: at,
          firstPublishedAt: publishedAt,
          updatedAt: again,
        });
      });

      it('latestChangeSeq は変更履歴の最後の seq を返し、変更を書くと進む', async () => {
        const f = await create();
        const before = await f.repository.latestChangeSeq();
        const c = await published(f);
        const changes = await f.repository.listChanges(null, 10_000);
        expect(changes.at(-1)?.noteId).toBe(c.id);
        expect(await f.repository.latestChangeSeq()).toBe(changes.at(-1)?.seq);
        expect(await f.repository.latestChangeSeq()).toBeGreaterThan(before);
      });

      it('ゴミ箱に移すと、findById・findDraft・decide に移した日時を返す。戻すと世代以外は移す前と同じに読める', async () => {
        const f = await create();
        const c = await published(f, { visibility: 'private' });
        const [draft, note] = [
          await f.repository.findDraft(c.id),
          await f.repository.findById(c.id),
        ];

        await trash(f, c.id);
        expect(await f.repository.findDraft(c.id)).toEqual({
          ...draft,
          trashGeneration: 1,
          deletedAt: at,
        });
        expect(await f.repository.findById(c.id)).toEqual({ ...note, deletedAt: at });
        expect(await lockedRow(f, c.id)).toMatchObject({ visibility: 'private', deletedAt: at });

        await restore(f, c.id);
        expect(await f.repository.findDraft(c.id)).toEqual({ ...draft, trashGeneration: 1 });
        expect(await f.repository.findById(c.id)).toEqual(note);
      });

      it('ゴミ箱のノートは、持ち主にも一覧と findSummaries で返さない（公開したことがなくても）。戻すとまた返す', async () => {
        const f = await create();
        const tag = `ゴミ箱-${crypto.randomUUID()}`;
        const kept = await published(f, { tags: [tag] });
        const trashed = await published(f, { tags: [tag] });
        const unpublished = creation(f, { visibility: 'private', title: '題', body: '本文' });
        await f.repository.create(unpublished);
        for (const id of [trashed.id, unpublished.id]) await trash(f, id);

        const ids = [kept.id, trashed.id, unpublished.id];
        const listed = async () => [
          ...(
            await f.repository.list({
              readableBy: f.owner.id,
              ownerHandle: f.owner.handle,
              limit: 100,
            })
          ).notes.map((n) => n.id),
        ];
        expect((await listed()).filter((id) => ids.includes(id))).toEqual([kept.id]);
        expect((await f.repository.findSummaries(ids, f.owner.id)).map((n) => n.id)).toEqual([
          kept.id,
        ]);

        await restore(f, trashed.id);
        expect(
          (await f.repository.findSummaries(ids, f.owner.id)).map((n) => n.id).toSorted(),
        ).toEqual([kept.id, trashed.id].toSorted());
      });

      it('ゴミ箱のノートのタグは、持ち主にも countTags で数えない', async () => {
        const f = await create();
        const tag = `ゴミ箱-${crypto.randomUUID()}`;
        await published(f, { tags: [tag] });
        const trashed = await published(f, { tags: [tag] });
        await trash(f, trashed.id);

        const keys = [tagKey(tag)];
        expect(await f.repository.countTags({ readableBy: f.owner.id, keys })).toEqual([
          { ...tagOf(tag), count: 1 },
        ]);
      });

      it('ゴミ箱のノートは、持ち主にも resolveLinks で解決しない（題でも ID でも）', async () => {
        const f = await create();
        const title = `ゴミ箱-${crypto.randomUUID()}`;
        const c = await published(f, { title });
        expect(await resolveTitles(f, [title], f.owner.id)).toEqual(new Map([[title, c.id]]));
        expect(await resolveIds(f, [c.id], f.owner.id)).toEqual([c.id]);
        await trash(f, c.id);

        expect(await resolveTitles(f, [title], f.owner.id)).toEqual(new Map());
        expect(await resolveIds(f, [c.id], f.owner.id)).toEqual([]);
      });

      it('ゴミ箱のノートは、持ち主にも listBacklinks で返さない', async () => {
        const f = await create();
        const target = await published(f);
        const kept = await published(f, {}, { links: linksTo(target.id) });
        const trashed = await published(f, {}, { links: linksTo(target.id) });
        await trash(f, trashed.id);

        expect(
          (await f.repository.listBacklinks(target.id, f.owner.id)).map((b) => b.note.id),
        ).toEqual([kept.id]);
        expect(await f.repository.findLinkPreviews([trashed.id], f.owner.id)).toEqual([]);
      });

      it('ゴミ箱のノートは、持ち主にも listOutgoingLinks と findPublishedByTitles で返さない', async () => {
        const f = await create();
        const title = `ゴミ箱-${crypto.randomUUID()}`;
        const trashed = await published(f, { title });
        const source = await published(f, {}, { links: linksTo(trashed.id) });
        await trash(f, trashed.id);

        expect(await f.repository.listOutgoingLinks(source.id, f.owner.id)).toEqual([]);
        expect(await f.repository.findPublishedByTitles([title], f.owner.id)).toEqual([]);
      });

      it('decide が書かないと決めたら、何も変えずにその決定を返す', async () => {
        const f = await create();
        const c = await published(f);
        const draft = await f.repository.findDraft(c.id);
        for (const kind of ['unchanged', 'not_found', 'forbidden', 'target_changed'] as const) {
          expect(await f.repository.changeAccess(c.id, () => ({ kind }))).toEqual({
            decision: { kind },
            draft,
          });
        }
        expect(await f.repository.findDraft(c.id)).toEqual(draft);
      });

      it('ノートがないか ID の形が正しくなければ、decide に null を渡す', async () => {
        const f = await create();
        for (const id of [crypto.randomUUID(), 'not-a-uuid']) {
          let seen: NoteForUpdate | null | undefined;
          expect(
            await f.repository.changeAccess(id, (current) => {
              seen = current;
              return { kind: 'not_found' };
            }),
          ).toEqual({ decision: { kind: 'not_found' }, draft: null });
          expect(seen).toBeNull();
        }
      });

      it('listTrash は、持ち主のゴミ箱のノートを、下書きの題・移した日時・完全に消す予定の日時とともに、移した日時の新しい順（同じなら ID の大きい順）に返す', async () => {
        const f = await create();
        const [small, large] = [crypto.randomUUID(), crypto.randomUUID()].toSorted() as [
          string,
          string,
        ];
        const older = new Date('2026-11-20T09:00:00.000+09:00');
        const newer = new Date('2026-11-27T09:00:00.000+09:00');
        const body = '本文';
        const oldest = await published(f, { title: '古い' });
        // 下書きで題を変えてから移したノート。ゴミ箱は本人だけが見るので、下書きの題を見せる
        await f.repository.update(oldest.id, () =>
          write(f, { title: '下書きの題', body: '下書きの本文' }),
        );
        await f.repository.create(creation(f, { id: small, title: '小さい', body }));
        await f.repository.create(creation(f, { id: large, title: '大きい', body }));
        // ゴミ箱にないノートと、ほかの人のゴミ箱のノートは含めない
        await published(f);
        const others = await published(f, { ownerId: f.other.id });
        // 移すと番号を引けないので、先に引いておく
        const [largeNumber, smallNumber, oldestNumber] = await Promise.all(
          [large, small, oldest.id].map((id) => numberOf(f, id)),
        );
        await trash(f, others.id, newer);
        await trash(f, oldest.id, older);
        for (const id of [small, large]) await trash(f, id, newer);

        expect(await f.repository.listTrash(f.owner.id)).toEqual([
          {
            id: large,
            number: largeNumber,
            visibility: 'public',
            readers: [],
            coEditors: [],
            publishedRevision: null,
            title: '大きい',
            trashGeneration: 1,
            deletedAt: newer,
            purgeAfter: thirtyDaysAfter(newer),
          },
          {
            id: small,
            number: smallNumber,
            visibility: 'public',
            readers: [],
            coEditors: [],
            publishedRevision: null,
            title: '小さい',
            trashGeneration: 1,
            deletedAt: newer,
            purgeAfter: thirtyDaysAfter(newer),
          },
          {
            id: oldest.id,
            number: oldestNumber,
            visibility: 'public',
            readers: [],
            coEditors: [],
            publishedRevision: 1,
            title: '下書きの題',
            trashGeneration: 1,
            deletedAt: older,
            purgeAfter: thirtyDaysAfter(older),
          },
        ]);
        await restore(f, small);
        expect((await f.repository.listTrash(f.owner.id)).map((n) => n.id)).toEqual([
          large,
          oldest.id,
        ]);
      });

      it('draftBodyStarts は、下書きの本文の先頭を ID ごとに返す。ないノートは入らず、文字の途中で切らない', async () => {
        const f = await create();
        const bodies = ['', '短い', '😀😀😀長い本文'];
        const ids: string[] = [];
        for (const body of bodies) {
          const c = creation(f, { body });
          await f.repository.create(c);
          ids.push(c.id);
        }
        const [empty = '', short = '', long = ''] = ids;
        expect(
          await f.repository.draftBodyStarts(f.owner.id, [...ids, crypto.randomUUID()], 4),
        ).toEqual(
          new Map([
            [empty, ''],
            [short, '短い'],
            [long, '😀😀😀長'],
          ]),
        );
        expect(await f.repository.draftBodyStarts(f.owner.id, [], 4)).toEqual(new Map());
      });

      it('draftBodyStarts は、ゴミ箱のノートは持ち主にだけ、ゴミ箱にないノートは共同編集者にも、そうであるあいだだけ返す', async () => {
        const f = await create();
        const c = await published(f, { ownerId: f.other.id });
        const readable = async (userId: string) =>
          (await f.repository.draftBodyStarts(userId, [c.id], 4)).has(c.id);
        const both = async () => [await readable(f.other.id), await readable(f.owner.id)];
        expect(await both()).toEqual([true, false]);
        await share(f, c.id, 'public', [], null, [f.owner.id]);
        expect(await both()).toEqual([true, true]);
        const trash = { deletedAt: later, purgeAfter: new Date('2999-01-01T00:00:00.000Z') };
        await share(f, c.id, 'public', [], trash, [f.owner.id]);
        expect(await both()).toEqual([true, false]);
        await share(f, c.id, 'public', [], null, []);
        expect(await both()).toEqual([true, false]);
      });

      /*
       * purgeTrashed はすべての持ち主のノートを見る。PostgreSQL ではほかのテストのノートも残るので、
       * 消す予定の日時はほかのテストより前の時刻にし、消さずに残すノートの予定はずっと後にする
       */
      const longAfter = new Date('2999-01-01T00:00:00.000Z');

      it('purgeTrashed は、完全に消す予定の日時が now 以前のゴミ箱のノートを消し、その数を返す。予定がまだのノート・戻したノート・ゴミ箱にないノートは残す', async () => {
        const f = await create();
        const now = new Date('2001-01-01T00:00:00.000Z');
        const before = new Date(now.getTime() - 1);
        const due = await published(f);
        const dueNow = await published(f);
        const othersDue = await published(f, { ownerId: f.other.id });
        const notYet = await published(f);
        const restored = await published(f);
        const kept = await published(f);
        const unpublished = creation(f, {
          title: '題',
          body: '本文',
          history: { kind: 'session' },
        });
        await f.repository.create(unpublished);
        await trash(f, due.id, at, before);
        await trash(f, dueNow.id, at, now);
        await trash(f, othersDue.id, at, before);
        await trash(f, unpublished.id, at, before);
        await trash(f, notYet.id, at, longAfter);
        await trash(f, restored.id, at, before);
        await restore(f, restored.id);

        expect(await f.repository.purgeTrashed(now, purgedEvents)).toBe(4);
        for (const c of [due, dueNow, othersDue, unpublished]) {
          expect(await f.repository.findDraft(c.id)).toBeNull();
          expect(await f.repository.findById(c.id)).toBeNull();
        }
        expect((await f.repository.listTrash(f.owner.id)).map((n) => n.id)).toEqual([notYet.id]);
        for (const c of [notYet, restored, kept]) {
          expect(await f.repository.findDraft(c.id)).not.toBeNull();
        }
        // もう一度呼んでも、消すものがなければ 0
        expect(await f.repository.purgeTrashed(now, purgedEvents)).toBe(0);
      });

      it('同じ時刻に戻してまた移しても、初回の確認では完全削除できない', async () => {
        const f = await create();
        const c = await published(f);
        await trash(f, c.id, at, longAfter);
        const generation = async () =>
          (await f.repository.listTrash(f.owner.id)).map((n) => n.trashGeneration);
        const [old] = await generation();
        if (old === undefined) throw new Error('ゴミ箱にありません');
        await restore(f, c.id);
        await trash(f, c.id, at, longAfter);
        const [current] = await generation();
        if (current === undefined) throw new Error('ゴミ箱にありません');
        expect(await f.repository.purgeTrashedNote(c.id, f.owner.id, purgedEvents, old)).toBe(
          'conflict',
        );
        expect(await generation()).toEqual([current]);
        expect(current).not.toBe(old);
        expect(await f.repository.purgeTrashedNote(c.id, f.owner.id, purgedEvents, current)).toBe(
          true,
        );
      });

      it('purgeTrashedNote は、完全に消す予定の日時を待たずに、ownerId のゴミ箱のノートを 1 件だけ消して true を返す', async () => {
        const f = await create();
        const purged = await published(f);
        const kept = await published(f);
        for (const c of [purged, kept]) await trash(f, c.id, at, longAfter);

        expect(await f.repository.purgeTrashedNote(purged.id, f.owner.id, purgedEvents, 1)).toBe(
          true,
        );
        expect(await f.repository.findDraft(purged.id)).toBeNull();
        expect(await f.repository.findById(purged.id)).toBeNull();
        expect((await f.repository.listTrash(f.owner.id)).map((n) => n.id)).toEqual([kept.id]);
        // もう消えているので、二度目は false
        expect(await f.repository.purgeTrashedNote(purged.id, f.owner.id, purgedEvents, 1)).toBe(
          false,
        );
      });

      it('purgeTrashedNote は、ほかの人のノート・ゴミ箱にないノート・戻したノート・ないノート・ID の形が正しくないものには何もせず false を返す', async () => {
        const f = await create();
        const others = await published(f, { ownerId: f.other.id });
        const shown = await published(f);
        const restored = await published(f);
        await trash(f, others.id, at, longAfter);
        await trash(f, restored.id, at, longAfter);
        await restore(f, restored.id);

        for (const id of [others.id, shown.id, restored.id, crypto.randomUUID(), 'not-a-uuid']) {
          expect(await f.repository.purgeTrashedNote(id, f.owner.id, purgedEvents, 1)).toBe(false);
        }
        for (const c of [others, shown, restored]) {
          expect(await f.repository.findDraft(c.id)).not.toBeNull();
        }
      });

      it('purgeTrashedNote を同時に 2 回呼んでも、消したと答えるのは 1 回だけ', async () => {
        const f = await create();
        const c = await published(f);
        await trash(f, c.id, at, longAfter);
        const purge = () => f.repository.purgeTrashedNote(c.id, f.owner.id, purgedEvents, 1);
        expect((await Promise.all([purge(), purge()])).toSorted()).toEqual([false, true]);
      });

      it.each(purgeWays)(
        '%s で消したノートへのリンクは、バックリンクにもう出さず数えない。リンク元は読める',
        async (_name, purge) => {
          const f = await create();
          const now = new Date('2002-01-01T00:00:00.000Z');
          const target = await published(
            f,
            {},
            { mentions: [{ userId: f.other.id, sentence: '' }] },
          );
          const source = await published(f, {}, { links: linksTo(target.id) });
          const outgoing = await published(f, {}, { links: linksTo(source.id) });
          const before = await f.repository.findById(source.id);
          await trash(f, target.id, at, now);
          await trash(f, outgoing.id, at, now);

          for (const c of [target, outgoing]) await purge(f.repository, c, now);
          expect(await f.repository.listBacklinks(target.id, f.owner.id)).toEqual([]);
          expect(await f.repository.countBacklinks([target.id], f.owner.id)).toEqual(new Map());
          expect(await f.repository.listMentions(target.id)).toEqual([]);
          // 消したノートから出ていたリンクも消える
          expect(await f.repository.listBacklinks(source.id, f.owner.id)).toEqual([]);
          expect(await f.repository.findById(source.id)).toEqual(before);
        },
      );
    });

    describe('usedAttachmentIds', () => {
      const file = () => crypto.randomUUID();
      const image = (id: string) => `![図](/files/${id}/zu.png)`;

      it('下書きと公開中の版が使うファイルだけを返す。ほかの人のノートも、公開していないノートも数える', async () => {
        const f = await create();
        const [draft, shown, others, unused] = [file(), file(), file(), file()];
        const c = await published(f, { body: image(shown) });
        await f.repository.update(c.id, () => write(f, { title: '題', body: image(draft) }));
        await f.repository.create(
          creation(f, {
            ownerId: f.other.id,
            title: '題',
            body: image(others.toUpperCase()),
            history: { kind: 'session' },
          }),
        );

        const found = await f.repository.usedAttachmentIds([draft, shown, others, unused]);
        expect(found.toSorted()).toEqual([draft, shown, others].toSorted());
        expect(await f.repository.usedAttachmentIds([unused])).toEqual([]);
        expect(await f.repository.usedAttachmentIds([])).toEqual([]);
      });

      it('下書きからも公開中の版からも外したファイルは、過去の版に残っていれば返し、版にならなかったものは返さない', async () => {
        const f = await create();
        const [old, passing] = [file(), file()];
        const c = await published(f, { body: image(old) });
        await f.repository.update(c.id, () => write(f, { title: '題', body: image(passing) }));
        await f.repository.update(c.id, () => write(f, { title: '題', body: '外した' }));
        await publish(f, c.id, publication(f, c.id, { number: 2 }));

        expect(await f.repository.usedAttachmentIds([old, passing])).toEqual([old]);
      });

      it('区切りで作った版にだけ残るファイルを返す', async () => {
        const f = await create();
        const old = file();
        const c = await published(f, { body: '公開した本文' });
        await f.repository.update(c.id, () =>
          write(f, {
            title: '題',
            body: image(old),
            history: autosaveBy(f.owner.id, at),
          }),
        );
        await f.repository.closeSession(c.id, () => ({
          revision: revision(f, {
            number: 2,
            authorType: 'human',
            tokenId: null,
            startedAt: at,
            endedAt: later,
            trigger: 'idle',
          }),
          next: null,
          at: later,
          events: [],
        }));
        await f.repository.update(c.id, () => write(f, { title: '題', body: '外した' }));

        expect(await f.repository.usedAttachmentIds([old])).toEqual([old]);
      });

      it('AI の書き込みで作った、割り込まれた人の版と AI の版にだけ残るファイルを返す', async () => {
        const f = await create();
        const [human, agent] = [file(), file()];
        const c = creation(f, { body: image(human), history: { kind: 'session' } });
        await f.repository.create(c);
        await f.repository.update(c.id, () =>
          write(f, {
            body: image(agent),
            history: {
              kind: 'standalone',
              interrupted: revision(f, {
                number: 1,
                authorType: 'human',
                tokenId: null,
                startedAt: at,
                endedAt: at,
                trigger: 'interrupted',
              }),
              revision: revision(f, { number: 2 }),
            },
          }),
        );
        await f.repository.update(c.id, () => write(f, { title: '題', body: '外した' }));

        const used = await f.repository.usedAttachmentIds([human, agent]);
        expect(used.toSorted()).toEqual([human, agent].toSorted());
      });

      it.each(purgeWays)(
        'ゴミ箱にあるノートが使うファイルは返し、%s で消したら版のファイルも返さない',
        async (_name, purge) => {
          const f = await create();
          const [old, current] = [file(), file()];
          // purgeTrashed はほかのテストのノートも見るので、消す予定の日時はほかのテストより前にする
          const due = new Date('2001-06-01T00:00:00.000Z');
          const c = await published(f, { body: image(old) });
          await f.repository.update(c.id, () => write(f, { title: '題', body: image(current) }));
          await publish(f, c.id, publication(f, c.id, { number: 2 }));
          await f.repository.changeAccess(c.id, () => ({
            kind: 'write',
            change: {
              visibility: 'public',
              readerIds: [],
              coEditorIds: [],
              at,
              trash: { deletedAt: at, purgeAfter: due },
              share: null,
              events: [],
            },
          }));
          const used = await f.repository.usedAttachmentIds([old, current]);
          expect(used.toSorted()).toEqual([old, current].toSorted());

          expect(await purge(f.repository, c, due)).toBe(1);
          expect(await f.repository.usedAttachmentIds([old, current])).toEqual([]);
        },
      );
    });

    describe('指定した人だけのノート（restricted）', () => {
      it('指定した人をユーザー名の順に下書きとロックして読んだ行に渡し、ID を公開中のノートに添える。書くたびに置き換える', async () => {
        const f = await create();
        const people = [
          f.other,
          await f.addUser({ displayName: '指定した人' }),
          await f.addUser({ displayName: '無効になった人', disabled: true }),
        ];
        const ids = people.map((p) => p.id);
        const byHandle = people.toSorted((a, b) => (a.handle < b.handle ? -1 : 1));
        const c = await published(f);

        const { draft } = await share(f, c.id, 'restricted', ids);
        expect(draft).toMatchObject({ visibility: 'restricted', readers: byHandle });
        expect(draft).toEqual(await f.repository.findDraft(c.id));
        expect((await lockedRow(f, c.id))?.readers).toEqual(byHandle);
        expect((await f.repository.findById(c.id))?.readerIds.toSorted()).toEqual(ids.toSorted());
        const page = await f.repository.listDrafts({
          userId: f.owner.id,
          state: 'restricted',
          limit: 100,
        });
        expect(page.drafts.find((d) => d.id === c.id)?.readers).toEqual(byHandle);

        await share(f, c.id, 'restricted', [f.other.id]);
        expect((await f.repository.findDraft(c.id))?.readers).toEqual([f.other]);
        expect((await f.repository.findById(c.id))?.readerIds).toEqual([f.other.id]);
        await share(f, c.id, 'private', []);
        expect((await f.repository.findDraft(c.id))?.readers).toEqual([]);
        expect((await f.repository.findById(c.id))?.readerIds).toEqual([]);
      });

      it('共同編集者を、読める人とは別に下書きとロックして読んだ行に渡し、ID を公開中のノートに添える。指定した人だけのノートも並べて返す', async () => {
        const f = await create();
        const reader = await f.addUser({ displayName: '読める人' });
        const c = await published(f);
        await share(f, c.id, 'restricted', [reader.id], null, [f.other.id]);
        const { readers, coEditors } = (await f.repository.findDraft(c.id)) ?? {};
        expect({ readers, coEditors }).toEqual({ readers: [reader], coEditors: [f.other] });
        expect(await f.repository.findDraftHead(c.id)).toMatchObject({
          id: c.id,
          number: (await f.repository.findById(c.id))?.number,
          ownerId: f.owner.id,
          coEditors: [f.other],
          deletedAt: null,
        });
        expect((await lockedRow(f, c.id))?.coEditors).toEqual([f.other]);
        const note = await f.repository.findById(c.id);
        expect(note?.readerIds).toEqual([reader.id]);
        expect(note?.coEditorIds).toEqual([f.other.id]);
        const listed = () => f.repository.findSummaries([c.id], f.other.id);
        expect(await listed()).toHaveLength(1);

        // 公開ノートにもいる
        await share(f, c.id, 'public', [], null, [f.other.id]);
        expect((await lockedRow(f, c.id))?.coEditors).toEqual([f.other]);

        await share(f, c.id, 'restricted', []);
        expect((await f.repository.findDraft(c.id))?.coEditors).toEqual([]);
        expect(await listed()).toEqual([]);
      });

      it('ノートを並べて返すどの操作も、指定した人に返し、指定していない人には返さない。外すとすぐに返さなくなる', async () => {
        const f = await create();
        const third = await f.addUser({ displayName: '指定していない人' });
        const tag = `限定-${crypto.randomUUID()}`;
        const title = `限定の題 ${crypto.randomUUID()}`;
        const file = crypto.randomUUID();
        const target = await published(f, { title: 'リンク先' });
        const c = await published(
          f,
          { title, tags: [tag], body: `![図](/files/${file}/zu.png)` },
          { links: linksTo(target.id) },
        );
        const linking = await published(f, {}, { links: linksTo(c.id) });
        await relate(f, c.id, [relationTo(target.id)], { links: linksTo(target.id) });
        await relate(f, linking.id, [relationTo(c.id)], { links: linksTo(c.id) });
        await share(f, c.id, 'restricted', [f.other.id]);

        /** 読む人 userId に、どの操作がノート c を返すか */
        const shownTo = async (userId: string) => {
          const r = f.repository;
          const has = (ids: string[]) => ids.includes(c.id);
          const [byTitle] = await r.resolveLinks([{ kind: 'title', title }], userId);
          return {
            list: has(
              (await r.list({ readableBy: userId, tag: tagKey(tag), limit: 10 })).notes.map(
                (n) => n.id,
              ),
            ),
            findSummaries: has((await r.findSummaries([c.id], userId)).map((n) => n.id)),
            findLinkPreviews: has((await r.findLinkPreviews([c.id], userId)).map((p) => p.note.id)),
            findPublishedBodies: has(
              (await r.findPublishedBodies([c.id], userId)).map((b) => b.id),
            ),
            countTags: (await r.countTags({ readableBy: userId })).some((t) => t.name === tag),
            resolveLinks: byTitle?.targetId === c.id,
            listBacklinks: has((await r.listBacklinks(target.id, userId)).map((b) => b.note.id)),
            countBacklinks: (await r.countBacklinks([target.id], userId)).get(target.id) === 1,
            listOutgoingLinks: has(
              (await r.listOutgoingLinks(linking.id, userId)).map((l) => l.note.id),
            ),
            listRelationsIncoming: has(
              (await r.listRelations(target.id, userId)).map((p) => p.note.id),
            ),
            listRelationsOutgoing: has(
              (await r.listRelations(linking.id, userId)).map((p) => p.note.id),
            ),
            findPublishedByTitles: has(
              (await r.findPublishedByTitles([title], userId)).map((p) => p.note.id),
            ),
            isAttachmentListedFor: await r.isAttachmentListedFor(
              { id: file, uploaderId: f.owner.id },
              userId,
            ),
          };
        };
        const all = (shown: boolean) => ({
          list: shown,
          findSummaries: shown,
          findLinkPreviews: shown,
          findPublishedBodies: shown,
          countTags: shown,
          resolveLinks: shown,
          listBacklinks: shown,
          countBacklinks: shown,
          listOutgoingLinks: shown,
          listRelationsIncoming: shown,
          listRelationsOutgoing: shown,
          findPublishedByTitles: shown,
          isAttachmentListedFor: shown,
        });
        expect(await shownTo(f.owner.id)).toEqual(all(true));
        expect(await shownTo(f.other.id)).toEqual(all(true));
        expect(await shownTo(third.id)).toEqual(all(false));

        await share(f, c.id, 'restricted', []);
        expect(await shownTo(f.owner.id)).toEqual(all(true));
        expect(await shownTo(f.other.id)).toEqual(all(false));
      });

      it('まだ公開していないノートとゴミ箱のノートは、指定した人にも返さない。指定した人は残るので、戻すとまた返す', async () => {
        const f = await create();
        const listed = async (id: string) =>
          (await f.repository.findSummaries([id], f.other.id)).length === 1;
        const memo = creation(f, { title: '題', body: '本文', history: { kind: 'session' } });
        await f.repository.create(memo);
        await share(f, memo.id, 'restricted', [f.other.id]);
        expect(await listed(memo.id)).toBe(false);

        const c = await published(f);
        const trash = { deletedAt: later, purgeAfter: new Date('2999-01-01T00:00:00.000Z') };
        await share(f, c.id, 'restricted', [f.other.id], trash);
        expect(await listed(c.id)).toBe(false);
        expect((await lockedRow(f, c.id))?.readers).toEqual([f.other]);
        await share(f, c.id, 'restricted', [f.other.id]);
        expect(await listed(c.id)).toBe(true);
      });

      it('全員に見せるものには含めず、指定したノートも完全に消せる', async () => {
        const f = await create();
        const c = await published(f);
        const { number } = (await f.repository.findById(c.id)) as Note;
        await share(f, c.id, 'restricted', [f.other.id]);
        const after = await f.repository.listPublicAfter(number - 1, 1);
        expect(after.map((n) => n.id)).not.toContain(c.id);
        expect(await f.repository.countOwn(f.owner.id)).toMatchObject({ public: 0, restricted: 1 });

        const trash = { deletedAt: later, purgeAfter: later };
        await share(f, c.id, 'restricted', [f.other.id], trash);
        expect(await f.repository.purgeTrashedNote(c.id, f.owner.id, () => [], 1)).toBe(true);
        expect(await f.repository.findDraft(c.id)).toBeNull();
      });
    });

    describe('isAttachmentListedFor', () => {
      const file = () => crypto.randomUUID();
      const image = (...ids: string[]) => ids.map((id) => `![図](/files/${id}/zu.png)`).join('\n');
      /** attachmentId のファイルを readableBy が読めるか。アップロードした人は uploaderId（既定はノートの持ち主） */
      const listed = (
        f: NoteRepositoryFixture,
        attachmentId: string,
        readableBy: string,
        uploaderId = f.owner.id,
      ) => f.repository.isAttachmentListedFor({ id: attachmentId, uploaderId }, readableBy);
      const changeAccess = (f: NoteRepositoryFixture, id: string, change: NoteAccessChange) =>
        f.repository.changeAccess(id, () => ({ kind: 'write', change }));

      it('まだ公開していないノートの下書きで使うファイルは、持ち主にだけ true。公開ノートでもほかの人には false', async () => {
        const f = await create();
        const a = file();
        await f.repository.create(
          creation(f, { title: '題', body: image(a), history: { kind: 'session' } }),
        );

        expect(await listed(f, a, f.owner.id)).toBe(true);
        expect(await listed(f, a, f.other.id)).toBe(false);
      });

      it('公開した公開ノートで使うファイルは、ほかの人にも true。非公開にすると持ち主にだけ true', async () => {
        const f = await create();
        const a = file();
        const c = await published(f, { body: image(a) });
        expect(await listed(f, a, f.other.id)).toBe(true);

        await changeAccess(f, c.id, {
          visibility: 'private',
          readerIds: [],
          coEditorIds: [],
          at,
          trash: null,
          share: null,
          events: [],
        });
        expect(await listed(f, a, f.other.id)).toBe(false);
        expect(await listed(f, a, f.owner.id)).toBe(true);
      });

      it('公開したノートの下書きにだけ書いたファイルは、公開し直すまで持ち主にだけ true。下書きから外しても、公開中の版で使う間はほかの人にも true', async () => {
        const f = await create();
        const [a, b] = [file(), file()];
        const c = await published(f, { body: image(a) });
        await f.repository.update(c.id, () => write(f, { title: '題', body: image(b) }));
        expect(await listed(f, b, f.owner.id)).toBe(true);
        expect(await listed(f, b, f.other.id)).toBe(false);
        expect(await listed(f, a, f.other.id)).toBe(true);

        await publish(f, c.id, publication(f, c.id, { number: 2 }));
        expect(await listed(f, b, f.other.id)).toBe(true);
        expect(await listed(f, a, f.other.id)).toBe(false);
        expect(await listed(f, a, f.owner.id)).toBe(false);
      });

      it('同じファイルを使うノートが複数あれば、ほかの人には、公開中の版で使うノートのどれかが並ぶ間だけ true。下書きで使うノートは数えない', async () => {
        const f = await create();
        const a = file();
        const first = await published(f, { body: image(a) });
        const second = await published(f, { body: image(a) });
        const drafting = await published(f);
        await f.repository.update(drafting.id, () => write(f, { title: '題', body: image(a) }));

        await changeAccess(f, first.id, {
          visibility: 'private',
          readerIds: [],
          coEditorIds: [],
          at,
          trash: null,
          share: null,
          events: [],
        });
        expect(await listed(f, a, f.other.id)).toBe(true);
        await f.repository.update(second.id, () => write(f, { title: '題', body: '外した' }));
        await publish(f, second.id, publication(f, second.id, { number: 2 }));
        expect(await listed(f, a, f.other.id)).toBe(false);
        expect(await listed(f, a, f.owner.id)).toBe(true);
      });

      it('AI の書き込みで本文を書き換えても使うファイルが変わり、最新の版を公開すればその版のファイルを使う', async () => {
        const f = await create();
        const [a, b, c] = [file(), file(), file()];
        const created = creation(f, { title: '題', body: image(a), history: { kind: 'session' } });
        await f.repository.create(created);
        await f.repository.update(created.id, () =>
          write(f, {
            title: '題',
            body: image(b, c),
            history: {
              kind: 'standalone',
              interrupted: revision(f, {
                number: 1,
                authorType: 'human',
                tokenId: null,
                trigger: 'interrupted',
              }),
              revision: revision(f, { number: 2 }),
            },
          }),
        );
        expect(await listed(f, a, f.owner.id)).toBe(false);
        expect(await listed(f, b, f.owner.id)).toBe(true);

        await publish(f, created.id, publication(f, created.id, { revision: null }));
        for (const id of [b, c]) expect(await listed(f, id, f.other.id)).toBe(true);
      });

      it('ゴミ箱のノートで使うファイルは、持ち主にも false。戻すとまた true で、完全に消すと false', async () => {
        const f = await create();
        const a = file();
        const c = await published(f, { body: image(a) });
        const purgeAt = new Date('2003-01-01T00:00:00.000Z');
        const trash = { deletedAt: at, purgeAfter: purgeAt };

        await changeAccess(f, c.id, {
          visibility: 'public',
          readerIds: [],
          coEditorIds: [],
          at,
          trash,
          share: null,
          events: [],
        });
        expect(await listed(f, a, f.owner.id)).toBe(false);
        expect(await listed(f, a, f.other.id)).toBe(false);
        await changeAccess(f, c.id, {
          visibility: 'public',
          readerIds: [],
          coEditorIds: [],
          at,
          trash: null,
          share: null,
          events: [],
        });
        expect(await listed(f, a, f.owner.id)).toBe(true);
        expect(await listed(f, a, f.other.id)).toBe(true);

        await changeAccess(f, c.id, {
          visibility: 'public',
          readerIds: [],
          coEditorIds: [],
          at,
          trash,
          share: null,
          events: [],
        });
        expect(await f.repository.purgeTrashed(purgeAt, purgedEvents)).toBe(1);
        expect(await listed(f, a, f.owner.id)).toBe(false);
      });

      it('アップロードした人のノートだけを数える。ほかの人が自分のノートに ID を書いても、下書きでも公開中の版でも誰にも false', async () => {
        const f = await create();
        const a = file();
        const theirs = await published(f, { ownerId: f.other.id, body: image(a) });
        await f.repository.update(theirs.id, () => write(f, { title: '題', body: image(a) }));
        for (const readableBy of [f.other.id, f.owner.id]) {
          expect(await listed(f, a, readableBy)).toBe(false);
        }

        // アップロードした人のノートが公開中の版で使えば、ほかの人も読める
        await published(f, { body: image(a) });
        expect(await listed(f, a, f.other.id)).toBe(true);
      });

      describe('持ち主と別の人が書いたノート', () => {
        const save = (f: NoteRepositoryFixture, id: string, over: Partial<NoteUpdate>) =>
          f.repository.update(id, () => write(f, { title: '題', ...over }));
        /** ノート id に書き入れた人の記録のうち、ファイル a のもの */
        const writersOf = async (f: NoteRepositoryFixture, id: string, a: string) =>
          (await f.repository.listAttachmentWriters(id))
            .filter((w) => w.attachmentId === a)
            .map((w) => w.writerId)
            .toSorted();

        it('持ち主と別の人が、自分の上げたファイルを書き入れて公開すると、持ち主にもほかの人にも true', async () => {
          const f = await create();
          const a = file();
          const c = await published(f);
          await save(f, c.id, { body: image(a), filesWrittenBy: f.other.id });
          expect(await listed(f, a, f.owner.id, f.other.id)).toBe(true);

          await publish(f, c.id, publication(f, c.id, { number: 2 }));
          expect(await listed(f, a, f.owner.id, f.other.id)).toBe(true);
          expect(await listed(f, a, crypto.randomUUID(), f.other.id)).toBe(true);
          expect(await writersOf(f, c.id, a)).toEqual([f.other.id]);
        });

        it('下書きにだけ書いたファイルは、まだ公開していなくても共同編集者に true で、読めるだけの人には false。外すと、公開中の版のものだけ true', async () => {
          const f = await create();
          const reader = await f.addUser({ displayName: '読める人' });
          const [a, b] = [file(), file()];
          const c = creation(f, { title: '題', body: image(a), history: { kind: 'session' } });
          await f.repository.create(c);
          const share = (coEditorIds: string[]) =>
            changeAccess(f, c.id, {
              ...{ visibility: 'restricted', readerIds: [reader.id], coEditorIds },
              ...{ at, trash: null, share: null, events: [] },
            });
          await share([f.other.id]);
          expect(await listed(f, a, f.other.id)).toBe(true);
          expect(await listed(f, a, reader.id)).toBe(false);

          await publish(f, c.id, publication(f, c.id, { number: 1 }));
          await save(f, c.id, { body: image(a, b), filesWrittenBy: f.other.id });
          expect(await listed(f, b, f.owner.id, f.other.id)).toBe(true);
          expect(await listed(f, b, reader.id, f.other.id)).toBe(false);

          await publish(f, c.id, publication(f, c.id, { number: 2 }));
          await share([]);
          expect(await listed(f, b, reader.id, f.other.id)).toBe(true);
          expect(await listed(f, a, f.other.id)).toBe(false);
        });

        it('ほかの人が書き入れたファイルのあるノートを写して作ると、もとのノートを完全に消しても、その人の画像を読める', async () => {
          const f = await create();
          const a = file();
          const source = creation(f, { title: '題' });
          await f.repository.create(source);
          await save(f, source.id, { body: image(a), filesWrittenBy: f.other.id });
          const copy = creation(f, {
            title: '題',
            body: image(a),
            attachmentWriters: [{ attachmentId: a, writerId: f.other.id }],
          });
          await f.repository.create(copy);
          expect(await writersOf(f, copy.id, a)).toEqual([f.other.id]);

          await share(f, source.id, 'public', [], { deletedAt: at, purgeAfter: at });
          expect(await f.repository.purgeTrashed(publishedAt, () => [])).toBe(1);
          expect(await listed(f, a, f.owner.id, f.other.id)).toBe(true);
        });

        it('作るときに指定した人を、読める人にする', async () => {
          const f = await create();
          const c = creation(f, {
            title: '題',
            visibility: 'restricted',
            readerIds: [f.other.id],
          });
          const made = await f.repository.create(c);
          expect(made.draft).toMatchObject({
            visibility: 'restricted',
            readers: [{ id: f.other.id }],
            coEditors: [],
          });
        });

        it('持ち主の上げたファイルの ID を別の人が書き入れても false。そのあとに持ち主が保存・公開しても false', async () => {
          const f = await create();
          const a = file();
          const c = await published(f);
          await save(f, c.id, { body: image(a), filesWrittenBy: f.other.id });
          await save(f, c.id, { body: `${image(a)}\n続き`, version: 2 });
          await publish(f, c.id, publication(f, c.id, { number: 2 }));
          expect(await listed(f, a, f.other.id)).toBe(false);
          expect(await writersOf(f, c.id, a)).toEqual([f.other.id]);
        });

        it('上げた本人が書き入れたあとは、ほかの人が書き直しても true。いちど外して戻しても true', async () => {
          const f = await create();
          const a = file();
          const c = await published(f, { body: image(a) });
          await save(f, c.id, { body: '外した', filesWrittenBy: f.other.id });
          await save(f, c.id, { body: image(a), filesWrittenBy: f.other.id, version: 2 });
          await publish(f, c.id, publication(f, c.id, { number: 2 }));
          expect(await listed(f, a, f.other.id)).toBe(true);
          expect(await writersOf(f, c.id, a)).toEqual([f.owner.id, f.other.id].toSorted());
        });

        it('filesWrittenBy が null の書き込み（前の版に戻す）で本文に入ったファイルは、だれも書き入れたことにしない', async () => {
          const f = await create();
          const a = file();
          const c = await published(f);
          await save(f, c.id, { body: image(a), filesWrittenBy: f.other.id });
          await save(f, c.id, { body: '外した', filesWrittenBy: f.other.id, version: 2 });
          await save(f, c.id, {
            body: image(a),
            version: 3,
            filesWrittenBy: null,
          });
          expect(await writersOf(f, c.id, a)).toEqual([f.other.id]);
        });
      });

      it('listWriters は、版を書いた人を 1 人ずつ返す。版がないか、ID の形が正しくなければ空', async () => {
        const f = await create();
        const c = await published(f);
        await publish(f, c.id, publication(f, c.id, { number: 2 }));
        expect(await f.repository.listWriters(c.id)).toEqual([f.owner.id]);
        await publish(f, c.id, {
          ...publication(f, c.id, { number: 3 }),
          revision: revision(f, { number: 3, authorId: f.other.id, trigger: 'publish' }),
        });
        expect((await f.repository.listWriters(c.id)).toSorted()).toEqual(
          [f.owner.id, f.other.id].toSorted(),
        );
        expect(await f.repository.listWriters(crypto.randomUUID())).toEqual([]);
        expect(await f.repository.listWriters('not-a-uuid')).toEqual([]);
      });

      it('複製のもとに書いた人も、listWriters に 1 人ずつ入る。版がないうちから、版を重ねたあとまで変わらない', async () => {
        const f = await create();
        const c = creation(f, {
          title: '題',
          inheritedWriterIds: [f.other.id, f.owner.id, f.other.id],
        });
        await f.repository.create(c);
        const both = [f.owner.id, f.other.id].toSorted();
        expect((await f.repository.listWriters(c.id)).toSorted()).toEqual(both);
        await publish(f, c.id, publication(f, c.id, { number: 1 }));
        expect((await f.repository.listWriters(c.id)).toSorted()).toEqual(both);
      });

      it('listAttachmentWriters は、ノートがないか ID の形が正しくなければ空', async () => {
        const f = await create();
        expect(await f.repository.listAttachmentWriters(crypto.randomUUID())).toEqual([]);
        expect(await f.repository.listAttachmentWriters('not-a-uuid')).toEqual([]);
      });

      it('どのノートも使っていないファイルと、ID の形が正しくないものは false', async () => {
        const f = await create();
        await published(f, { body: image(file()) });
        expect(await listed(f, file(), f.owner.id)).toBe(false);
        expect(await listed(f, 'not-a-uuid', f.owner.id)).toBe(false);
      });
    });

    describe('ほかのノートの添付を使うとき', () => {
      const image = (id: string) => `![図](/files/${id}/zu.png)`;
      /** 完全に消す予定の日時。purgeTrashed はほかのテストのノートも見るので、ほかのテストの予定と重ならない日時にする */
      const purgeAt = new Date('2004-01-01T00:00:00.000Z');
      const keepUntil = new Date('2999-01-01T00:00:00.000Z');
      const setAccess = (
        f: NoteRepositoryFixture,
        id: string,
        visibility: Visibility,
        trash: NoteAccessChange['trash'],
      ) =>
        f.repository.changeAccess(id, () => ({
          kind: 'write',
          change: {
            visibility,
            readerIds: [],
            coEditorIds: [],
            at,
            trash,
            share: null,
            events: [],
          },
        }));

      /** 元のノート（投稿者 owner のノート）。公開した版の数を数え、次に公開する版の番号を決める */
      interface Source {
        id: string;
        visibility: Visibility;
        revisions: number;
      }
      /** 元のノートを、ファイル file を下書きに書いて作る */
      const draft = async (f: NoteRepositoryFixture, file: string): Promise<Source> => {
        const c = creation(f, { title: '元', body: image(file), history: { kind: 'session' } });
        await f.repository.create(c);
        return { id: c.id, visibility: 'public', revisions: 0 };
      };
      /** 下書きを公開し直す */
      const republish = async (f: NoteRepositoryFixture, note: Source): Promise<Source> => {
        const number = note.revisions + 1;
        await publish(f, note.id, publication(f, note.id, { number }));
        return { ...note, revisions: number };
      };
      /** 公開して、公開範囲を visibility にする */
      const shown = async (
        f: NoteRepositoryFixture,
        file: string,
        note: Source | null,
        visibility: Visibility,
      ): Promise<Source> => {
        let current = note ?? (await draft(f, file));
        if (current.revisions === 0) current = await republish(f, current);
        await setAccess(f, current.id, visibility, null);
        return { ...current, visibility };
      };
      const created = (note: Source | null, word: string) => {
        if (note === null)
          throw new Error(`「${word}」の前に元のノートの状態（下書き・公開・非公開）を書く`);
        return note;
      };

      /**
       * REUSE_CASES の source の言葉ごとの操作。最初の言葉で元のノートを作り、2 つ目からの言葉を順に行う。
       * 「別のノートでも公開」だけは元のノートでなく、投稿者の別のノートを作って公開する
       */
      const sourceSteps: Record<
        ReuseSource,
        (f: NoteRepositoryFixture, file: string, note: Source | null) => Promise<Source>
      > = {
        下書き: async (f, file, note) => {
          if (note !== null) throw new Error('「下書き」は元のノートの最初の状態にだけ書ける');
          return draft(f, file);
        },
        公開: (f, file, note) => shown(f, file, note, 'public'),
        非公開: (f, file, note) => shown(f, file, note, 'private'),
        ゴミ箱: async (f, _file, note) => {
          const current = created(note, 'ゴミ箱');
          await setAccess(f, current.id, current.visibility, {
            deletedAt: at,
            purgeAfter: keepUntil,
          });
          return current;
        },
        戻す: async (f, _file, note) => {
          const current = created(note, '戻す');
          await setAccess(f, current.id, current.visibility, null);
          return current;
        },
        完全削除: async (f, _file, note) => {
          const current = created(note, '完全削除');
          await setAccess(f, current.id, current.visibility, {
            deletedAt: at,
            purgeAfter: purgeAt,
          });
          await f.repository.purgeTrashed(purgeAt, purgedEvents);
          return current;
        },
        外して公開し直す: async (f, _file, note) => {
          const current = created(note, '外して公開し直す');
          await f.repository.update(current.id, () => write(f, { title: '元', body: '外した' }));
          return republish(f, current);
        },
        別のノートでも公開: async (f, file, note) => {
          await shown(f, file, null, 'public');
          return created(note, '別のノートでも公開');
        },
      };

      /** REUSE_CASES の target の言葉ごとに、再利用者 other のノートに同じファイルを書く */
      const targetSteps: Record<
        ReuseTarget,
        (f: NoteRepositoryFixture, file: string) => Promise<void>
      > = {
        下書き: async (f, file) => {
          await f.repository.create(
            creation(f, {
              ownerId: f.other.id,
              title: '再利用',
              body: image(file),
              history: { kind: 'session' },
            }),
          );
        },
        公開: async (f, file) => {
          await published(f, { ownerId: f.other.id, body: image(file) });
        },
        非公開: async (f, file) => {
          const c = await published(f, { ownerId: f.other.id, body: image(file) });
          await setAccess(f, c.id, 'private', null);
        },
      };

      for (const { source, target, readers: expected } of REUSE_CASES) {
        it(`元のノート「${source.join(' → ')}」・再利用先「${target}」なら、読めるのは${expected.join('・')}`, async () => {
          const f = await create();
          const file = crypto.randomUUID();
          const attachments = new MemoryAttachmentRepository();
          const storageKey = `attachments/${file}`;
          await attachments.storageCleanups.reserve(storageKey, at);
          await attachments.create({
            id: file,
            uploaderId: f.owner.id,
            storageKey,
            filename: 'zu.png',
            contentType: 'image/png',
            imageSize: null,
            size: 1,
            sha256: '0'.repeat(64),
            createdAt: at,
          });
          let note: Source | null = null;
          for (const word of source) {
            note = await sourceSteps[word](f, file, note);
          }
          await targetSteps[target](f, file);

          const readers: Record<ReuseReader, string> = {
            投稿者: f.owner.id,
            再利用者: f.other.id,
            別の読者: crypto.randomUUID(),
          };
          const readable = await Promise.all(
            REUSE_READERS.map(async (reader) => {
              const viewer: Viewer = { kind: 'session', userId: readers[reader], role: 'member' };
              // ここで確かめるのはノートの本文での再利用だけで、ファイルを使うコメントはない
              const comments: Pick<CommentRepository, 'noteIdsUsingAttachment'> = {
                noteIdsUsingAttachment: async () => [],
              };
              const found = await getAttachment(
                {
                  attachments,
                  notes: f.repository,
                  comments: comments as CommentRepository,
                  settingGroups: new MemorySettingGroupRepository(new MemoryUserRepository()),
                  peerReviews: {
                    listSharing: async () => [],
                    usedAttachmentIds: async () => [],
                  },
                },
                viewer,
                file,
              );
              return found === null ? [] : [reader];
            }),
          );
          expect(readable.flat()).toEqual(expected);
        });
      }
    });
  });
}

/** 添付の再利用で、ファイルを読めるかを確かめる人 */
const REUSE_READERS = ['投稿者', '再利用者', '別の読者'] as const;
type ReuseReader = (typeof REUSE_READERS)[number];
type ReuseTarget = '下書き' | '公開' | '非公開';
type ReuseSource =
  ReuseTarget | 'ゴミ箱' | '戻す' | '完全削除' | '外して公開し直す' | '別のノートでも公開';

/**
 * ほかのノートの添付を使う（再利用する）ときに、だれがファイルを読めるか。
 * 投稿者はいつでも読める。ほかの人は、投稿者が自分で書き入れたノートのどれかが、その人に見せる本文でそのファイルを使っているあいだだけ読める。
 * 再利用した人のノートは数えない。
 *
 * - source: 投稿者のノートの最初の状態と、そのあとに順に行う操作。下書きは、まだ公開していないもの。非公開は、公開してから非公開にしたもの。
 *   「別のノートでも公開」だけは、投稿者が同じファイルを使う別のノートを公開すること
 * - target: 再利用する人のノートの状態
 * - readers: ファイルを読める人
 */
const REUSE_CASES: {
  source: readonly ReuseSource[];
  target: ReuseTarget;
  readers: readonly ReuseReader[];
}[] = [
  { source: ['下書き'], target: '下書き', readers: ['投稿者'] },
  { source: ['下書き'], target: '公開', readers: ['投稿者'] },
  { source: ['下書き'], target: '非公開', readers: ['投稿者'] },
  { source: ['公開'], target: '下書き', readers: REUSE_READERS },
  { source: ['公開'], target: '公開', readers: REUSE_READERS },
  { source: ['公開'], target: '非公開', readers: REUSE_READERS },
  { source: ['非公開'], target: '下書き', readers: ['投稿者'] },
  { source: ['非公開'], target: '公開', readers: ['投稿者'] },
  { source: ['非公開'], target: '非公開', readers: ['投稿者'] },
  { source: ['公開', '非公開', '公開'], target: '公開', readers: REUSE_READERS },
  { source: ['公開', 'ゴミ箱'], target: '公開', readers: ['投稿者'] },
  { source: ['公開', 'ゴミ箱', '戻す'], target: '公開', readers: REUSE_READERS },
  { source: ['公開', 'ゴミ箱', '完全削除'], target: '公開', readers: ['投稿者'] },
  { source: ['公開', '外して公開し直す'], target: '公開', readers: ['投稿者'] },
  { source: ['公開', '別のノートでも公開', '非公開'], target: '公開', readers: REUSE_READERS },
  {
    source: ['公開', '別のノートでも公開', 'ゴミ箱', '完全削除'],
    target: '公開',
    readers: REUSE_READERS,
  },
];
