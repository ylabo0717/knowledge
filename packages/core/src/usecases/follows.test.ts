import { describe, expect, it } from 'vitest';
import type { Note, NoteSummary, Viewer } from '../domain/note.js';
import { tagKey, tagOf } from '../domain/tag.js';
import type {
  FollowRepository,
  FollowTarget,
  NoteListQuery,
  NoteRepository,
  TagCountQuery,
  User,
  UserRepository,
} from '../ports/index.js';
import {
  followAuthor,
  followTag,
  listFollowedNotes,
  listFollows,
  listMuted,
  muteAuthor,
  muteNote,
  muteTag,
} from './follows.js';

const at = new Date('2026-12-17T09:00:00+09:00');
const alice: Viewer = { kind: 'session', userId: 'alice', role: 'member' };

const user = (id: string, over: Partial<User> = {}): User => ({
  id,
  handle: id,
  displayName: `${id} さん`,
  email: `${id}@example.com`,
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
  ...over,
});

const summary = (id: string, ownerId: string, tags: string[]): NoteSummary => ({
  id,
  owner: { id: ownerId, handle: ownerId, displayName: ownerId, disabled: false },
  published: true,
  title: `題 ${id}`,
  number: 1,
  tags,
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

/** フォローとミュートを持つ偽物。人は users のいまの名前と状態で返す（本物と同じく読むときに引く） */
function setup({ users = [], notes = [] }: { users?: User[]; notes?: NoteSummary[] } = {}) {
  const rows: { userId: string; target: FollowTarget; at: Date }[] = [];
  // タグは鍵で見分ける。表記が違っても同じ相手
  const identity = (t: FollowTarget) => JSON.stringify('tag' in t ? [t.kind, t.tag.key] : t);
  const same = (a: FollowTarget, b: FollowTarget) => identity(a) === identity(b);
  const follows: FollowRepository = {
    add: async (userId, target, when) => {
      if (!rows.some((r) => r.userId === userId && same(r.target, target))) {
        rows.push({ userId, target, at: when });
      }
    },
    remove: async (userId, target) => {
      const i = rows.findIndex((r) => r.userId === userId && same(r.target, target));
      if (i >= 0) rows.splice(i, 1);
    },
    newsPosition: async () => ({ seen: 0, read: 0 }),
    advanceNews: async () => {},
    list: async (userId) => {
      const mine = rows.filter((r) => r.userId === userId);
      const tagsOf = (kind: 'tag' | 'mutedTag') =>
        mine.flatMap((r) => (r.target.kind === kind ? [{ ...r.target.tag, at: r.at }] : []));
      const authorsOf = (kind: 'author' | 'mutedAuthor') =>
        mine.flatMap(({ target, at: followedAt }) => {
          if (target.kind !== kind) return [];
          const u = users.find((x) => x.id === target.authorId);
          if (u === undefined) return [];
          const { id, handle, displayName, disabled } = u;
          return [{ author: { id, handle, displayName, disabled }, at: followedAt }];
        });
      return {
        tags: tagsOf('tag'),
        mutedTags: tagsOf('mutedTag'),
        authors: authorsOf('author'),
        mutedAuthors: authorsOf('mutedAuthor'),
        mutedNotes: mine.flatMap((r) =>
          r.target.kind === 'mutedNote' ? [{ noteId: r.target.noteId, at: r.at }] : [],
        ),
      };
    },
    mutesNote: async (userId, noteId) =>
      rows.some((r) => r.userId === userId && same(r.target, { kind: 'mutedNote', noteId })),
    findAudience: async () => ({ followerIds: [], muterIds: [] }),
    removeNote: async () => {},
  };
  const queries: NoteListQuery[] = [];
  const noteRepository = {
    list: async (q: NoteListQuery) => {
      queries.push(q);
      return { notes, next: null };
    },
    findById: async (id: string) => {
      const found = notes.find((n) => n.id === id);
      return found === undefined ? null : ({ ...found, deletedAt: null } as Note);
    },
    // 一覧と同じ判定。他人の非公開ノートは返さず、順番は決めないので逆に返す
    findSummaries: async (ids: string[], readableBy: string) =>
      notes
        .filter((n) => ids.includes(n.id))
        .filter((n) => n.visibility === 'public' || n.owner.id === readableBy)
        .toReversed(),
    countTags: async ({ keys }: TagCountQuery) =>
      notes
        .flatMap((n) => n.tags.map((name) => ({ ...tagOf(name), count: 1 })))
        .filter(({ key }) => keys?.includes(key)),
  } as unknown as NoteRepository;
  const userRepository = {
    findByHandle: async (handle: string) => users.find((u) => u.handle === handle) ?? null,
  } as unknown as UserRepository;
  const deps = { follows, notes: noteRepository, users: userRepository, clock: { now: () => at } };
  return { deps, rows, queries };
}

describe('followTag', () => {
  it('表記の違いを区別せずにフォローし、何度送っても 1 つで、表記は最初に送ったもの。やめると消え、もう一度やめても同じ', async () => {
    const { deps, rows } = setup();
    expect(await followTag(deps, alice, 'ＣＳＶ', true)).toEqual({ following: true });
    expect(await followTag(deps, alice, 'csv', true)).toEqual({ following: true });
    expect(rows).toEqual([{ userId: 'alice', target: { kind: 'tag', tag: tagOf('CSV') }, at }]);
    expect(await followTag(deps, alice, 'Csv', false)).toEqual({ following: false });
    expect(await followTag(deps, alice, 'csv', false)).toEqual({ following: false });
    expect(rows).toEqual([]);
  });
});

describe('followAuthor', () => {
  it('ユーザー名の人を ID でフォローし、やめられる', async () => {
    const { deps, rows } = setup({ users: [user('bob')] });
    expect(await followAuthor(deps, alice, 'bob', true)).toEqual({ following: true });
    expect(rows).toEqual([{ userId: 'alice', target: { kind: 'author', authorId: 'bob' }, at }]);
    expect(await followAuthor(deps, alice, 'bob', false)).toEqual({ following: false });
    expect(rows).toEqual([]);
  });

  it('いない人は not_found', async () => {
    const { deps } = setup();
    expect(await followAuthor(deps, alice, 'nobody', true)).toBe('not_found');
    expect(await followAuthor(deps, alice, 'nobody', false)).toBe('not_found');
  });

  it('自分と無効になった人はフォローできない（not_allowed）が、無効になった人のフォローはやめられる', async () => {
    const { deps, rows } = setup({ users: [user('alice'), user('carol')] });
    expect(await followAuthor(deps, alice, 'alice', true)).toBe('not_allowed');
    expect(await followAuthor(deps, alice, 'carol', true)).toEqual({ following: true });
    const disabled = setup({ users: [user('carol', { disabled: true })] });
    disabled.rows.push(...rows);
    expect(await followAuthor(disabled.deps, alice, 'carol', true)).toBe('not_allowed');
    expect(await followAuthor(disabled.deps, alice, 'carol', false)).toEqual({ following: false });
    expect(disabled.rows).toEqual([]);
  });
});

describe('muteAuthor', () => {
  it('ユーザー名の人を ID でミュートし、やめられる。いない人は not_found', async () => {
    const { deps, rows } = setup({ users: [user('bob')] });
    expect(await muteAuthor(deps, alice, 'bob', true)).toEqual({ muted: true });
    expect(rows).toEqual([
      { userId: 'alice', target: { kind: 'mutedAuthor', authorId: 'bob' }, at },
    ]);
    expect(await muteAuthor(deps, alice, 'bob', false)).toEqual({ muted: false });
    expect(rows).toEqual([]);
    expect(await muteAuthor(deps, alice, 'nobody', true)).toBe('not_found');
    expect(await muteAuthor(deps, alice, 'nobody', false)).toBe('not_found');
  });

  it('自分と無効になった人はミュートできない（not_allowed）。ミュートしたあとに無効になった人は、ミュートのままで、やめられる', async () => {
    const { deps, rows } = setup({ users: [user('alice'), user('carol', { disabled: true })] });
    expect(await muteAuthor(deps, alice, 'alice', true)).toBe('not_allowed');
    expect(await muteAuthor(deps, alice, 'carol', true)).toBe('not_allowed');
    await deps.follows.add('alice', { kind: 'mutedAuthor', authorId: 'carol' }, at);
    expect(await listMuted(deps, alice)).toEqual({ tags: [], authorIds: ['carol'], noteIds: [] });
    expect(await muteAuthor(deps, alice, 'carol', false)).toEqual({ muted: false });
    expect(rows).toEqual([]);
  });
});

describe('muteNote', () => {
  it('ほかの人のノートをミュートし、何度送っても 1 つ。やめると消え、もう一度やめても同じ', async () => {
    const { deps, rows } = setup({ notes: [summary('n1', 'bob', [])] });
    expect(await muteNote(deps, alice, 'n1', true)).toEqual({ muted: true });
    expect(await muteNote(deps, alice, 'n1', true)).toEqual({ muted: true });
    expect(rows).toEqual([{ userId: 'alice', target: { kind: 'mutedNote', noteId: 'n1' }, at }]);
    expect(await listMuted(deps, alice)).toEqual({ tags: [], authorIds: [], noteIds: ['n1'] });
    expect(await muteNote(deps, alice, 'n1', false)).toEqual({ muted: false });
    expect(await muteNote(deps, alice, 'n1', false)).toEqual({ muted: false });
    expect(rows).toEqual([]);
  });

  it('自分のノートはミュートできない（not_allowed）。読めないノートは、する・やめるのどちらも not_found', async () => {
    const hidden = { ...summary('n2', 'bob', []), visibility: 'private' as const };
    const { deps, rows } = setup({ notes: [summary('n1', 'alice', []), hidden] });
    expect(await muteNote(deps, alice, 'n1', true)).toBe('not_allowed');
    for (const id of ['n2', 'gone']) {
      expect(await muteNote(deps, alice, id, true)).toBe('not_found');
      expect(await muteNote(deps, alice, id, false)).toBe('not_found');
    }
    expect(rows).toEqual([]);
  });
});

describe('listFollows', () => {
  it('タグは、読めるノートにあればそこでいちばん多い表記で、なければフォローやミュートをしたときの表記で返す', async () => {
    const { deps } = setup({
      notes: [
        summary('n1', 'bob', ['LLM', 'Diary']),
        summary('n2', 'dave', ['llm']),
        summary('n3', 'dave', ['LLM']),
      ],
    });
    await followTag(deps, alice, 'llm', true);
    await followTag(deps, alice, 'C++', true);
    await muteTag(deps, alice, 'diary', true);
    const { tags, mutedTags } = await listFollows(deps, alice);
    expect(tags).toEqual([
      { ...tagOf('LLM'), at },
      { ...tagOf('C++'), at },
    ]);
    expect(mutedTags).toEqual([{ ...tagOf('Diary'), at }]);
  });

  it('ミュートしているノートを、いまの見出しで、ミュートの新しい順のまま返す。いま読めないノートは、題も出さずに除く', async () => {
    const notes = [summary('n1', 'bob', []), summary('n2', 'bob', []), summary('n3', 'bob', [])];
    const { deps } = setup({ notes });
    for (const id of ['n3', 'n1', 'n2']) await muteNote(deps, alice, id, true);
    const mutedIds = async () =>
      (await listFollows(deps, alice)).mutedNotes.map(({ note, at: when }) => [note.id, when]);
    expect(await mutedIds()).toEqual([
      ['n3', at],
      ['n1', at],
      ['n2', at],
    ]);
    notes[0] = { ...summary('n1', 'bob', []), visibility: 'private' };
    expect(await mutedIds()).toEqual([
      ['n3', at],
      ['n2', at],
    ]);
    // 公開に戻れば、ミュートしたまままた並ぶ
    notes[0] = { ...summary('n1', 'bob', []), title: '新しい題' };
    expect((await listFollows(deps, alice)).mutedNotes[1]?.note.title).toBe('新しい題');
  });
});

describe('listFollowedNotes', () => {
  it('何もフォローしていなければ、一覧を読まずに空を返す', async () => {
    const { deps, queries } = setup();
    expect(await listFollowedNotes(deps, alice, { limit: 20 })).toEqual({ items: [], next: null });
    expect(queries).toEqual([]);
  });

  it('フォローした人とタグを一覧の条件にし、ミュートした人とタグとノートを除く。無効になった人のフォローは当てない', async () => {
    const { deps, queries } = setup({
      users: [user('bob'), user('carol', { disabled: true }), user('dave')],
    });
    await followAuthor(deps, alice, 'bob', true);
    // 無効になる前にフォローしていた人
    await deps.follows.add('alice', { kind: 'author', authorId: 'carol' }, at);
    await followTag(deps, alice, 'csv', true);
    await deps.follows.add('alice', { kind: 'mutedTag', tag: tagOf('日報') }, at);
    await deps.follows.add('alice', { kind: 'mutedAuthor', authorId: 'dave' }, at);
    await deps.follows.add('alice', { kind: 'mutedNote', noteId: 'n9' }, at);
    const after = { updatedAt: at, id: 'n0' };
    await listFollowedNotes(deps, alice, { after, limit: 5 });
    expect(queries).toEqual([
      {
        readableBy: 'alice',
        followed: { ownerIds: ['bob'], tags: [tagKey('csv')] },
        muted: { tags: [tagKey('日報')], authorIds: ['dave'], noteIds: ['n9'] },
        after,
        limit: 5,
      },
    ]);
  });

  it('ノートごとに、書いた人をフォローしているかと、ノートのタグのうちフォローしているもの（ノートに付いた表記のまま、ノートのタグの順）を添える', async () => {
    const notes = [
      summary('n1', 'bob', ['excel', 'CSV', 'MySQL']),
      summary('n2', 'dave', ['mysql', 'csv']),
      summary('n3', 'bob', []),
    ];
    const { deps } = setup({ users: [user('bob')], notes });
    await followAuthor(deps, alice, 'bob', true);
    await followTag(deps, alice, 'mysql', true);
    await followTag(deps, alice, 'csv', true);
    const page = await listFollowedNotes(deps, alice, { limit: 20 });
    expect(page.items.map(({ note, reasons }) => ({ id: note.id, reasons }))).toEqual([
      { id: 'n1', reasons: { author: true, tags: ['CSV', 'MySQL'] } },
      { id: 'n2', reasons: { author: false, tags: ['mysql', 'csv'] } },
      { id: 'n3', reasons: { author: true, tags: [] } },
    ]);
  });
});
