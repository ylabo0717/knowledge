import { describe, expect, it } from 'vitest';
import type { StoredComment } from '../domain/comment.js';
import type { DomainEvent } from '../domain/event.js';
import type { Note } from '../domain/note.js';
import type { FeedKind } from '../domain/revision.js';
import type { SearchAttachment } from '../domain/search.js';
import type {
  AttachmentRepository,
  BookmarkRepository,
  CommentRepository,
  EventOutbox,
  FailedDelivery,
  FeedRepository,
  LikeRepository,
  NewFeedItem,
  NoteRepository,
  NoteViewRepository,
  NotificationRepository,
  SearchIndex,
  User,
} from '../ports/index.js';
import { deliverEvents, purgeDeliveredEvents } from './events.js';

const at = new Date('2026-11-26T10:00:00+09:00');

const note = (id: string): Note => ({
  readerIds: [],
  coEditorIds: [],
  id,
  owner: { id: 'u-owner', handle: 'owner', displayName: '持ち主', disabled: false },
  published: true,
  title: `題 ${id}`,
  number: 1,
  tags: [],
  emoji: null,
  aiGenerated: false,
  visibility: 'public',
  status: 'normal',
  createdByType: 'agent',
  lastEditedByType: 'agent',
  createdAt: at,
  updatedAt: at,
  firstPublishedAt: at,
  body: '本文',
  renderedHtml: '<p>本文</p>',
  headings: [],
  revision: 1,
  deletedAt: null,
  acceptsComments: true,
  successorId: null,
});

const person = (id: string): User => ({
  id,
  handle: id,
  displayName: id,
  email: `${id}@mail.example.com`,
  role: 'member',
  disabled: false,
  pending: false,
  editorMode: null,
  locale: null,
  notificationMails: {
    published: 'all',
    shared: true,
    invited: true,
    comment: true,
    reply: true,
    mention: true,
    like: true,
    link: true,
    weekly: true,
  },
  avatarId: null,
  profileConfirmed: true,
  siteGuideSeen: true,
  introduction: { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null },
  pickedNoteIds: [],
});

const published = (noteId: string, feed: FeedKind | null = null): DomainEvent => ({
  type: 'note.published',
  noteId,
  revisionId: `r-${noteId}`,
  feed,
  authorType: 'agent',
  firstPost: false,
  shared: true,
  at: at.toISOString(),
});

const revisionCreated = (noteId: string): DomainEvent => ({
  type: 'note.revision_created',
  noteId,
  revisionId: `r-${noteId}`,
});

/**
 * 記録した順に limit 件ずつ渡すアウトボックス。失敗したイベントは 1 分後まで渡さない。
 * 順序の鍵と隔離は、アウトボックスの共通テストと packages/adapters の配信のテストで確かめる
 */
function outboxOf(events: DomainEvent[]): Pick<EventOutbox, 'deliver'> {
  const waiting = events.map((event) => ({ event, retryAt: at }));
  return {
    deliver: async (limit, now, handle) => {
      const failed: FailedDelivery[] = [];
      let delivered = 0;
      for (const entry of waiting.filter((e) => e.retryAt <= now).slice(0, limit)) {
        try {
          await handle(entry.event);
          waiting.splice(waiting.indexOf(entry), 1);
          delivered++;
        } catch {
          entry.retryAt = new Date(now.getTime() + 60_000);
          failed.push({
            id: `e-${events.indexOf(entry.event)}`,
            event: entry.event,
            attempts: 1,
            reason: 'Error',
            nextAttemptAt: entry.retryAt,
          });
        }
      }
      return { delivered, failed };
    },
  };
}

/** linked は、どのノートからもリンクしているノート。mentioned は、どのノートの本文でも呼んでいる人の ID */
function setup(
  notes: Note[],
  events: DomainEvent[],
  {
    linked = [],
    mentioned = [],
    commentHtml = [],
  }: { linked?: Note[]; mentioned?: string[]; commentHtml?: string[] } = {},
) {
  const indexed: string[] = [];
  const removed: string[] = [];
  const indexedAttachments: SearchAttachment[] = [];
  const removedAttachments: string[] = [];
  const added: NewFeedItem[] = [];
  const likesRemoved: string[] = [];
  const commentsRemoved: string[] = [];
  const suggestionsRemoved: string[] = [];
  const reviewsRemoved: string[] = [];
  const peerReviewsRemoved: string[] = [];
  const bookmarksRemoved: string[] = [];
  const mutesRemoved: string[] = [];
  const viewsRemoved: string[] = [];
  /** カードを置き換えたノートと URL */
  const linkCards: [noteId: string, urls: string[], rereads: boolean][] = [];
  const viewsOwners: [noteId: string, ownerId: string][] = [];
  const reserved: string[] = [];
  const notified: Parameters<NotificationRepository['add']>[0] = [];
  const unused = async (): Promise<never> => {
    throw new Error('この操作では使わない');
  };
  const noteRepository: NoteRepository = {
    create: unused,
    findById: async (id) => notes.find((n) => n.id === id) ?? null,
    findDraft: async () => null,
    findDraftHead: async () => null,
    list: unused,
    findSummaries: unused,
    findOwnedIds: unused,
    findLinkPreviews: unused,
    findRevisionNumbers: unused,
    hasSharedNotes: unused,
    listOwnDraftsAfter: unused,
    listPublicAfter: unused,
    findPublishedBodies: unused,
    countTags: unused,
    latestPublicLink: unused,
    listIds: unused,
    listAuthors: unused,
    resolveLinks: unused,
    listBacklinks: unused,
    listRelations: async () => [],
    listOutgoingLinks: async () => linked.map((n) => ({ note: n, revision: 1, context: null })),
    listMentions: async () => mentioned.map((userId) => ({ userId, sentence: '' })),
    findPublishedByTitles: unused,
    countBacklinks: unused,
    listPublished: unused,
    countHumanRevisionsByDay: unused,
    listRevisions: unused,
    findRevision: async () => null,
    sharedPublishedRevisions: unused,
    isPublishedRevision: unused,
    usedAttachmentIds: unused,
    listAttachmentWriters: async () => [],
    listWriters: async () => [],
    isAttachmentListedFor: unused,
    listTokenWrites: unused,
    update: unused,
    listOpenSessions: unused,
    setAcceptsComments: unused,
    closeSession: unused,
    publish: unused,
    changeAccess: unused,
    transferPreview: unused,
    transferNotes: unused,
    listTrash: unused,
    draftBodyStarts: unused,
    listDrafts: unused,
    listTaskNotes: unused,
    listOwnRestricted: unused,
    countOwn: unused,
    setPinned: unused,
    setRelationHidden: unused,
    findSuccessorStep: unused,
    setStatus: unused,
    purgeTrashed: unused,
    purgeTrashedNote: unused,
    listChanges: unused,
    latestChangeSeq: unused,
    latestChangeSeqs: unused,
  };
  const search: SearchIndex = {
    findByErrorCode: unused,
    upsert: async (d) => {
      indexed.push(d.noteId);
    },
    remove: async (id) => {
      removed.push(id);
    },
    upsertAttachment: async (attachment) => {
      indexedAttachments.push(attachment);
    },
    removeAttachment: async (id) => {
      removedAttachments.push(id);
    },
    search: unused,
  };
  // 中身を読み終えた PDF が 1 つだけある添付のモジュール
  const attachments: Pick<AttachmentRepository, 'findById' | 'findContent' | 'findText'> = {
    findById: async (id) =>
      id === 'a-pdf'
        ? {
            id,
            uploaderId: 'u-owner',
            storageKey: `attachments/${id}`,
            filename: '測定表.pdf',
            contentType: 'application/pdf',
            size: 100,
            sha256: '0'.repeat(64),
            imageSize: null,
            createdAt: at,
          }
        : null,
    findContent: async () => ({
      status: 'read',
      textLength: 6,
      pdf: {
        pageCount: 1,
        cover: { storageKey: 'cover', contentType: 'image/webp', width: 480, height: 600 },
      },
    }),
    findText: async () => 'E-1234',
  };
  const feed: FeedRepository = {
    add: async (item) => {
      added.push(item);
    },
    list: unused,
  };
  const likes: LikeRepository = {
    add: unused,
    remove: unused,
    count: unused,
    countMany: unused,
    countReceived: unused,
    removeAll: async (noteId) => {
      likesRemoved.push(noteId);
    },
  };
  const comments: CommentRepository = {
    add: unused,
    findByIdempotencyKey: unused,
    findById: unused,
    findMany: unused,
    findHeads: unused,
    listPlaces: unused,
    versionOf: unused,
    listHtmlWithLinkCards: async () => commentHtml,
    noteIdsUsingAttachment: unused,
    usedAttachmentIds: unused,
    edit: unused,
    softDelete: unused,
    noteIdsCommentedBy: unused,
    countMany: unused,
    countHumanByDay: unused,
    like: unused,
    unlike: unused,
    likesOf: unused,
    removeAll: async (noteId) => {
      commentsRemoved.push(noteId);
    },
  };
  const suggestions = {
    find: async () => null,
    removeAll: async (noteId: string) => {
      suggestionsRemoved.push(noteId);
    },
  };
  const reviews = {
    removeAll: async (noteId: string) => {
      reviewsRemoved.push(noteId);
    },
  };
  const peerReviews = {
    removeAll: async (noteId: string) => {
      peerReviewsRemoved.push(noteId);
    },
  };
  const bookmarks: BookmarkRepository = {
    add: unused,
    remove: unused,
    has: unused,
    hasMany: unused,
    review: unused,
    findMany: unused,
    noteIdsOf: unused,
    list: unused,
    taskMarks: unused,
    changeTaskMarks: unused,
    removeAll: async (noteId) => {
      bookmarksRemoved.push(noteId);
    },
  };
  const views: NoteViewRepository = {
    record: unused,
    markRead: unused,
    markAllRead: unused,
    undoReadAll: unused,
    deleteBefore: unused,
    readNoteIds: unused,
    openedNoteIds: unused,
    removeAll: async (noteId) => {
      viewsRemoved.push(noteId);
    },
    changeOwner: async (noteId, ownerId) => {
      viewsOwners.push([noteId, ownerId]);
    },
    rollup: unused,
    ownerDailyTotals: unused,
    noteTotals: unused,
    periodTotals: unused,
    listReadNotes: unused,
  };
  const notifications: NotificationRepository = {
    add: async (n) => {
      notified.push(...n);
    },
    listNotifiedLinks: async () => [],
    listNotified: async () => [],
    listPending: unused,
    findPending: unused,
    listPendingLikes: unused,
    expirePending: unused,
    deletePublished: unused,
    postpone: unused,
    finish: unused,
    list: unused,
    markSeen: unused,
    markRead: unused,
    markKeyRead: unused,
  };
  return {
    deps: {
      outbox: outboxOf(events),
      notes: noteRepository,
      search,
      attachments,
      semantic: {
        reserve: async (noteId: string) => {
          reserved.push(noteId);
        },
      },
      feed,
      likes,
      bookmarks,
      follows: {
        removeNote: async (noteId: string) => {
          mutesRemoved.push(noteId);
        },
        findAudience: async () => ({ followerIds: [], muterIds: [] }),
      },
      comments,
      suggestions,
      reviews,
      peerReviews,
      views,
      linkCards: {
        replaceNote: async (
          noteId: string,
          urls: string[],
          { staleBefore }: { staleBefore: Date | null },
        ) => {
          linkCards.push([noteId, urls, staleBefore !== null]);
        },
      },
      webOrigin: 'https://knowledge.example.com',
      notifications,
      users: {
        findById: async (id: string) => person(id),
        listActiveMailChoices: async () => [person('u-owner'), person('u-reader')],
      },
      ids: { newId: () => `id-${notified.length + 1}` },
      clock: { now: () => at },
    },
    notified,
    indexed,
    indexedAttachments,
    removedAttachments,
    removed,
    added,
    likesRemoved,
    commentsRemoved,
    suggestionsRemoved,
    reviewsRemoved,
    peerReviewsRemoved,
    bookmarksRemoved,
    mutesRemoved,
    viewsRemoved,
    viewsOwners,
    linkCards,
    reserved,
  };
}

const slot = (url: string) => `<p class="link-card-slot"><a href="${url}">${url}</a></p>`;

describe('deliverEvents', () => {
  it('公開したイベントを受けて、そのノートの索引を公開中の版に合わせ、配った数を返す', async () => {
    const s = setup([note('n-1')], [published('n-1'), published('n-gone')]);
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 2, failed: [] });
    expect(s.indexed).toEqual(['n-1']);
    expect(s.removed).toEqual(['n-gone']);
  });

  it('版ができただけのイベントでは、索引もフィードも変えない（下書きの版は見せない）', async () => {
    const s = setup([note('n-1')], [revisionCreated('n-1')]);
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 1, failed: [] });
    expect(s.indexed).toEqual([]);
    expect(s.removed).toEqual([]);
    expect(s.added).toEqual([]);
  });

  it('フィードに流す公開のイベントを受けて、公開した版・種類・書いた人の種類・時刻の項目をフィードに足す', async () => {
    const s = setup(
      [note('n-1'), note('n-2'), note('n-3')],
      [published('n-1', 'new'), published('n-2'), published('n-3', 'update')],
    );
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 3, failed: [] });
    expect(s.added).toEqual([
      {
        revisionId: 'r-n-1',
        noteId: 'n-1',
        kind: 'new',
        authorType: 'agent',
        firstPost: false,
        shared: true,
        at,
      },
      {
        revisionId: 'r-n-3',
        noteId: 'n-3',
        kind: 'update',
        authorType: 'agent',
        firstPost: false,
        shared: true,
        at,
      },
    ]);
    // 索引は、フィードに流すかによらず作り直す
    expect(s.indexed).toEqual(['n-1', 'n-2', 'n-3']);
  });

  it('公開範囲の変更・ゴミ箱へ移す・戻すのイベントを受けて、そのノートの索引をいまの状態に合わせる。フィードは変えない', async () => {
    const s = setup(
      [note('n-private'), { ...note('n-trashed'), deletedAt: at }, note('n-restored')],
      [
        { type: 'note.visibility_changed', noteId: 'n-private' },
        { type: 'note.trashed', noteId: 'n-trashed' },
        { type: 'note.restored', noteId: 'n-restored' },
        // 完全に消えたあとに届いたイベント
        { type: 'note.trashed', noteId: 'n-gone' },
      ],
    );
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 4, failed: [] });
    expect(s.indexed).toEqual(['n-private', 'n-restored']);
    expect(s.removed).toEqual(['n-trashed', 'n-gone']);
    expect(s.added).toEqual([]);
  });

  it('持ち主が替わったイベントを受けて、そのノートの索引を作り直し、閲覧の記録をいまの持ち主のものにする。埋め込みと通知は作らず、フィードは変えない', async () => {
    const events: DomainEvent[] = ['n-1', 'n-purged'].map((noteId) => ({
      type: 'note.owner_changed',
      noteId,
    }));
    const s = setup([note('n-1')], events);
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 2, failed: [] });
    expect(s.indexed).toEqual(['n-1']);
    expect(s.viewsOwners).toEqual([['n-1', note('n-1').owner.id]]);
    expect(s.reserved).toEqual([]);
    expect(s.added).toEqual([]);
  });

  it('「この情報は古い」の印を変えたイベントを受けて、そのノートの索引だけを作り直す。埋め込みと通知は作らず、フィードは変えない', async () => {
    const s = setup([note('n-1')], [{ type: 'note.status_changed', noteId: 'n-1' }]);
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 1, failed: [] });
    expect(s.indexed).toEqual(['n-1']);
    expect(s.reserved).toEqual([]);
    expect(s.added).toEqual([]);
  });

  it('完全削除のイベントを受けて、そのノートのいいね・コメント・修正提案・レビューの依頼・ブックマーク・ミュート・閲覧の記録・リンクのカードを消す。索引とフィードは変えない（索引はゴミ箱に移したときに外している）', async () => {
    const s = setup([], [{ type: 'note.purged', noteId: 'n-purged' }]);
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 1, failed: [] });
    expect(s.likesRemoved).toEqual(['n-purged']);
    expect(s.commentsRemoved).toEqual(['n-purged']);
    expect(s.suggestionsRemoved).toEqual(['n-purged']);
    expect(s.reviewsRemoved).toEqual(['n-purged']);
    expect(s.peerReviewsRemoved).toEqual(['n-purged']);
    expect(s.bookmarksRemoved).toEqual(['n-purged']);
    expect(s.mutesRemoved).toEqual(['n-purged']);
    expect(s.viewsRemoved).toEqual(['n-purged']);
    expect(s.linkCards).toEqual([['n-purged', [], true]]);
    expect(s.indexed).toEqual([]);
    expect(s.removed).toEqual([]);
    expect(s.added).toEqual([]);
  });

  it('公開・公開範囲の変更・ゴミ箱への出し入れ・完全削除のイベントを受けて、そのノートの埋め込みを予約する（推論は待たない）', async () => {
    const s = setup(
      [note('n-1')],
      [
        published('n-1'),
        { type: 'note.visibility_changed', noteId: 'n-2' },
        { type: 'note.trashed', noteId: 'n-3' },
        { type: 'note.restored', noteId: 'n-4' },
        { type: 'note.purged', noteId: 'n-5' },
      ],
    );
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 5, failed: [] });
    expect(s.reserved).toEqual(['n-1', 'n-2', 'n-3', 'n-4', 'n-5']);
  });

  it('版ができた・コメント・いいね・添付の中身を読めたイベントでは、埋め込みを予約しない', async () => {
    const s = setup(
      [note('n-1')],
      [
        revisionCreated('n-1'),
        { type: 'note.liked', noteId: 'n-1', userId: 'u-bob' },
        { type: 'attachment.content_read', attachmentId: 'a-pdf' },
      ],
    );
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 3, failed: [] });
    expect(s.reserved).toEqual([]);
  });

  it('公開のイベントを受けて、そのノートのリンクのカードを、いまの公開中の版にある URL に合わせる', async () => {
    const html = [
      slot('https://a.example.com/?q=1&#x26;r=2#top'),
      slot('https://knowledge.example.com/books/1'),
      '<p><a href="https://b.example.com/">文の中</a></p>',
    ].join('');
    const s = setup(
      [{ ...note('n-1'), renderedHtml: html }],
      [published('n-1'), published('n-gone'), { type: 'note.visibility_changed', noteId: 'n-1' }],
    );
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 3, failed: [] });
    expect(s.linkCards).toEqual([
      ['n-1', ['https://a.example.com/?q=1&r=2'], true],
      ['n-gone', [], true],
    ]);
  });

  it('コメントの書き込み・編集・削除のイベントを受けて、そのノートのリンクのカードを、本文といまのコメントにある URL に合わせる。前に読めなかったページは読み直さない', async () => {
    for (const type of ['comment.posted', 'comment.edited', 'comment.deleted'] as const) {
      const s = setup(
        [{ ...note('n-1'), renderedHtml: slot('https://a.example.com/') }],
        [{ type, noteId: 'n-1', commentId: 'c-1' }],
        { commentHtml: [slot('https://b.example.com/')] },
      );
      const comments = { ...s.deps.comments, findById: async () => null };
      expect(await deliverEvents({ ...s.deps, comments })).toEqual({ delivered: 1, failed: [] });
      expect(s.linkCards).toEqual([
        ['n-1', ['https://a.example.com/', 'https://b.example.com/'], false],
      ]);
    }
  });

  it('1 回で配りきれないほどたまっていても、尽きるまで配る', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `n-${i}`);
    const s = setup(
      ids.map(note),
      ids.map((id) => published(id)),
    );
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 250, failed: [] });
    expect(s.indexed).toEqual(ids);
  });

  it('止めるよう頼まれたら、取り出した分を配り終えて返り、残りは次の回が配る', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `n-${i}`);
    const s = setup(
      ids.map(note),
      ids.map((id) => published(id)),
    );
    expect(await deliverEvents({ ...s.deps, stopping: { aborted: true } })).toEqual({
      delivered: 100,
      failed: [],
    });
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 150, failed: [] });
    expect(s.indexed).toEqual(ids);
  });

  it('いいねのイベントを受けて、ノートの持ち主への通知を作る', async () => {
    const s = setup([note('n-1')], [{ type: 'note.liked', noteId: 'n-1', userId: 'u-bob' }]);
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 1, failed: [] });
    expect(s.notified).toEqual([
      {
        id: 'id-1',
        key: 'like:n-1:u-bob',
        recipientId: 'u-owner',
        kind: 'like',
        noteId: 'n-1',
        actorId: 'u-bob',
        commentId: null,
        linkedNoteIds: null,
        suggestionId: null,
        at,
      },
    ]);
  });

  it('コメントへのいいねのイベントを受けて、コメントを書いた人への通知を作る', async () => {
    const s = setup(
      [note('n-1')],
      [{ type: 'comment.liked', noteId: 'n-1', commentId: 'c-1', userId: 'u-bob' }],
    );
    const comments = {
      ...s.deps.comments,
      findById: async (id: string): Promise<StoredComment> => ({
        id,
        noteId: 'n-1',
        parentId: null,
        author: { id: 'u-carol', handle: 'carol', displayName: 'carol', disabled: false },
        authorType: 'human',
        body: '助かりました',
        html: '<p>助かりました</p>',
        mentionedUserIds: [],
        quote: null,
        createdAt: at,
        editedAt: null,
        version: 0,
        deletedAt: null,
      }),
    };
    expect(await deliverEvents({ ...s.deps, comments })).toEqual({ delivered: 1, failed: [] });
    expect(s.notified).toMatchObject([
      { recipientId: 'u-carol', kind: 'like', noteId: 'n-1', commentId: 'c-1', actorId: 'u-bob' },
    ]);
  });

  it('公開と公開範囲の変更のイベントを受けて、リンクしたノートの持ち主への通知を作る', async () => {
    const target = {
      ...note('n-target'),
      owner: { id: 'u-bob', handle: 'bob', displayName: 'bob', disabled: false },
    };
    for (const event of [
      published('n-1'),
      { type: 'note.visibility_changed', noteId: 'n-1' } as const,
    ]) {
      const s = setup([note('n-1')], [event], { linked: [target] });
      expect(await deliverEvents(s.deps)).toEqual({ delivered: 1, failed: [] });
      expect(s.notified).toMatchObject([
        { recipientId: 'u-bob', kind: 'link', noteId: 'n-1', linkedNoteIds: ['n-target'] },
      ]);
    }
  });

  it('初めてほかの人に見せたイベントを受けて、ほかの人への通知だけを作る。公開と公開範囲の変更のイベントだけでは作らない', async () => {
    const s = setup(
      [note('n-1')],
      [published('n-1'), { type: 'note.visibility_changed', noteId: 'n-1' }],
    );
    await deliverEvents(s.deps);
    expect(s.notified).toEqual([]);
    const first = setup([note('n-1')], [{ type: 'note.first_shared', noteId: 'n-1' }]);
    await deliverEvents(first.deps);
    expect(first.notified.map((n) => [n.recipientId, n.kind, n.key])).toEqual([
      ['u-reader', 'published', 'published:n-1:u-reader'],
    ]);
    expect(first.indexed).toEqual([]);
    expect(first.reserved).toEqual([]);
  });

  it('公開・公開範囲の変更・ゴミ箱から戻すイベントを受けて、本文で呼んだ人への通知を作る', async () => {
    for (const event of [
      published('n-1'),
      { type: 'note.visibility_changed', noteId: 'n-1' } as const,
      { type: 'note.restored', noteId: 'n-1' } as const,
    ]) {
      const s = setup([note('n-1')], [event], { mentioned: ['u-bob'] });
      expect(await deliverEvents(s.deps)).toEqual({ delivered: 1, failed: [] });
      expect(s.notified).toMatchObject([
        { recipientId: 'u-bob', kind: 'mention', noteId: 'n-1', actorId: 'u-owner' },
      ]);
    }
  });

  it('添付の中身を読めたイベントを受けて、その文字を索引に入れる。ノートの索引とフィードは変えない', async () => {
    const s = setup([note('n-1')], [{ type: 'attachment.content_read', attachmentId: 'a-pdf' }]);
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 1, failed: [] });
    expect(s.indexedAttachments).toEqual([
      { attachmentId: 'a-pdf', filename: '測定表.pdf', text: 'E-1234' },
    ]);
    expect(s.indexed).toEqual([]);
    expect(s.added).toEqual([]);
  });

  it('添付を消したイベントを受けて、その文字を索引から外す', async () => {
    const s = setup([], [{ type: 'attachment.deleted', attachmentId: 'a-pdf' }]);
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 1, failed: [] });
    expect(s.removedAttachments).toEqual(['a-pdf']);
  });

  it('配るものがなければ 0', async () => {
    const s = setup([], []);
    expect(await deliverEvents(s.deps)).toEqual({ delivered: 0, failed: [] });
  });

  it('受け取る側が失敗し続けるイベントがあっても、投げずにほかのイベントを配り、失敗を返す', async () => {
    const s = setup(
      [note('n-b')],
      [
        { type: 'note.trashed', noteId: 'n-a' },
        { type: 'note.visibility_changed', noteId: 'n-b' },
      ],
    );
    s.deps.search.remove = async () => {
      throw new Error('索引から外せない');
    };
    const failure = {
      event: { type: 'note.trashed', noteId: 'n-a' },
      attempts: 1,
      reason: 'Error',
    };
    expect(await deliverEvents(s.deps)).toMatchObject({ delivered: 1, failed: [failure] });
    expect(s.indexed).toEqual(['n-b']);
  });

  it('1 回の取り出しがすべて失敗しても、残りのイベントを尽きるまで配る', async () => {
    const bad = Array.from({ length: 100 }, (_, i) => `bad-${i}`);
    const s = setup(
      [note('n-b')],
      [...bad.map((noteId): DomainEvent => ({ type: 'note.trashed', noteId })), published('n-b')],
    );
    s.deps.search.remove = async () => {
      throw new Error('索引から外せない');
    };
    const result = await deliverEvents(s.deps);
    expect(result.delivered).toBe(1);
    expect(result.failed).toHaveLength(100);
    expect(s.indexed).toEqual(['n-b']);
  });

  it('アウトボックスそのものが使えなければ（DB の障害）、投げる', async () => {
    const s = setup([], []);
    const failure = new Error('DB につながらない');
    s.deps.outbox.deliver = async () => {
      throw failure;
    };
    await expect(deliverEvents(s.deps)).rejects.toBe(failure);
  });
});

describe('purgeDeliveredEvents', () => {
  it('配り終えて 30 日たったイベントを消し、消した数を返す', async () => {
    const asked: Date[] = [];
    const outbox = {
      deleteDelivered: async (before: Date) => {
        asked.push(before);
        return 3;
      },
    };
    const clock = { now: () => new Date('2026-12-31T10:00:00+09:00') };
    expect(await purgeDeliveredEvents({ outbox, clock })).toBe(3);
    expect(asked).toEqual([new Date('2026-12-01T10:00:00+09:00')]);
  });
});
