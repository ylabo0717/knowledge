import { describe, expect, it } from 'vitest';
import type { NoteSummary, Viewer } from '../domain/note.js';
import { tagKey } from '../domain/tag.js';
import type { FeedCursor, FeedItem, FeedPage, Muted, NoteRepository } from '../ports/index.js';
import { listFeed } from './feed.js';

const at = new Date('2026-11-26T10:00:00+09:00');
const minutes = (n: number) => new Date(at.getTime() + n * 60_000);

const viewer: Viewer = { kind: 'session', userId: 'u-reader', role: 'member' };

const summary = (id: string, revision = 1): NoteSummary => ({
  id,
  owner: { id: 'u-owner', handle: 'owner', displayName: '持ち主', disabled: false },
  published: true,
  title: `題 ${id}`,
  number: 1,
  tags: [],
  emoji: null,
  aiGenerated: false,
  revision,
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: at,
  updatedAt: at,
});

const item = (
  noteId: string,
  revisionId: string,
  seq: number,
  over: Partial<FeedItem> = {},
): FeedItem => ({
  revisionId,
  noteId,
  kind: 'new',
  authorType: 'human',
  firstPost: false,
  shared: true,
  at,
  seq,
  ...over,
});

/** 公開中の版。ノートの ID ごとに、その番号と、公開したときに作った書き出し（作る前に公開した版は null） */
type Published = Record<
  string,
  { revision: number; excerpt: string | null; note?: Partial<NoteSummary> }
>;

/**
 * フィードの項目の page（配列なら読むたびに次のページ）を返し、published のノートを読む人に並べるとする依存。版の ID は numbers の番号を持つ。
 * 受け取った条件を覚えておく
 */
function setup(
  page: FeedPage | FeedPage[],
  published: Published,
  numbers: Record<string, number> = {},
) {
  const pages = [page].flat();
  const feedQueries: { after?: FeedCursor; limit: number }[] = [];
  const summaryQueries: { ids: string[]; readableBy: string }[] = [];
  const revisionQueries: string[][] = [];
  const unused = async (): Promise<never> => {
    throw new Error('この操作では使わない');
  };
  const notes: NoteRepository = {
    create: unused,
    findById: unused,
    findDraft: unused,
    findDraftHead: unused,
    list: unused,
    findSummaries: unused,
    findOwnedIds: unused,
    findLinkPreviews: async (ids, readableBy) => {
      summaryQueries.push({ ids, readableBy });
      // 順番は決めないので、逆に返す
      return ids
        .flatMap((id) => {
          const p = published[id];
          return p ? [{ note: { ...summary(id, p.revision), ...p.note }, excerpt: p.excerpt }] : [];
        })
        .toReversed();
    },
    hasSharedNotes: unused,
    findRevisionNumbers: async (ids) => {
      revisionQueries.push(ids);
      return new Map(ids.flatMap((id) => (id in numbers ? [[id, numbers[id] ?? 0]] : [])));
    },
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
    countBacklinks: unused,
    listPublished: unused,
    countHumanRevisionsByDay: unused,
    listRevisions: unused,
    findRevision: unused,
    sharedPublishedRevisions: unused,
    isPublishedRevision: unused,
    usedAttachmentIds: unused,
    listAttachmentWriters: unused,
    listWriters: unused,
    isAttachmentListedFor: unused,
    listTokenWrites: unused,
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
    listOwnRestricted: unused,
    countOwn: unused,
    setPinned: unused,
    setRelationHidden: unused,
    setAcceptsComments: unused,
    findSuccessorStep: unused,
    setStatus: unused,
    purgeTrashed: unused,
    purgeTrashedNote: unused,
    listChanges: unused,
    latestChangeSeq: unused,
    latestChangeSeqs: unused,
  };
  const feed = {
    add: unused,
    list: async (query: { after?: FeedCursor; limit: number }) => {
      feedQueries.push(query);
      // 用意したページを読むたびに順に返し、読み切ったら最後のページをくり返す
      const read = pages[Math.min(feedQueries.length, pages.length) - 1];
      if (read === undefined) throw new Error('ページがない');
      return read;
    },
  };
  return { deps: { feed, notes }, feedQueries, summaryQueries, revisionQueries };
}

const revisionsShownTo = async (s: ReturnType<typeof setup>, userId: string) =>
  (await listFeed(s.deps, { ...viewer, userId }, { limit: 20 })).items.map((i) => i.revision);

describe('listFeed', () => {
  it('指定した人だけのノートは、指定された人には公開中の版の項目だけを返し、選ぶ前に公開した版があることを知らせない。持ち主にはすべて返す', async () => {
    const restricted = { visibility: 'restricted' } as const;
    const s = setup(
      { items: [item('n-1', 'r-2', 9, { kind: 'update' }), item('n-1', 'r-1', 8)], next: null },
      { 'n-1': { revision: 2, excerpt: '書き出し', note: restricted } },
      { 'r-1': 1, 'r-2': 2 },
    );
    expect(await revisionsShownTo(s, viewer.userId)).toEqual([2]);
    expect(await revisionsShownTo(s, 'u-owner')).toEqual([2, 1]);
  });

  it('公開ノートでも、公開ノートとして流していない項目（非公開の間に公開した版など）は、持ち主にだけ返す', async () => {
    const s = setup(
      {
        items: [
          item('n-1', 'r-2', 9, { kind: 'update' }),
          item('n-1', 'r-1', 8, { shared: false }),
        ],
        next: null,
      },
      { 'n-1': { revision: 3, excerpt: '書き出し' } },
      { 'r-1': 1, 'r-2': 2 },
    );
    expect(await revisionsShownTo(s, viewer.userId)).toEqual([2]);
    expect(await revisionsShownTo(s, 'u-owner')).toEqual([2, 1]);
  });

  it('フィードの項目を並びのまま、ノートのいまの見出しと、種類・公開した版の番号・書いた人の種類・公開した時刻・届いた順の番号を付けて返す', async () => {
    const next: FeedCursor = { seq: 7 };
    const s = setup(
      {
        items: [
          item('n-2', 'r-5', 9, { kind: 'update', authorType: 'agent', at: minutes(-10) }),
          // あとから届いた項目は、公開した時刻が前でも先に並ぶ
          item('n-1', 'r-4', 8, { at: minutes(-40) }),
          // 同じノートが新規と書き足しで 2 度流れることがある
          item('n-2', 'r-3', 7, { at: minutes(-30) }),
        ],
        next,
      },
      {
        'n-1': { revision: 1, excerpt: '一つ目の書き出し' },
        'n-2': { revision: 2, excerpt: null },
      },
      { 'r-5': 2, 'r-4': 1, 'r-3': 1 },
    );
    const after: FeedCursor = { seq: 10 };

    expect(await listFeed(s.deps, viewer, { after, limit: 3 })).toEqual({
      items: [
        {
          note: summary('n-2', 2),
          kind: 'update',
          revision: 2,
          excerpt: null,
          authorType: 'agent',
          firstPost: false,
          at: minutes(-10),
          seq: 9,
        },
        {
          note: summary('n-1', 1),
          kind: 'new',
          revision: 1,
          excerpt: '一つ目の書き出し',
          authorType: 'human',
          firstPost: false,
          at: minutes(-40),
          seq: 8,
        },
        {
          note: summary('n-2', 2),
          kind: 'new',
          revision: 1,
          excerpt: null,
          authorType: 'human',
          firstPost: false,
          at: minutes(-30),
          seq: 7,
        },
      ],
      next,
    });
    expect(s.feedQueries).toEqual([{ after, limit: 3 }]);
    expect(s.revisionQueries).toEqual([['r-5', 'r-4', 'r-3']]);
  });

  it('書き出しは、項目の版がいまも公開中の版のときだけ添える。前の版の項目には、いまの版の書き出しを添えない', async () => {
    const s = setup(
      { items: [item('n-1', 'r-7', 2, { kind: 'update' }), item('n-1', 'r-2', 1)], next: null },
      { 'n-1': { revision: 3, excerpt: 'いまの版の書き出し' } },
      { 'r-7': 3, 'r-2': 1 },
    );

    const page = await listFeed(s.deps, viewer, { limit: 2 });
    expect(page.items.map(({ revision, excerpt }) => ({ revision, excerpt }))).toEqual([
      { revision: 3, excerpt: 'いまの版の書き出し' },
      { revision: 1, excerpt: null },
    ]);
  });

  it('読む人の一覧に並ばないノート（他人の非公開、ゴミ箱、なくなったもの）の項目は除く。続きがあっても limit 件より少ないことがある', async () => {
    const next: FeedCursor = { seq: 1 };
    const s = setup(
      {
        items: [item('n-hidden', 'r-3', 3), item('n-1', 'r-2', 2), item('n-gone', 'r-1', 1)],
        next,
      },
      { 'n-1': { revision: 1, excerpt: null } },
      { 'r-3': 1, 'r-2': 1 },
    );

    const page = await listFeed(s.deps, viewer, { limit: 3 });
    expect(page.items.map((i) => i.note.id)).toEqual(['n-1']);
    expect(page.next).toEqual(next);
    // 一覧と同じ判定（isListedFor）で、読む人として読む
    expect(s.summaryQueries).toEqual([
      { ids: ['n-hidden', 'n-1', 'n-gone'], readableBy: 'u-reader' },
    ]);
  });

  it('muted を渡すと、ミュートした人のノートと、ミュートしたタグの付いたノートと、ミュートしたノートの項目を除く。同じノートの項目はすべて除く', async () => {
    const s = setup(
      {
        items: [item('n-1', 'r-3', 3), item('n-2', 'r-2', 2), item('n-1', 'r-1', 1)],
        next: null,
      },
      { 'n-1': { revision: 2, excerpt: null }, 'n-2': { revision: 1, excerpt: null } },
      { 'r-3': 2, 'r-2': 1, 'r-1': 1 },
    );
    const idsWith = async (over: Partial<Muted>, reader = viewer) => {
      const muted = { tags: [], authorIds: [], noteIds: [], ...over };
      return (await listFeed(s.deps, reader, { limit: 3, muted })).items.map((i) => i.note.id);
    };
    expect(
      await idsWith({ tags: [tagKey('日報')], authorIds: ['u-other'], noteIds: ['n-9'] }),
    ).toEqual(['n-1', 'n-2', 'n-1']);
    expect(await idsWith({ authorIds: ['u-owner'] })).toEqual([]);
    expect(await idsWith({ noteIds: ['n-1'] })).toEqual(['n-2']);
    // 自分のノートは隠さない
    expect(await idsWith({ noteIds: ['n-1'] }, { ...viewer, userId: 'u-owner' })).toHaveLength(3);
  });

  describe('excludeAiGenerated', () => {
    const ai = { revision: 1, excerpt: null, note: { aiGenerated: true } };
    const human = { revision: 1, excerpt: null };
    const published = { 'n-1': human, 'n-2': human, 'n-3': human, 'ai-1': ai, 'ai-2': ai };
    const numbers = { 'r-1': 1 };
    const hiding = async (s: ReturnType<typeof setup>, limit: number, reader = viewer) => {
      const page = await listFeed(s.deps, reader, { limit, excludeAiGenerated: true });
      return { ids: page.items.map((i) => i.note.id), next: page.next };
    };

    it('公開中の版が AI 生成のノートの項目を、自分のノートも除く', async () => {
      const page = { items: [item('ai-1', 'r-1', 3), item('n-1', 'r-1', 2)], next: null };
      for (const reader of [viewer, { ...viewer, userId: 'u-owner' }]) {
        const s = setup(page, published, numbers);
        expect(await hiding(s, 2, reader)).toEqual({ ids: ['n-1'], next: null });
      }
      const s = setup(page, published, numbers);
      expect((await listFeed(s.deps, viewer, { limit: 2 })).items).toHaveLength(2);
    });

    it('除いて limit 件に足りなければ続きを読み足し、余った項目は次のページに残す', async () => {
      const s = setup(
        [
          { items: [item('ai-1', 'r-1', 9), item('ai-2', 'r-1', 8)], next: { seq: 8 } },
          { items: [item('n-1', 'r-1', 7), item('ai-1', 'r-1', 6)], next: { seq: 6 } },
          { items: [item('n-2', 'r-1', 5), item('n-3', 'r-1', 4)], next: null },
        ],
        published,
        numbers,
      );
      expect(await hiding(s, 2)).toEqual({ ids: ['n-1', 'n-2'], next: { seq: 5 } });
      expect(s.feedQueries.map((q) => q.after)).toEqual([undefined, { seq: 8 }, { seq: 6 }]);
    });

    it('ちょうど limit 件で読み終えたら、最後に読んだページの続きを返す', async () => {
      const s = setup(
        { items: [item('n-1', 'r-1', 9), item('n-2', 'r-1', 8)], next: { seq: 8 } },
        published,
        numbers,
      );
      expect(await hiding(s, 2)).toEqual({ ids: ['n-1', 'n-2'], next: { seq: 8 } });
      expect(s.feedQueries).toHaveLength(1);
    });

    it('AI 生成ばかりが続いても、読み足すのは決まった回数までで、続きの位置を返す', async () => {
      const s = setup({ items: [item('ai-1', 'r-1', 9)], next: { seq: 9 } }, published, numbers);
      expect(await hiding(s, 1)).toEqual({ ids: [], next: { seq: 9 } });
      expect(s.feedQueries).toHaveLength(10);
    });

    it('除かなければ、limit 件に足りなくても読み足さない', async () => {
      const s = setup({ items: [item('gone', 'r-1', 9)], next: { seq: 9 } }, published, numbers);
      expect((await listFeed(s.deps, viewer, { limit: 1 })).items).toEqual([]);
      expect(s.feedQueries).toHaveLength(1);
    });
  });
});
