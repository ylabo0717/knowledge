import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Note, Viewer } from '../domain/note.js';
import type { BookmarkEntry, BookmarkRepository, NoteRepository } from '../ports/index.js';
import { listBookmarks, reviewBookmark, setBookmark } from './bookmarks.js';

const viewer: Viewer = { kind: 'session', userId: 'reader', role: 'member' };
const at = new Date('2026-12-01T00:00:00Z');
const entry = { noteId: 'a', at };
const stamp = { noteId: 'a', at: at.toISOString() };
const versions = [
  { saved: null, reviewed: null, current: 3, from: null },
  { saved: null, reviewed: 2, current: 3, from: 2 },
  { saved: 2, reviewed: null, current: 2, from: null },
  { saved: 2, reviewed: null, current: 5, from: 2 },
  { saved: 2, reviewed: 4, current: 5, from: 4 },
  { saved: 2, reviewed: 5, current: 5, from: null },
];
function note(revision: number, access: string) {
  return {
    id: 'a',
    title: '見積',
    owner: { id: access.startsWith('本人') ? 'reader' : 'owner' },
    revision,
    readerIds: access === '限定' ? ['reader'] : [],
    coEditorIds: [],
    visibility:
      access === '限定' || access === '本人・限定'
        ? 'restricted'
        : access === '非公開' || access === '本人・非公開'
          ? 'private'
          : 'public',
    deletedAt: null,
  } as unknown as Note;
}

oracleProperty({
  id: 'bookmark-version-list',
  owns: ['src/usecases/bookmarks.ts#rowsOf', 'src/usecases/bookmarks.ts#listBookmarks'],
  law: {
    statement:
      '読める資料だけを指定の順で返し、書き出しは同じ資料の同じ版に限る。見直した版か初回保存版が古く、履歴を読めるときだけ比較する。古いデータの保存版は推定しない。',
    authority: '#354 Q10、#353 Q08 と GET /me/bookmarks、版履歴の公開範囲',
    limits:
      '2件の保存順と更新順、本人の限定・非公開、版の飛び、権限喪失と解除、書き出しなしを扱う。更新順では一覧取得後の改訂と閲覧権限の喪失を応答の違いで再現する。実際の並行実行は対象外。',
  },
  histories: versions.flatMap((version) =>
    [
      '公開',
      '書き出しなし',
      '取得後に改訂',
      '取得後に読めなくなる',
      '本人',
      '本人・非公開',
      '本人・限定',
      '限定',
      '旧版非公開',
      '非公開',
      '解除',
      '未公開',
    ].flatMap((access) => [false, true].map((updated) => ({ version, access, updated }))),
  ),
  label: ({ version, access, updated }) =>
    [version.saved, version.reviewed, version.current, access, updated ? '更新' : '保存'].join(
      '・',
    ),
  model: ({ version, access, updated }) => {
    const first = [
      'a',
      stamp.at,
      version.saved,
      version.reviewed,
      version.current,
      access === '書き出しなし' ||
      (updated && ['取得後に改訂', '取得後に読めなくなる'].includes(access))
        ? null
        : '甲 10円',
      ['公開', '本人', '本人・非公開', '本人・限定'].includes(access) ? version.from : null,
    ];
    const other = ['b', stamp.at, 1, null, 1, '乙 20円', null];
    const rows = ['非公開', '解除', '未公開'].includes(access)
      ? [other]
      : updated
        ? [other, first]
        : [first, other];
    return {
      rows,
      next: updated ? stamp : null,
      requested:
        ['公開', '書き出しなし', '取得後に改訂', '取得後に読めなくなる', '旧版非公開'].includes(
          access,
        ) && version.from !== null
          ? [['a', version.from]]
          : [],
    };
  },
  driver: async ({ version, access, updated }, observe) => {
    const a = note(version.current, access),
      b = { ...note(1, '公開'), id: 'b' };
    const summaries =
      access === '非公開' ? [b] : [b, { ...a, revision: access === '未公開' ? null : a.revision }];
    const saved: BookmarkEntry[] = [
      { ...entry, bookId: null, savedRevision: version.saved, reviewedRevision: version.reviewed },
      { noteId: 'b', bookId: null, at, savedRevision: 1, reviewedRevision: null },
    ].filter((e) => access !== '解除' || e.noteId !== 'a');
    const ids = saved.map((e) => e.noteId);
    const requested: [string, number][] = [];
    const bookmarks: Pick<BookmarkRepository, 'list' | 'noteIdsOf' | 'findMany'> = {
      list: async (id, q) => ({ items: id === 'reader' && q.limit === 2 ? saved : [], next: null }),
      noteIdsOf: async (id) => (id === 'reader' ? ids : []),
      findMany: async (id, keys) => saved.filter((e) => id === 'reader' && keys.includes(e.noteId)),
    };
    const notes: Pick<NoteRepository, 'list' | 'findLinkPreviews' | 'sharedPublishedRevisions'> = {
      list: async (q) => ({
        notes: summaries.filter(
          (s) =>
            q.readableBy === 'reader' &&
            q.limit === 2 &&
            q.publishedOnly &&
            q.noteIds?.includes(s.id) &&
            q.after?.id === 'z' &&
            q.after.updatedAt === at,
        ),
        next: { updatedAt: at, id: 'a' },
      }),
      findLinkPreviews: async (keys, id) =>
        summaries
          .filter((s) => id === 'reader' && keys.includes(s.id))
          .filter((s) => !(updated && access === '取得後に読めなくなる' && s.id === 'a'))
          .map((note) => ({
            note:
              note.id === 'a' && updated && access === '取得後に改訂'
                ? { ...note, revision: version.current + 1 }
                : note,
            excerpt: note.id === 'b' ? '乙 20円' : access === '書き出しなし' ? null : '甲 10円',
          })),
      sharedPublishedRevisions: async (pairs) => {
        requested.push(...pairs);
        return access === '公開' ? new Set(['a']) : new Set();
      },
    };
    try {
      const result = await listBookmarks(
        {
          books: { resumeChapters: async () => new Map() },
          bookmarks: bookmarks as BookmarkRepository,
          notes: notes as NoteRepository,
        },
        viewer,
        { limit: 2, ...(updated && { sort: 'updated' as const, after: { noteId: 'z', at } }) },
      );
      observe('一覧', {
        rows: result.items.map((i) => [
          i.note.id,
          i.bookmarkedAt.toISOString(),
          i.savedRevision,
          i.reviewedRevision,
          i.currentRevision,
          i.excerpt,
          i.compareFrom,
        ]),
        next: result.next && { ...result.next, at: result.next.at.toISOString() },
        requested,
      });
    } catch (error) {
      observe('一覧', String(error));
    }
  },
  check: (_, trace, expected) => differs('一覧', '比較の範囲', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '一覧の後で読めなくなった見出しを、書き出しと一緒に落とす',
      history: { enumerated: '・・3・取得後に読めなくなる・更新' },
      law: '比較の範囲',
      corrupt: (t) =>
        t.map((o) => ({
          ...o,
          value: {
            ...(o.value as object),
            rows: [['b', stamp.at, 1, null, 1, '乙 20円', null]],
          },
        })),
    },
    {
      name: '書き出しを別の見積と取り違える',
      history: { enumerated: '・・3・公開・保存' },
      law: '比較の範囲',
      corrupt: (t) =>
        t.map((o) => ({
          ...o,
          value: {
            ...(o.value as object),
            rows: [
              ['a', stamp.at, null, null, 3, '乙 20円', null],
              ['b', stamp.at, 1, null, 1, '甲 10円', null],
            ],
          },
        })),
    },
    {
      name: '古いデータに比較元を補う',
      history: { enumerated: '・・3・公開・保存' },
      law: '比較の範囲',
      corrupt: (t) =>
        t.map((o) => ({
          ...o,
          value: {
            ...(o.value as object),
            rows: [
              ['a', stamp.at, null, null, 3, '甲 10円', 1],
              ['b', stamp.at, 1, null, 1, '乙 20円', null],
            ],
          },
        })),
    },
  ],
});

oracleProperty({
  id: 'bookmark-version-write',
  owns: ['src/usecases/bookmarks.ts#setBookmark', 'src/usecases/bookmarks.ts#reviewBookmark'],
  law: {
    statement:
      '付けた時の版と確認した版を区別し、再改訂時は見直しを進めず、閲覧拒否・付け直し時は保存完了としない。',
    authority: '#353 Q08、PUT /notes/{id}/bookmark/review',
    limits: '表示した版は2と6。一覧の操作とDBでの順序制御は別に検査する。',
  },
  histories: [2, 6].flatMap((current) =>
    ['確認', '旧版', '未来', '非公開', '付け直し'].map((action) => ({ current, action })),
  ),
  label: ({ action, current }) => action + current,
  model: ({ action, current }) => ({
    saves: action === '非公開' ? [] : [{ ...stamp, userId: 'reader', savedRevision: current }],
    checks: action === '確認' || action === '付け直し' ? [['reader', stamp, current]] : [],
    result: action === '非公開' || action === '付け直し' ? null : { reviewed: action === '確認' },
  }),
  driver: async ({ action, current }, observe) => {
    const saves: unknown[] = [],
      checks: unknown[] = [];
    const bookmarks = {
      add: async (e: Parameters<BookmarkRepository['add']>[0]) => {
        saves.push({ ...e, at: e.at.toISOString() });
      },
      review: async (userId: string, e: typeof entry, revision: number) => {
        checks.push([userId, { ...e, at: e.at.toISOString() }, revision]);
        return action !== '付け直し';
      },
    } as unknown as BookmarkRepository;
    const notes = {
      findById: async (id: string) => (id === 'a' ? note(current, action) : null),
    } as unknown as NoteRepository;
    try {
      await setBookmark(
        {
          books: { resumeChapters: async () => new Map() },
          bookmarks,
          notes,
          clock: { now: () => at },
        },
        viewer,
        'a',
        true,
      );
      const result = await reviewBookmark(
        { bookmarks, notes },
        viewer,
        entry,
        current + (action === '旧版' ? -1 : action === '未来' ? 1 : 0),
      );
      observe('確認', { saves, checks, result });
    } catch (error) {
      observe('確認', String(error));
    }
  },
  check: (_, trace, expected) => differs('確認', '確認した版', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '確認したあとに公開された版も記録',
      history: { enumerated: '旧版2' },
      law: '確認した版',
      corrupt: (t) =>
        t.map((o) => ({ ...o, value: { ...(o.value as object), checks: [['reader', stamp, 2]] } })),
    },
  ],
});

oracleProperty({
  id: 'bookmark-book-position',
  owns: ['src/usecases/bookmarks.ts#setBookmark', 'src/usecases/bookmarks.ts#listBookmarks'],
  law: {
    statement: '保存時と再開時の両方で読める本に収録されている場合だけ、その本で読み直せる。',
    authority: '#348 O12',
    limits:
      '本の収録と閲覧判定は共通の保存契約でも検査する。保存順と更新順、単体の保存、本または原稿の公開停止を照合。',
  },
  histories: ['単体', '読める', '別の本'].flatMap((source) =>
    ['公開', '本を非公開', '原稿を非公開'].flatMap((state) =>
      [false, true].map((updated) => ({ source, state, updated })),
    ),
  ),
  label: ({ source, state, updated }) => [source, state, updated ? '更新' : '保存'].join('・'),
  model: ({ source, state }) => ({
    saved: source === '読める' ? 'math' : null,
    items:
      state === '原稿を非公開'
        ? []
        : [source === '読める' && state === '公開' ? { id: 'math', title: '数学' } : null],
  }),
  driver: async ({ source, state, updated }, observe) => {
    const rows: BookmarkEntry[] = [];
    const bookmarks = {
      add: async (b: Parameters<BookmarkRepository['add']>[0]) =>
        rows.push({ ...b, bookId: b.bookId ?? null, reviewedRevision: null }),
      list: async () => ({ items: rows, next: null }),
      findMany: async () => rows,
      noteIdsOf: async () => ['a'],
    } as unknown as BookmarkRepository;
    let open = true;
    const books = {
      resumeChapters: async (user: string, pairs: ReadonlyMap<string, string>) => {
        if ([...pairs.values()].some((id) => !id)) throw new Error('本のない保存を照会した');
        return user === 'reader' && open && pairs.get('a') === 'math'
          ? new Map([['a', { id: 'math', title: '数学' }]])
          : new Map();
      },
    };
    const article = note(1, '公開');
    const visible = state === '原稿を非公開' ? [] : [article];
    const notes = {
      findById: async () => article,
      findLinkPreviews: async () => visible.map((note) => ({ note, excerpt: '価格表' })),
      list: async () => ({ notes: visible, next: null }),
      sharedPublishedRevisions: async () => new Set(),
    } as unknown as NoteRepository;
    const deps = { notes, bookmarks, books, clock: { now: () => at } };
    try {
      await setBookmark(
        deps,
        viewer,
        'a',
        true,
        source === '単体' ? undefined : source === '読める' ? 'math' : 'music',
      );
      open = state !== '本を非公開';
      const page = await listBookmarks(deps, viewer, {
        limit: 5,
        sort: updated ? 'updated' : undefined,
      });
      observe('再開', {
        saved: rows[0]?.bookId,
        items: page.items.map((item) => ('resumeBook' in item ? item.resumeBook : null)),
      });
    } catch (error) {
      observe('再開', String(error));
    }
  },
  check: (_, trace, expected) => differs('再開', '本の位置', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '元の本を読めなくなっても再開',
      history: { enumerated: '読める・本を非公開・更新' },
      law: '本の位置',
      corrupt: () => [
        { checkpoint: '再開', value: { saved: 'math', items: [{ id: 'math', title: '数学' }] } },
      ],
    },
  ],
});
