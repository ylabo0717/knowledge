import { describe, expect, it } from 'vitest';
import type {
  DailyViewTotals,
  DayCount,
  NoteViewTotals,
  PeriodViewTotals,
} from '../domain/insights.js';
import type { NoteSummary, Viewer } from '../domain/note.js';
import type {
  CommentRepository,
  LikeRepository,
  NoteRepository,
  NoteViewRepository,
} from '../ports/index.js';
import { getMyInsights, getYearReview, rollupViews } from './insights.js';
import { memorySiteSettings } from './memory-site-settings.js';

/** UTC ではまだ 28 日だが、日本時間では 29 日の 0 時 5 分 */
const now = new Date('2026-11-28T15:05:00Z');

const unused = async (): Promise<never> => {
  throw new Error('この操作では使わない');
};

describe('rollupViews', () => {
  it.each([
    ['Asia/Tokyo', 'rollup 2026-11-28,2026-11-29'],
    ['America/New_York', 'rollup 2026-11-27,2026-11-28'],
  ])('全体設定の時間帯（%s）の昨日と今日を集計し直す', async (timeZone, expected) => {
    const calls: string[] = [];
    const views: NoteViewRepository = {
      record: unused,
      markRead: unused,
      markAllRead: unused,
      undoReadAll: unused,
      readNoteIds: unused,
      openedNoteIds: unused,
      deleteBefore: unused,
      removeAll: unused,
      changeOwner: unused,
      rollup: async (days) => {
        calls.push(`rollup ${days.join(',')}`);
      },
      ownerDailyTotals: unused,
      noteTotals: unused,
      periodTotals: unused,
      listReadNotes: unused,
    };

    await rollupViews({
      views,
      siteSettings: memorySiteSettings(timeZone),
      clock: { now: () => now },
    });
    expect(calls).toEqual([expected]);
  });
});

describe('getMyInsights', () => {
  const me: Viewer = { kind: 'token', userId: 'u-me', tokenId: 't-1', scopes: ['notes:read'] };

  const summary = (id: string): NoteSummary & { inherited: boolean } => ({
    inherited: false,
    id,
    owner: { id: 'u-me', handle: 'me', displayName: '自分', disabled: false },
    published: true,
    title: `題 ${id}`,
    number: 1,
    tags: [],
    emoji: null,
    aiGenerated: false,
    revision: 1,
    visibility: 'public',
    status: 'normal',
    createdByType: 'human',
    lastEditedByType: 'human',
    createdAt: now,
    updatedAt: now,
  });

  /** 渡したものを返し、受け取った引数を覚えておく接続口 */
  function setup(data: {
    revisions?: DayCount[];
    comments?: DayCount[];
    daily?: DailyViewTotals[];
    published?: ReturnType<typeof summary>[];
    totals?: Map<string, NoteViewTotals>;
    period?: PeriodViewTotals;
    likes?: Map<string, number>;
    commentCounts?: Map<string, number>;
    received?: number;
    backlinks?: Map<string, number>;
  }) {
    const asked: Record<string, unknown[]> = {};
    const ask =
      <T>(name: string, result: T) =>
      async (...args: unknown[]): Promise<T> => {
        asked[name] = args;
        return result;
      };
    const notes: NoteRepository = {
      create: unused,
      findById: unused,
      findDraft: unused,
      findDraftHead: unused,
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
      listOutgoingLinks: unused,
      listRelations: unused,
      listMentions: unused,
      findPublishedByTitles: unused,
      countBacklinks: ask('countBacklinks', data.backlinks ?? new Map()),
      listPublished: ask('listPublished', data.published ?? []),
      countHumanRevisionsByDay: ask('countHumanRevisionsByDay', data.revisions ?? []),
      listRevisions: unused,
      findRevision: unused,
      sharedPublishedRevisions: unused,
      isPublishedRevision: unused,
      update: unused,
      listOpenSessions: unused,
      closeSession: unused,
      publish: unused,
      changeAccess: unused,
      transferPreview: unused,
      transferNotes: unused,
      listTrash: unused,
      draftBodyStarts: unused,
      listDrafts: unused,
      listTaskNotes: unused,
      setAcceptsComments: unused,
      listOwnRestricted: unused,
      countOwn: unused,
      setPinned: unused,
      setRelationHidden: unused,
      findSuccessorStep: unused,
      setStatus: unused,
      purgeTrashed: unused,
      purgeTrashedNote: unused,
      listChanges: unused,
      usedAttachmentIds: unused,
      listAttachmentWriters: unused,
      listWriters: unused,
      latestChangeSeq: unused,
      latestChangeSeqs: unused,
      isAttachmentListedFor: unused,
      listTokenWrites: unused,
    };
    const likes: LikeRepository = {
      add: unused,
      remove: unused,
      count: unused,
      countMany: ask('countMany', data.likes ?? new Map()),
      countReceived: ask('countReceived', data.received ?? 0),
      removeAll: unused,
    };
    const comments: CommentRepository = {
      add: unused,
      findByIdempotencyKey: unused,
      findById: unused,
      findMany: unused,
      findHeads: unused,
      listPlaces: unused,
      versionOf: unused,
      listHtmlWithLinkCards: unused,
      noteIdsUsingAttachment: unused,
      usedAttachmentIds: unused,
      edit: unused,
      softDelete: unused,
      noteIdsCommentedBy: unused,
      countMany: ask('countComments', data.commentCounts ?? new Map()),
      countHumanByDay: ask('countHumanByDay', data.comments ?? []),
      like: unused,
      unlike: unused,
      likesOf: unused,
      removeAll: unused,
    };
    const views: NoteViewRepository = {
      record: unused,
      markRead: unused,
      markAllRead: unused,
      undoReadAll: unused,
      readNoteIds: unused,
      openedNoteIds: unused,
      deleteBefore: unused,
      removeAll: unused,
      changeOwner: unused,
      rollup: unused,
      ownerDailyTotals: ask('ownerDailyTotals', data.daily ?? []),
      noteTotals: ask('noteTotals', { totals: data.totals ?? new Map(), rollupStartedAt: null }),
      periodTotals: ask(
        'periodTotals',
        data.period ?? { readers: 0, aiReferences: 0, readersByNote: new Map() },
      ),
      listReadNotes: unused,
    };
    return {
      deps: {
        notes,
        likes,
        comments,
        views,
        siteSettings: memorySiteSettings(),
        clock: { now: () => now },
      },
      asked,
    };
  }

  it('引き継いだ3件は本人が始めたノートに含めない', async () => {
    const s = setup({
      published: ['a', 'b', 'c'].map((id) => ({
        ...summary(id),
        inherited: true,
        createdAt: id === 'b' ? new Date('2025-12-01T00:00:00Z') : now,
      })),
    });
    expect((await getMyInsights(s.deps, me)).inheritedCount).toBe(3);
    expect((await getYearReview(s.deps, me, 2026))?.inheritedCount).toBe(2);
    expect((await getYearReview(s.deps, me, 2025))?.inheritedCount).toBe(1);
  });

  it('草は、本人が人として作った版の数を、日本時間の今日を含む 365 日について、日の古い順に返す', async () => {
    const s = setup({
      revisions: [
        { day: '2026-11-29', count: 1 },
        { day: '2025-11-30', count: 2 },
        { day: '2026-03-01', count: 5 },
      ],
    });

    const insights = await getMyInsights(s.deps, me);
    expect(s.asked.countHumanRevisionsByDay).toEqual([
      'u-me',
      new Date('2025-11-30T00:00:00+09:00'),
      'Asia/Tokyo',
    ]);
    expect(insights.contributionPeriod).toEqual({ from: '2025-11-30', to: '2026-11-29' });
    expect(insights.contributions).toEqual([
      { day: '2025-11-30', count: 2 },
      { day: '2026-03-01', count: 5 },
      { day: '2026-11-29', count: 1 },
    ]);
  });

  it('時間帯を変えたら、草・月・昨日と今日は、その時間帯の日で数える', async () => {
    const s = setup({ published: [summary('n-1')] });
    const siteSettings = memorySiteSettings('America/New_York');
    // 東京では 12 月 1 日、ニューヨークでは 11 月 30 日
    const clock = { now: () => new Date('2026-12-01T02:00:00Z') };
    const insights = await getMyInsights({ ...s.deps, siteSettings, clock }, me);
    expect(insights.contributionPeriod).toEqual({ from: '2025-12-01', to: '2026-11-30' });
    expect(insights.months.at(-1)?.month).toBe('2026-11');
    const since = ['u-me', new Date('2025-12-01T05:00:00Z'), 'America/New_York'];
    expect(s.asked.countHumanRevisionsByDay).toEqual(since);
    expect(s.asked.countHumanByDay).toEqual(since);
    expect(s.asked.periodTotals).toEqual([['n-1'], { from: '2026-11-29', to: '2026-11-30' }]);
  });

  it('草は、人として作った版と、人として書いた削除していないコメントの数を、同じ期間で数えて日ごとに合わせる', async () => {
    const s = setup({
      revisions: [
        { day: '2026-11-29', count: 1 },
        { day: '2025-11-30', count: 2 },
      ],
      comments: [
        { day: '2026-03-01', count: 4 },
        { day: '2025-11-30', count: 3 },
      ],
    });

    const { contributions } = await getMyInsights(s.deps, me);
    expect(s.asked.countHumanByDay).toEqual([
      'u-me',
      new Date('2025-11-30T00:00:00+09:00'),
      'Asia/Tokyo',
    ]);
    expect(contributions).toEqual([
      { day: '2025-11-30', count: 5 },
      { day: '2026-03-01', count: 4 },
      { day: '2026-11-29', count: 1 },
    ]);
  });

  it('読者数の推移は、本人のノートの集計を月ごとに合わせ、日本時間の今月を含む 12 か月を古い順にすべて返す。集計のない月は 0', async () => {
    const s = setup({
      daily: [
        { day: '2026-11-29', readers: 2, aiReferences: 1 },
        { day: '2025-12-01', readers: 1, aiReferences: 0 },
        { day: '2026-11-01', readers: 3, aiReferences: 4 },
      ],
    });

    const { months } = await getMyInsights(s.deps, me);
    expect(s.asked.ownerDailyTotals).toEqual(['u-me', '2025-12-01']);
    expect(months).toHaveLength(12);
    expect(months.at(0)).toEqual({ month: '2025-12', readers: 1, aiReferences: 0 });
    expect(months.at(-1)).toEqual({ month: '2026-11', readers: 5, aiReferences: 5 });
    expect(months.slice(1, -1)).toEqual(
      [
        '2026-01',
        '2026-02',
        '2026-03',
        '2026-04',
        '2026-05',
        '2026-06',
        '2026-07',
        '2026-08',
        '2026-09',
        '2026-10',
      ].map((month) => ({ month, readers: 0, aiReferences: 0 })),
    );
  });

  it('ノートごとの数は、本人の公開したノートを並びのまま返し、集計・いいね・コメント・バックリンクを合わせる。ないものは 0', async () => {
    const [newer, older] = [summary('n-newer'), summary('n-older')];
    const s = setup({
      published: [newer, older],
      totals: new Map([['n-older', { readers: 7, readersToday: 1, views: 20, aiReferences: 2 }]]),
      likes: new Map([['n-newer', 3]]),
      commentCounts: new Map([['n-older', 4]]),
      backlinks: new Map([['n-older', 1]]),
    });

    const { notes } = await getMyInsights(s.deps, me);
    expect(s.asked.listPublished).toEqual(['u-me']);
    expect(s.asked.noteTotals).toEqual([['n-newer', 'n-older'], '2026-11-29']);
    expect(s.asked.countMany).toEqual([['n-newer', 'n-older']]);
    expect(s.asked.countComments).toEqual([['n-newer', 'n-older']]);
    // バックリンクは、読む画面の「このノートへのリンク」と同じく本人に並べるノートで数える
    expect(s.asked.countBacklinks).toEqual([['n-newer', 'n-older'], 'u-me']);
    expect(notes).toEqual([
      {
        note: newer,
        readersPending: false,
        readers: 0,
        readersToday: 0,
        views: 0,
        aiReferences: 0,
        likes: 3,
        comments: 0,
        backlinks: 0,
      },
      {
        note: older,
        readersPending: false,
        readers: 7,
        readersToday: 1,
        views: 20,
        aiReferences: 2,
        likes: 0,
        comments: 4,
        backlinks: 1,
      },
    ]);
  });

  describe('getYearReview', () => {
    const created = (id: string, createdAt: string): ReturnType<typeof summary> => ({
      ...summary(id),
      createdAt: new Date(createdAt),
    });
    /** 一覧と同じ並び（公開した日時の新しい順）の、本人の公開したノート。2026 年の前後は日本時間の 0 時で分ける */
    const published = [
      created('next', '2027-01-01T00:00:00+09:00'),
      created('last', '2026-12-31T23:59:59+09:00'),
      created('first', '2026-01-01T00:00:00+09:00'),
      created('before', '2025-12-31T23:59:59+09:00'),
      created('old', '2024-05-01T00:00:00+09:00'),
    ];
    /** 2026 年が終わり、2027 年 1 月 3 日になったところ */
    const later = { now: () => new Date('2027-01-03T12:00:00+09:00') };
    const readBy = (counts: Record<string, number>): PeriodViewTotals => ({
      readers: 9,
      aiReferences: 4,
      readersByNote: new Map(Object.entries(counts)),
    });

    it('その年の日本時間の 1 月 1 日から 12 月 31 日までを、本人の公開したノートすべてについて数える', async () => {
      const s = setup({ published, period: readBy({ first: 9 }), received: 5 });
      const review = await getYearReview({ ...s.deps, clock: later }, me, 2026);

      expect(review).toMatchObject({
        period: { from: '2026-01-01', to: '2026-12-31' },
        readers: 9,
        aiReferences: 4,
        likes: 5,
      });
      const ids = published.map((n) => n.id);
      expect(s.asked.periodTotals).toEqual([ids, { from: '2026-01-01', to: '2026-12-31' }]);
      // いいねは、自分で付けたものを数えない
      expect(s.asked.countReceived).toEqual([
        ids,
        {
          from: new Date('2026-01-01T00:00:00+09:00'),
          until: new Date('2027-01-01T00:00:00+09:00'),
          except: 'u-me',
        },
      ]);
    });

    it('ノートは、その年（日本時間）に作ったものだけを、一覧の並びのまま返す', async () => {
      const s = setup({ published });
      const review = await getYearReview({ ...s.deps, clock: later }, me, 2026);
      expect(review?.notes.map((n) => n.id)).toEqual(['last', 'first']);
    });

    it('草は、その年の日だけを数える。版とコメントを日ごとに合わせ、日の古い順に返す', async () => {
      const s = setup({
        revisions: [
          { day: '2027-01-01', count: 7 },
          { day: '2026-12-31', count: 1 },
          { day: '2026-01-01', count: 2 },
        ],
        comments: [
          { day: '2026-01-01', count: 3 },
          { day: '2027-01-02', count: 7 },
        ],
      });
      const review = await getYearReview({ ...s.deps, clock: later }, me, 2026);
      const since = ['u-me', new Date('2026-01-01T00:00:00+09:00'), 'Asia/Tokyo'];
      expect(s.asked.countHumanRevisionsByDay).toEqual(since);
      expect(s.asked.countHumanByDay).toEqual(since);
      expect(review?.contributions).toEqual([
        { day: '2026-01-01', count: 5 },
        { day: '2026-12-31', count: 1 },
      ]);
    });

    it('よく読まれたノートは、読んだ人の多い順に 3 件まで。同じ数なら一覧の並びにし、読まれていないノートは並べない', async () => {
      const top = async (counts: Record<string, number>) => {
        const s = setup({ published, period: readBy(counts) });
        const review = await getYearReview({ ...s.deps, clock: later }, me, 2026);
        return review?.topNotes.map(({ note, readers }) => [note.id, readers]);
      };
      expect(await top({ old: 2, before: 5, first: 2, last: 2 })).toEqual([
        ['before', 5],
        ['last', 2],
        ['first', 2],
      ]);
      expect(await top({ first: 1 })).toEqual([['first', 1]]);
      expect(await top({})).toEqual([]);
    });

    it('長く読まれているノートは、その年より前に作ったノートのうち、読んだ人のいちばん多いもの。なければ null', async () => {
      const longRead = async (counts: Record<string, number>) => {
        const s = setup({ published, period: readBy(counts) });
        const review = await getYearReview({ ...s.deps, clock: later }, me, 2026);
        return review?.longRead && [review.longRead.note.id, review.longRead.readers];
      };
      expect(await longRead({ first: 9, before: 3, old: 4 })).toEqual(['old', 4]);
      expect(await longRead({ before: 3, old: 3 })).toEqual(['before', 3]);
      expect(await longRead({ first: 9, last: 2 })).toBeNull();
    });

    it('まだ来ていない年は null。何もない年は、0 と空で返す', async () => {
      const s = setup({ published: [] });
      const deps = { ...s.deps, clock: later };
      expect(await getYearReview(deps, me, 2028)).toBeNull();
      expect(await getYearReview(deps, me, 2020)).toEqual({
        period: { from: '2020-01-01', to: '2020-12-31' },
        inheritedCount: 0,
        notes: [],
        readers: 0,
        aiReferences: 0,
        likes: 0,
        contributions: [],
        topNotes: [],
        longRead: null,
      });
    });
  });
});
