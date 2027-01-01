import { describe, expect, it } from 'vitest';
import type { Note, NoteSummary, Viewer } from '../domain/note.js';
import type { BookmarkEntry, BookmarkRepository, NoteRepository } from '../ports/index.js';
import { listBookmarks, setBookmark } from './bookmarks.js';

const at = new Date('2026-12-15T09:00:00+09:00');
const alice: Viewer = { kind: 'session', userId: 'alice', role: 'member' };

const summary = (id: string, ownerId: string): NoteSummary => ({
  id,
  owner: { id: ownerId, handle: ownerId, displayName: ownerId, disabled: false },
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
  createdAt: at,
  updatedAt: at,
});

const note = (id: string, ownerId: string, over: Partial<Note> = {}): Note => ({
  readerIds: [],
  coEditorIds: [],
  ...summary(id, ownerId),
  published: true,
  body: '本文',
  renderedHtml: '<p>本文</p>',
  headings: [],
  revision: 1,
  firstPublishedAt: at,
  deletedAt: null,
  acceptsComments: true,
  successorId: null,
  ...over,
});

function setup(notes: Note[]) {
  const rows: (BookmarkEntry & { userId: string })[] = [];
  const bookmarks: BookmarkRepository = {
    add: async (b) => {
      if (!rows.some((r) => r.userId === b.userId && r.noteId === b.noteId))
        rows.push({ ...b, bookId: b.bookId ?? null, reviewedRevision: null });
    },
    remove: async (userId, noteId) => {
      const i = rows.findIndex((r) => r.userId === userId && r.noteId === noteId);
      if (i >= 0) rows.splice(i, 1);
    },
    has: async (userId, noteId) => rows.some((r) => r.userId === userId && r.noteId === noteId),
    review: async () => {
      throw new Error('使わない');
    },
    findMany: async () => {
      throw new Error('使わない');
    },
    hasMany: async () => {
      throw new Error('使わない');
    },
    noteIdsOf: async () => {
      throw new Error('使わない');
    },
    list: async (userId, { limit }) => ({
      items: rows
        .filter((r) => r.userId === userId)
        .toReversed()
        .slice(0, limit)
        .map(({ userId: _user, ...entry }) => entry),
      next: null,
    }),
    removeAll: async () => {},
    taskMarks: async () => {
      throw new Error('使わない');
    },
    changeTaskMarks: async () => {
      throw new Error('使わない');
    },
  };
  const repository = {
    sharedPublishedRevisions: async () => new Set<string>(),
    findById: async (id: string) => notes.find((n) => n.id === id) ?? null,
    // 一覧に並ぶのは公開ノートと本人のノートだけ
    findSummaries: async (ids: string[], readableBy: string) =>
      notes
        .filter(
          (n) =>
            ids.includes(n.id) &&
            n.deletedAt === null &&
            (n.visibility === 'public' || n.owner.id === readableBy),
        )
        .map(({ body: _b, renderedHtml: _h, headings: _hs, deletedAt: _d, ...s }) => s),
    async findLinkPreviews(ids: string[], readableBy: string) {
      const rows = await repository.findSummaries(ids, readableBy);
      return rows.map((note) => ({
        note,
        excerpt: notes.find((n) => n.id === note.id)?.body ?? null,
      }));
    },
  } as unknown as NoteRepository;
  let now = at;
  return {
    deps: {
      books: { resumeChapters: async () => new Map() },
      bookmarks,
      notes: repository,
      clock: { now: () => now },
    },
    rows,
    tick: () => {
      now = new Date(now.getTime() + 1000);
    },
  };
}

describe('setBookmark', () => {
  it('元の本を読める間だけ再開できる。別の本から再送しても保存先は変わらない', async () => {
    const s = setup([note('n-1', 'bob')]);
    let canRead = true;
    const books = {
      resumeChapters: async (user: string, pairs: ReadonlyMap<string, string>) => {
        const id = pairs.get('n-1');
        return user === alice.userId && canRead && id
          ? new Map([['n-1', { id, title: '実習' }]])
          : new Map();
      },
    };
    const deps = { ...s.deps, books };
    const read = async () => (await listBookmarks(deps, alice, { limit: 10 })).items[0]?.resumeBook;
    await setBookmark(deps, alice, 'n-1', true, 'book1');
    await setBookmark(deps, alice, 'n-1', true, 'book2');
    expect(await read()).toEqual({ id: 'book1', title: '実習' });
    canRead = false;
    expect(await read()).toBeUndefined();
    await setBookmark(deps, alice, 'n-1', false);
    await setBookmark(deps, alice, 'n-1', true, 'book2');
    canRead = true;
    expect(await read()).toBeUndefined();
  });
  it('読めるノートは、ほかの人のものも自分のものもブックマークでき、何度送っても 1 つ', async () => {
    const s = setup([note('n-1', 'bob'), note('n-2', 'alice')]);
    expect(await setBookmark(s.deps, alice, 'n-1', true)).toEqual({ bookmarked: true });
    expect(await setBookmark(s.deps, alice, 'n-1', true)).toEqual({ bookmarked: true });
    expect(await setBookmark(s.deps, alice, 'n-2', true)).toEqual({ bookmarked: true });
    expect(s.rows.map((r) => r.noteId)).toEqual(['n-1', 'n-2']);

    expect(await setBookmark(s.deps, alice, 'n-1', false)).toEqual({ bookmarked: false });
    expect(await setBookmark(s.deps, alice, 'n-1', false)).toEqual({ bookmarked: false });
    expect(s.rows.map((r) => r.noteId)).toEqual(['n-2']);
  });

  it('読めないノート（ない・他人の非公開・ゴミ箱）は null で、何も書かない', async () => {
    const s = setup([
      note('n-private', 'bob', { visibility: 'private' }),
      note('n-trashed', 'bob', { deletedAt: at }),
    ]);
    for (const id of ['n-none', 'n-private', 'n-trashed']) {
      expect(await setBookmark(s.deps, alice, id, true)).toBeNull();
    }
    expect(s.rows).toEqual([]);
  });
});

describe('listBookmarks', () => {
  it('付けた日時の新しい順に、いまの見出しと付けた日時を返し、いま並ばないノートは除く', async () => {
    const notes = [note('n-1', 'bob'), note('n-2', 'carol'), note('n-3', 'bob')];
    const s = setup(notes);
    for (const id of ['n-1', 'n-2', 'n-3']) {
      await setBookmark(s.deps, alice, id, true);
      s.tick();
    }
    // 持ち主が非公開にした
    notes[1] = note('n-2', 'carol', { visibility: 'private' });

    const page = await listBookmarks(s.deps, alice, { limit: 10 });
    expect(page.items.map((i) => [i.note.id, i.bookmarkedAt.getTime() - at.getTime()])).toEqual([
      ['n-3', 2000],
      ['n-1', 0],
    ]);
    expect(page.items.map((i) => i.excerpt)).toEqual(['本文', '本文']);
    // ブックマークは残す
    expect(s.rows).toHaveLength(3);
  });
});

it('同名の見積3件のうち改訂した1件だけに、ブックマークした版との差分を示す', async () => {
  const notes = ['a', 'b', 'c'].map((id) => note(id, 'alice', { title: '見積' }));
  const s = setup(notes);
  for (const item of notes) {
    await setBookmark(s.deps, alice, item.id, true);
    s.tick();
  }
  notes[1] = note('b', 'alice', { title: '見積', revision: 3, body: '金額変更' });
  const page = await listBookmarks(s.deps, alice, { limit: 3 });
  expect(
    page.items
      .filter((i) => i.compareFrom != null)
      .map((i) => [i.note.id, i.compareFrom, i.currentRevision]),
  ).toEqual([['b', 1, 3]]);
});
