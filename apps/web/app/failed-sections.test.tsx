// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { beforeEach, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../i18n/testing';
import type { ManualEntry } from '../lib/api';
import ja from '../messages/ja.json';

const me = {
  id: 'u-me',
  handle: 'taro',
  displayName: '太郎',
  disabled: false,
  email: null,
  introduction: null,
  pickedNotes: [],
  role: 'admin',
  editorMode: 'live',
};
const note = {
  id: 'n-1',
  published: true,
  title: '手順書',
  number: 1,
  tags: ['設計'],
  emoji: null,
  aiGenerated: false,
  author: me,
  visibility: 'private',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  likeCount: 0,
  commentCount: 0,
  revision: 1,
};
const shown = {
  ...note,
  firstPublishedAt: note.createdAt,
  html: '<p>本文の文章</p>',
  headings: [],
  permissions: { edit: true, manage: true, like: false },
  likes: { count: 0, liked: false, users: [] },
  bookmarked: false,
  muted: false,
  acceptsComments: true,
};
const ownNote = {
  ...note,
  provisionalTitle: null,
  opening: '書き出し',
  excerpt: null,
  publishedRevision: 1 as number | null,
  hasUnpublishedChanges: false,
  pinned: false,
  readers: 0,
};
const revision = {
  number: 1,
  title: '手順書',
  author: note.author,
  authorType: 'human',
  trigger: 'publish',
  charsAdded: 5,
  charsRemoved: 0,
  startedAt: note.createdAt,
  endedAt: note.createdAt,
  createdAt: note.createdAt,
};
const book = {
  id: 'b-1',
  title: '運用の本',
  emoji: null,
  description: '',
  author: me,
  visibility: 'public',
  noteCount: 1,
  version: 1,
  createdAt: note.createdAt,
  updatedAt: note.createdAt,
};
const healthy = {
  authors: {
    list: async ({ q, match }: { q: string; match: string }) => ({
      authors: match === 'exact' && q === '＠ＴＡＲＯ' ? [{ ...me, count: 1 }] : [],
    }),
  },
  manual: { list: async () => ({ pages: [] as ManualEntry[] }) },
  books: {
    list: async ({ q }: { q?: string }) => ({ books: q ? [] : [book], nextCursor: null }),
    get: async () => ({ ...book, notes: [note], headings: [], noteIds: null, outline: null }),
  },
  search: async () => ({
    results: [],
    nextCursor: null,
    highlights: [],
    paraphrases: [],
    hasIdentifierTerms: false,
    semanticSearch: 'off',
    attachmentSearch: 'off',
  }),
  tags: { list: async () => ({ tags: [{ name: '設計', count: 3 }] }) },
  notes: {
    get: async () => shown,
    getDraft: async () => ({
      ...ownNote,
      markdown: '',
      hasUnpublishedChanges: true,
      readers: [],
      coEditors: [] as { id: string }[],
      openSuggestions: 0,
    }),
    insights: async () => ({
      readers: 12,
      readersToday: 0,
      views: 34,
      aiReferences: 0,
      likeCount: 0,
      commentCount: 0,
      backlinks: 0,
    }),
    list: async () => ({ notes: [note], nextCursor: null }),
    connections: async () => ({ typedRelations: [], relations: [], suggestions: [] }),
    backlinks: async () => ({ notes: [] }),
    linkPreviews: async () => ({ notes: [] }),
    draftLinks: async () => ({ drafts: [] }),
  },
  comments: { list: async () => ({ comments: [] }) },
  users: { get: async () => me, commonGround: async () => ({ items: [] }) },
  revisions: {
    list: async () => ({ publishedRevision: 1, revisions: [revision] }),
    get: async () => ({ ...revision, markdown: '当時の本文' }),
  },
  me: {
    get: async () => me,
    unreadCount: async () => ({ count: 0 }),
    drafts: async () => ({ drafts: [], nextCursor: null, highlights: [] }),
    follows: {
      list: async () => ({
        tags: [],
        mutedTags: [],
        authors: [],
        mutedAuthors: [],
        mutedNotes: [],
      }),
    },
    notes: {
      list: async () => ({ notes: [ownNote], nextCursor: null, highlights: [] }),
      counts: async () => ({
        all: 7,
        unpublished: 0,
        changed: 0,
        public: 7,
        private: 0,
        tags: [{ name: '設計', count: 5 }],
      }),
    },
  },
  admin: {
    deliveries: {
      get: async () => ({
        pending: 41,
        retrying: 0,
        quarantined: 0,
        oldestPendingAt: null,
        failed: [],
      }),
    },
    semanticIndex: { get: async () => ({ configured: false }) },
  },
};
const state = { api: healthy };

vi.mock('server-only', () => ({}));
vi.mock('../lib/api-server', async (original) => ({
  ...(await original<typeof import('../lib/api-server')>()),
  serverApi: async () => state.api,
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getTimeZone: async () => 'Asia/Tokyo',
  getMessages: async () => ja,
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {} }),
  usePathname: () => '/',
}));

import DeliveriesPage from './admin/deliveries/page';
import NewBookPage from './books/new/page';
import BooksPage from './books/page';
import { ownNotesView } from './me/notes/own-notes';
import NotePage from './notes/[id]/page';
import RevisionPage from './notes/[id]/revisions/[number]/page';
import RevisionsPage from './notes/[id]/revisions/page';
import Home from './page';
import { PopularTags } from './popular-tags';
import * as scrollArea from './scroll-area';
import SearchPage from './search/page';
import TagPage, { generateMetadata as tagMetadata } from './tags/[tag]/page';
import UserPage from './users/[handle]/page';

beforeEach(() => {
  state.api = healthy;
});

/** API の path の手続きを、500 などの失敗（error）にする */
function fail(path: string, error: Error = new Error('500')) {
  const [name = '', ...rest] = path.split('.');
  const failing = (target: object, [key = '', ...keys]: string[]): object => ({
    ...target,
    [key]:
      keys.length === 0
        ? async () => {
            throw error;
          }
        : failing(target[key as keyof typeof target], keys),
  });
  state.api = failing(healthy, [name, ...rest]) as typeof healthy;
}

async function render(page: ReactNode): Promise<Document> {
  const { prelude } = await prerender(<WithMessages>{page}</WithMessages>);
  return new DOMParser().parseFromString(await new Response(prelude).text(), 'text/html');
}

const params = <T,>(value: T) => Promise.resolve(value);
const refused = (code: string, status: number) => new ORPCError(code, { defined: true, status });

it('人気のタグを取れなければ、その欄だけを出さない。ログインが切れていれば、欄で受けずにログインの画面へ移す', async () => {
  expect(await PopularTags({ path: '/' })).not.toBeNull();
  fail('tags.list');
  expect(await PopularTags({ path: '/' })).toBeNull();
  fail('tags.list', refused('UNAUTHORIZED', 401));
  await expect(PopularTags({ path: '/' })).rejects.toThrow('NEXT_REDIRECT');
});

it('タグのページは、URL の表記が違っても、集めて見せる表記を見出しと題に出す。タグの一覧を取れなければ、URL の表記をそろえて出す', async () => {
  const title = (tag: string) => wordsIn('Tag')('title', { tag });
  const shown = async () => {
    const tag = 'github%20%20copilot';
    const page = await render(<TagPage params={params({ tag })} searchParams={params({})} />);
    const { title: tab } = await tagMetadata({ params: params({ tag: decodeURIComponent(tag) }) });
    return [page.querySelector('h1')?.textContent, tab];
  };
  state.api = {
    ...healthy,
    tags: { list: async () => ({ tags: [{ name: 'GitHub Copilot', count: 3 }] }) },
  };
  expect(await shown()).toEqual([title('GitHub Copilot'), title('GitHub Copilot')]);
  fail('tags.list');
  expect(await shown()).toEqual([title('github copilot'), title('github copilot')]);
});

it('自分のノートの件数とタグを取れなくても、一覧と状態の絞り込みは出し、件数だけを出さない', async () => {
  const all = await ownNotesView({ state: 'all' });
  expect((await render(all.filters)).body.textContent).toContain('7');

  fail('me.notes.counts');
  const view = await ownNotesView({ state: 'all', tag: '設計' });
  expect((await render(view.list)).body.textContent).toContain('手順書');
  const filters = await render(view.filters);
  expect(filters.body.textContent).toContain('公開中');
  expect(filters.body.textContent).not.toMatch(/[0-9]/);
  // 選んでいるタグは、絞り込みを外せるよう残す
  expect(filters.querySelector('[aria-current="true"][href="/me/notes"]')).not.toBeNull();
});

it('自分のノートの件数を取れないときの空の一覧は、絞り込んでいなければまだ書いていないこと、絞り込んでいれば一致しないことを書く', async () => {
  const words = wordsIn('OwnNotes');
  fail('me.notes.counts');
  state.api.me.notes.list = async () => ({ notes: [], nextCursor: null, highlights: [] });
  const textOf = async (view: { list: ReactNode }) => (await render(view.list)).body.textContent;
  expect(await textOf(await ownNotesView({ state: 'all' }))).toContain(
    words.markup('empty', { a: (chunks) => chunks }),
  );
  expect(await textOf(await ownNotesView({ state: 'public' }))).toContain(words('noMatch'));
});

it('自分のノートを読む画面で、読まれた数か未公開の変更の知らせだけが取れなければ、それだけを出さずに本文を出す', async () => {
  const text = async () =>
    (await render(<NotePage params={params({ id: 'n-1' })} searchParams={params({})} />)).body
      .textContent;
  const reach = '12 人に計 34 回読まれました';
  const unpublished = wordsIn('Note')('unpublishedChanges', { closed: 'yes' });
  for (const part of [reach, unpublished, '本文の文章']) expect(await text()).toContain(part);
  fail('notes.insights');
  const withoutReach = await text();
  expect(withoutReach).not.toContain(reach);
  for (const part of [unpublished, '本文の文章']) expect(withoutReach).toContain(part);
  fail('notes.getDraft');
  const withoutDraft = await text();
  expect(withoutDraft).not.toContain(unpublished);
  for (const part of [reach, '本文の文章']) expect(withoutDraft).toContain(part);
});

it('読む画面で読む人の情報だけが取れなければ、本文を出し、書く人の要るコメントの欄にだけ「再読み込み」を出す', async () => {
  fail('me.get');
  const page = await render(<NotePage params={params({ id: 'n-1' })} searchParams={params({})} />);
  expect(page.body.textContent).toContain('本文の文章');
  // 欄の中身は本文のあとから届くので、ページ全体から探す
  const alerts = [...page.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent);
  expect(alerts).toEqual([expect.stringContaining('コメントを読み込めませんでした')]);
  expect(page.querySelector('textarea, .comment-form')).toBeNull();
});

it('本から開いたノートは、本の目次か入っている本を取れなくても本文を出す。その本が読めなければ、ふだんの画面にする', async () => {
  const contents = wordsIn('BookNav')('contents');
  const holding = wordsIn('HoldingBooks');
  const text = async () => {
    const searchParams = params({ book: 'b-1' });
    const page = await render(
      <NotePage params={params({ id: 'n-1' })} searchParams={searchParams} />,
    );
    return page.documentElement.outerHTML;
  };
  const opened = await text();
  for (const part of ['本文の文章', contents, holding('title')]) expect(opened).toContain(part);
  for (const error of [undefined, refused('BOOK_NOT_FOUND', 404)]) {
    fail('books.get', error);
    const withoutBook = await text();
    expect(withoutBook).toContain('本文の文章');
    expect(withoutBook).not.toContain(contents);
  }
  fail('books.list');
  const withoutList = await text();
  for (const part of ['本文の文章', contents, holding('failed')])
    expect(withoutList).toContain(part);
});

it('読む画面から本を作る画面へ移ると、そのノートを初めから並べる。読めないノートか、ID の形でない値なら、何も並べずに画面を出す', async () => {
  const empty = wordsIn('BookForm')('notesEmpty');
  const opened = async () => {
    const searchParams = params({ note: 'n-1' });
    return (await render(<NewBookPage searchParams={searchParams} />)).body.textContent;
  };
  const withNote = await opened();
  expect(withNote).toContain('手順書');
  expect(withNote).not.toContain(empty);
  fail('notes.get', refused('NOT_FOUND', 404));
  expect(await opened()).toContain(empty);
});

it('タグで絞った検索から、言葉・タグ・連続一致を残して自分のノートに移れる。検索に失敗しても移れる', async () => {
  const query = { q: '南34', tag: '夜間当番', match: 'literal' };
  const link = async (over: Record<string, string>) => {
    const page = await render(<SearchPage searchParams={params({ ...query, ...over })} />);
    const own = page.querySelector('a[href^="/me/notes?"]');
    expect(own?.closest('details:not([open])')).toBeFalsy();
    return own?.getAttribute('href');
  };
  const path = `/me/notes?${new URLSearchParams({ tag: '夜間当番', q: '南34' })}`;
  expect(await link({})).toBe(`${path}&match=literal`);
  expect(await link({ match: 'hybrid', target: 'withAttachments' })).toBe(`${path}&match=all`);
  const unsupported: Record<string, string>[] = [
    { period: '7d' },
    { target: 'title' },
    { scope: 'bookmarks' },
    { author: 'hanako' },
  ];
  for (const over of unsupported) expect(await link(over)).toBeUndefined();
  fail('search');
  expect(await link({})).toBe(`${path}&match=literal`);
});

it('ノートが0件でも名前が一致する一覧に進める。片方が読めなくても、もう片方は残す', async () => {
  const pageOf = (q: string, query: Record<string, string> = {}) =>
    render(<SearchPage searchParams={params({ q, match: 'hybrid', ...query })} />);
  fail('authors.list');
  const tag = await pageOf('＃設計');
  expect(tag.querySelector(`a[href="/tags/${encodeURIComponent('設計')}"]`)?.textContent).toBe(
    '#設計',
  );
  expect(tag.body.textContent).not.toContain('一致するノートはありません。');
  expect(tag.querySelector('#search-results')?.textContent).toBe('「＃設計」の検索結果（タグ）');
  expect(tag.querySelector('[role="status"]')?.textContent).toContain(
    'タグ（タイトルと本文に一致するノート 0 件）',
  );
  fail('tags.list');
  const author = 'a[href="/users/taro"]';
  const person = await pageOf('＠ＴＡＲＯ');
  expect(person.querySelector(author)?.textContent).toContain('@taro');
  expect(person.querySelector('#search-results')?.textContent).toContain('書いた人');
  expect(person.querySelector('[role="status"]')?.textContent).toContain('書いた人');
  expect((await pageOf('太郎', { cursor: 'next' })).querySelector(author)).toBeNull();
  state.api = {
    ...healthy,
    authors: {
      list: async () => ({
        authors: [
          { ...me, count: 1 },
          { ...me, id: '2', handle: 'taro2', count: 2 },
        ],
      }),
    },
  };
  const saved = await pageOf('太郎', { scope: 'bookmarks' });
  expect(
    saved.querySelector('a[href="/search?q=&match=hybrid&author=taro2&scope=bookmarks"]')
      ?.textContent,
  ).toContain('太郎 @taro2 が書いたブックマーク');
  expect(saved.querySelector(author)).toBeNull();
  const same = await pageOf('太郎');
  expect(same.querySelectorAll(author)).toHaveLength(1);
  expect(same.querySelector(author)?.textContent).toContain('太郎 @taro');
  expect(same.querySelector('a[href="/users/taro2"]')?.textContent).toContain('太郎 @taro2');
});

it('タグだけが一致したとき、実際に検索できた範囲に限ってノート0件を伝える', async () => {
  for (const attachmentSearch of ['searched', 'failed']) {
    state.api = {
      ...healthy,
      search: async () => ({ ...(await healthy.search()), attachmentSearch }),
    };
    const page = await render(
      <SearchPage searchParams={params({ q: '設計', target: 'withAttachments' })} />,
    );
    const range =
      attachmentSearch === 'searched' ? 'タイトル・本文・添付ファイル' : 'タイトルと本文';
    expect(page.querySelector('[role="status"]')?.textContent).toContain(
      `タグ（${range}に一致するノート 0 件）`,
    );
  }
});

it('姓を検索すると同姓の候補から選べる。何にも一致しなければノートの0件を案内する', async () => {
  state.api = {
    ...healthy,
    authors: {
      list: async ({ q, match }) => ({
        authors:
          q === '佐藤' && match !== 'exact'
            ? [
                { ...me, displayName: '佐藤 美穂', handle: 'miho', count: 1 },
                { ...me, id: '2', displayName: '佐藤 太郎', count: 2 },
              ]
            : [],
      }),
    },
  };
  const people = await render(<SearchPage searchParams={params({ q: '佐藤' })} />);
  expect(people.querySelector('#search-results')?.textContent).toContain('書いた人の候補');
  expect(people.querySelector('[role="status"]')?.textContent).toContain('書いた人の候補');
  expect(people.querySelector('a[href="/users/miho"]')?.textContent).toContain('佐藤 美穂 @miho');
  expect(people.querySelector('a[href="/users/taro"]')?.textContent).toContain('佐藤 太郎 @taro');
  const empty = await render(<SearchPage searchParams={params({ q: '該当なし' })} />);
  expect(empty.querySelector('#search-results')?.textContent).toContain('ノート 0 件');
  expect(empty.body.textContent).toContain('一致するノートはありません。');
});

it('全角数字で0件なら、絞り込みを保って半角にした件数を選ぶ前に示す', async () => {
  const filters = {
    match: 'all',
    scope: 'bookmarks',
    target: 'title',
    sort: 'updated',
    aiGenerated: 'hide',
    author: 'taro',
    tag: '料金',
    period: '7d',
  };
  const requests: unknown[] = [];
  state.api = {
    ...healthy,
    search: async (input: { q: string }) => {
      requests.push(input);
      return {
        ...(await healthy.search()),
        results: input.q === '162000' ? [note, { ...note, id: 'n-2' }] : [],
      };
    },
  } as unknown as typeof healthy;
  const page = await render(
    <SearchPage searchParams={params({ ...filters, q: '１６２０００' })} />,
  );
  const link = page.querySelector('[aria-labelledby="search-retries"] a[href*="q=162000"]');
  expect(link?.textContent).toBe('半角の「162000」で検索（ノート 2 件）');
  expect(requests[0]).toEqual({ ...filters, q: '１６２０００' });
  expect(requests).toContainEqual({ ...filters, q: '162000' });
  // ほかの条件を変えても 0 件なので、勧めるのは半角の数字だけ
  expect(page.querySelectorAll('[aria-labelledby="search-retries"] a')).toHaveLength(1);
  expect(page.querySelector('#search-results')?.textContent).toContain('１６２０００');
  expect(page.body.textContent).not.toContain(note.title);
});

it('結果があるときや続きのページでは半角の件数を調べない', async () => {
  const queries: string[] = [];
  state.api = {
    ...healthy,
    search: async ({ q, cursor }: { q: string; cursor?: string }) => {
      queries.push(q);
      return {
        ...(await healthy.search()),
        highlights: [q],
        results: cursor ? [] : [{ ...note, excerpt: q, matchedIn: 'body', coverage: 'section' }],
      };
    },
  } as unknown as typeof healthy;
  for (const input of [{ q: '１６２０００' }, { q: '１６２０００', cursor: 'next' }]) {
    const page = await render(<SearchPage searchParams={params(input)} />);
    expect(page.querySelector('#search-retries')).toBeNull();
  }
  expect(queries).toEqual(['１６２０００', '１６２０００']);
});

it('条件を変えた検索に失敗したら、見つかるか分からないのでその条件を勧めず、0 件の案内は出したままにする', async () => {
  state.api = {
    ...healthy,
    search: async ({ q }: { q: string }) => {
      if (q === '162000') throw new Error('候補の検索失敗');
      return healthy.search();
    },
  } as unknown as typeof healthy;
  const page = await render(
    <SearchPage searchParams={params({ q: '１６２０００', match: 'literal' })} />,
  );
  expect(page.body.textContent).toContain('一致するノートはありません。');
  expect(page.querySelector('#search-retries')).toBeNull();
});

it('検索結果を先頭ページで読み切ったときだけ総数を示す', async () => {
  const results = Array.from({ length: 7 }, (_, i) => ({
    ...note,
    id: String(i),
    excerpt: '当番',
    matchedIn: 'body',
    coverage: 'section',
  }));
  const resultsFor = async (nextCursor: string | null, q = '当番') => {
    state.api = {
      ...healthy,
      search: async () => ({ ...(await healthy.search()), results, nextCursor, highlights: [q] }),
    } as unknown as typeof healthy;
    return render(<SearchPage searchParams={params({ q })} />);
  };
  const heading = '#search-results';
  const first = await resultsFor(null);
  expect(first.querySelector(heading)?.textContent).toContain('ノート 7 件');
  expect(first.body.textContent?.match(/一致: 本文/g)).toHaveLength(results.length);
  expect((await resultsFor('next')).querySelector(heading)?.textContent).not.toContain(
    'ノート 7 件',
  );
  const mixed = await resultsFor(null, '設計');
  expect(mixed.querySelector(heading)?.textContent).toContain('ノート 7 件');
  expect(mixed.querySelector('[role="status"]')?.textContent).toContain(
    'ノートタグ（ノート 7 件）',
  );
});

it('検索結果の最初のページに、題か紹介文が一致した本を出し、並べ切れなければ同じ言葉の本の一覧へつなぐ。一致する本がなければ欄を出さない。本だけが取れなくても結果は出す。本に当てはまらない条件と続きのページでは出さない', async () => {
  const none = '一致するノートはありません。';
  const pageOf = (query: Record<string, string>) =>
    render(<SearchPage searchParams={params({ q: '運用', match: 'literal', ...query })} />);
  const list = vi.fn(async () => ({ books: [book], nextCursor: 'next' as string | null }));
  state.api = { ...healthy, books: { ...healthy.books, list } } as unknown as typeof healthy;
  const page = await pageOf({});
  expect(list).toHaveBeenCalledWith({ q: '運用', match: 'literal', limit: 3 });
  const section = page.querySelector('section[aria-labelledby="search-books"]');
  expect(section?.querySelector('a[href="/books/b-1"]')?.textContent).toBe('運用の本');
  const all = `/books?${new URLSearchParams({ q: '運用', match: 'literal' })}`;
  expect(section?.querySelector(`a[href="${all}"]`)).not.toBeNull();
  expect(page.querySelector('[role="status"] a[href="#search-books"]')?.textContent).toBe('本');
  expect(page.querySelector('#search-results')?.textContent).not.toContain('ノート 0 件');
  expect(page.querySelector('[role="status"]')?.textContent).toContain('本（ノート 0 件）');
  expect(page.body.textContent).not.toContain(none);

  list.mockResolvedValueOnce({ books: [book], nextCursor: null });
  const whole = await pageOf({});
  expect(whole.querySelector('a[href="/books/b-1"]')).not.toBeNull();
  expect(whole.querySelector(`a[href="${all}"]`)).toBeNull();
  list.mockResolvedValueOnce({ books: [], nextCursor: null });
  expect((await pageOf({})).querySelector('#search-books')).toBeNull();

  list.mockClear();
  const elsewhere: Record<string, string>[] = [
    { author: 'taro' },
    { tag: '設計' },
    { target: 'title' },
    { cursor: 'c' },
  ];
  for (const query of elsewhere) await pageOf(query);
  expect(list).not.toHaveBeenCalled();

  fail('books.list');
  const without = await pageOf({});
  expect(without.querySelector('#search-books')).toBeNull();
  expect(without.body.textContent).toContain(none);
});

it('下書きだけが一致したときは下書きへ案内し、ノートがないとは言わない', async () => {
  const drafts = async () => ({ drafts: [ownNote], nextCursor: null, highlights: [] });
  state.api = { ...healthy, me: { ...healthy.me, drafts } } as unknown as typeof healthy;
  const page = await render(<SearchPage searchParams={params({ q: '手順書' })} />);
  expect(page.querySelector('[role="status"] a[href="#search-drafts"]')?.textContent).toBe(
    '自分の下書き',
  );
  expect(page.body.textContent).not.toContain('一致するノートはありません。');
});

it('ノートとほかの種類が一致したら種類ごとに案内し、ノートの後に各欄を一度だけ出す', async () => {
  const result = { ...note, matchedIn: 'body', coverage: 'section', excerpt: '運用手順' };
  state.api = {
    ...healthy,
    search: async () => ({ ...(await healthy.search()), results: [result] }),
    manual: {
      list: async () => ({ pages: [{ slug: 'search', section: 'write', title: '探し方' }] }),
    },
    books: { list: async () => ({ books: [book], nextCursor: null }) },
    me: {
      ...healthy.me,
      bookmarked: async () => ({ noteIds: [] }),
      drafts: async () => ({
        drafts: [{ ...ownNote, id: 'd-1' }],
        nextCursor: null,
        highlights: [],
      }),
    },
  } as unknown as typeof healthy;
  const page = await render(<SearchPage searchParams={params({ q: '運用' })} />);
  const status = page.querySelector('[role="status"]');
  expect(status?.textContent).toContain('ノート 1 件');
  expect([...page.querySelectorAll('h3')].map((h) => h.textContent)).toEqual([
    'ノート',
    '使い方',
    '本',
    '自分の下書き',
  ]);
  const links = [...(status?.querySelectorAll('a') ?? [])];
  expect(links.map((a) => a.textContent)).toEqual(['使い方', '本', '自分の下書き']);
  for (const link of links)
    expect(page.querySelector(link.hash)?.textContent).toBe(link.textContent);
});

it('意味検索の再試行を勧めるのは一時障害のときだけ', async () => {
  for (const semanticReason of ['temporary', 'notConfigured', 'notBuilt', 'continued', undefined]) {
    const search = async () => ({
      ...(await healthy.search()),
      semanticSearch: 'unavailable',
      semanticReason,
    });
    state.api = { ...healthy, search };
    const page = await render(<SearchPage searchParams={params({ q: '復旧', match: 'hybrid' })} />);
    expect(page.body.textContent).toContain('全文検索の結果のみ');
    expect(page.body.textContent?.includes('しばらくしてから')).toBe(
      semanticReason === 'temporary',
    );
    expect(page.body.textContent?.includes('意味検索は未設定')).toBe(
      semanticReason === 'notConfigured',
    );
  }
});

it('検索の結果が 0 件なら、応答が識別子の語を含むと答えたときだけ、番号の途中にも一致させる検索へのリンクを出す', async () => {
  const link = async (hasIdentifierTerms: boolean) => {
    const search = async ({ match }: { match: string }) => ({
      ...(await healthy.search()),
      ...(match === 'partial' && { results: [{}] }),
      hasIdentifierTerms,
    });
    state.api = { ...healthy, search } as unknown as typeof healthy;
    const searchParams = params({ q: 'ERR_4', match: 'hybrid' });
    const page = await render(<SearchPage searchParams={searchParams} />);
    const own = page.querySelector('a[href="/me/notes"]');
    expect(own?.textContent).toBe('自分のノート');
    expect(own?.closest('details:not([open])')).toBeNull();
    expect(
      [...page.querySelectorAll('details:not([open])')].some((el) =>
        el.textContent?.includes('公開してから検索に出るまで'),
      ),
    ).toBe(true);
    const href = `/search?${new URLSearchParams({ q: 'ERR_4', match: 'partial' })}`;
    return page.querySelector(`a[href="${href}"]`)?.textContent;
  };
  expect(await link(true)).toContain('番号の部分一致');
  expect(await link(false)).toBeUndefined();
});

it('検索結果の最初のページに、一致した「使い方」のページを 3 件まで出す。一致しないか、取れないか、ノートだけにある条件か、続きのページでは出さない', async () => {
  const none = '一致するノートはありません。';
  const pageOf = (query: Record<string, string>) =>
    render(<SearchPage searchParams={params({ q: '公開', match: 'all', ...query })} />);
  const pages = ['a', 'b', 'c', 'd'].map(
    (slug) => ({ slug, section: 'write', title: `題 ${slug}` }) as const,
  );
  const list = vi.fn(async () => ({ pages }));
  state.api = { ...healthy, manual: { list } } as unknown as typeof healthy;
  const page = await pageOf({});
  expect(list).toHaveBeenCalledWith({ q: '公開', match: 'all', locale: 'ja' });
  const links = page.querySelectorAll('section[aria-labelledby="search-manual"] a');
  expect([...links].map((link) => link.getAttribute('href'))).toEqual([
    '/help/a',
    '/help/b',
    '/help/c',
  ]);
  expect(page.querySelector('[role="status"] a[href="#search-manual"]')?.textContent).toBe(
    '使い方',
  );
  expect(page.body.textContent).not.toContain(none);

  list.mockResolvedValueOnce({ pages: [] });
  expect((await pageOf({})).querySelector('#search-manual')).toBeNull();
  list.mockClear();
  const elsewhere: Record<string, string>[] = [
    { author: 'taro' },
    { tag: '設計' },
    { cursor: 'c' },
  ];
  for (const query of elsewhere) await pageOf(query);
  expect(list).not.toHaveBeenCalled();
  fail('manual.list');
  const without = await pageOf({});
  expect(without.querySelector('#search-manual')).toBeNull();
  expect(without.body.textContent).toContain(none);
});

it('本の一覧は、言葉で絞ると番号の途中にも一致させて探し、言葉を外すリンクを出し、一致する本がなければまだ本がないとは言わない。API が断る語の数なら連続一致を案内する', async () => {
  const words = wordsIn('Books');
  const list = vi.fn(async () => ({ books: [], nextCursor: null }));
  state.api = { ...healthy, books: { ...healthy.books, list } } as unknown as typeof healthy;
  const pageOf = (query: Record<string, string>) =>
    render(<BooksPage searchParams={params(query)} />);
  expect((await pageOf({})).body.textContent).toContain(words('none'));
  const page = await pageOf({ q: '当番' });
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ q: '当番', match: 'partial' }));
  // 検索はヘッダーに任せ、本の一覧に欄を二重に置かない
  expect(page.querySelector('input')).toBeNull();
  expect(page.querySelector('p a[href="/books"]')).not.toBeNull();
  expect(page.body.textContent).toContain(words('noMatch'));
  expect(page.body.textContent).not.toContain(words('none'));

  list.mockClear();
  const refusedPage = await pageOf({ q: 'a b c d e f g h i' });
  expect(list).not.toHaveBeenCalled();
  const literal = `/books?${new URLSearchParams({ q: 'a b c d e f g h i', match: 'literal' })}`;
  expect(refusedPage.querySelector(`a[href="${literal}"]`)).not.toBeNull();
});

it('トップと本の一覧の上に、ノートと本の切り替えを出す。一覧を取れなくても残り、いまの方だけに印を付ける', async () => {
  const links = async (page: ReactNode) => {
    const words = wordsIn('SectionSwitch');
    const nav = (await render(page)).querySelector(`main nav[aria-label="${words('label')}"]`);
    return [...(nav?.querySelectorAll('a') ?? [])].map((link) => [
      link.textContent,
      link.getAttribute('href'),
      link.getAttribute('aria-current'),
    ]);
  };
  fail('notes.list');
  expect(await links(<Home searchParams={params({ list: 'unread' })} />)).toEqual([
    ['ノート', '/', 'page'],
    ['本', '/books', null],
  ]);
  fail('books.list');
  expect(await links(<BooksPage searchParams={params({ q: '運用' })} />)).toEqual([
    ['ノート', '/', null],
    ['本', '/books', 'page'],
  ]);
});

it('変更履歴とバージョンの画面で下書きだけが取れなくても、一覧とその版の内容を出し、持ち主だけの操作を出さない', async () => {
  const version = () =>
    render(<RevisionPage params={params({ id: 'n-1', number: '1' })} searchParams={params({})} />);
  const restore = wordsIn('RestoreRevision')('restore');
  expect((await version()).body.textContent).toContain(restore);
  fail('notes.getDraft');
  const list = await render(<RevisionsPage params={params({ id: 'n-1' })} />);
  expect(list.querySelector('a[href="/notes/n-1/revisions/1"]')).not.toBeNull();
  const page = await version();
  expect(page.body.textContent).toContain('当時の本文');
  expect(page.body.textContent).not.toContain(restore);
});

it.each(['private', 'restricted'])(
  '共有相手のいない %s の変更履歴・差分・全文は、確定済みと書き、公開中とは書かない',
  async (visibility) => {
    state.api = {
      ...healthy,
      notes: {
        ...healthy.notes,
        getDraft: async () => ({ ...(await healthy.notes.getDraft()), visibility }),
      },
      revisions: {
        list: async () => ({
          publishedRevision: 2,
          revisions: [{ ...revision, number: 2 }, revision],
        }),
        get: async () => ({
          ...revision,
          markdown: '当時の本文',
          tags: ['改訂', '共有'],
          diff: {
            title: '手順書',
            tags: ['共有', '旧版'],
            lines: [{ op: 'insert', text: '![図](/files/1/a.png)' }],
          },
        }),
      },
    } as unknown as typeof healthy;
    const version = (query: Record<string, string>, number = '1') => (
      <RevisionPage params={params({ id: 'n-1', number })} searchParams={params(query)} />
    );
    const list = await render(<RevisionsPage params={params({ id: 'n-1' })} />);
    const shownTexts = [
      list,
      await render(version({ view: 'full' })),
      await render(version({ from: '9' })),
      // 変わった画像があり、比べる版が使う添付の案内も出る
      await render(version({}, '2')),
    ].map((page) => page.body.textContent);
    for (const text of shownTexts) {
      expect(text).toContain('確定済み');
      expect(text).not.toContain('公開中');
    }
    expect(shownTexts[1]).toContain('タグ：改訂 · 共有');
    expect(shownTexts.at(-1)).toContain('追加したタグ：改訂');
    expect(shownTexts.at(-1)).toContain('外したタグ：旧版');
    expect(shownTexts.at(-1)).toContain('確定済みのバージョンで使われていない場合');
  },
);

it.each([
  ['public', 'ほかの人にも見えるようになります'],
  ['private', '全員には公開されません'],
  ['restricted', '共有相手がいないため、このまま確定しても共有されません'],
])(
  '未公開のノートを読む画面で、指定読者と共同編集者がいない %s の確定後の公開先を知らせる',
  async (visibility, message) => {
    fail('notes.get', refused('NOT_FOUND', 404));
    state.api.notes.getDraft = async () => ({
      ...(await healthy.notes.getDraft()),
      visibility,
      publishedRevision: null,
    });
    const page = await render(
      <NotePage params={params({ id: 'n-1' })} searchParams={params({})} />,
    );
    expect(page.body.textContent).toContain(message);
    if (visibility !== 'public')
      expect(page.body.textContent).not.toContain('ほかの人にも見えるようになります');
  },
);

it('共有せずに確定したあとに変更があると、読む画面には確定済みのバージョンを表示していると知らせる', async () => {
  state.api = {
    ...healthy,
    notes: {
      ...healthy.notes,
      get: async () => ({ ...shown, visibility: 'restricted' }),
      getDraft: async () => ({ ...(await healthy.notes.getDraft()), visibility: 'restricted' }),
    },
  };
  const page = await render(<NotePage params={params({ id: 'n-1' })} searchParams={params({})} />);
  expect(page.body.textContent).toContain('確定済みのバージョンを表示しています');
  expect(page.body.textContent).not.toContain('ほかの人には公開中のバージョンが表示されます');
});

it.each([true, false])(
  '本文の下にも「編集する」を置き、本文の末尾から開く。書けない人には出さない（書ける: %s）',
  async (edit) => {
    state.api = {
      ...healthy,
      notes: {
        ...healthy.notes,
        get: async () => ({ ...shown, permissions: { ...shown.permissions, edit } }),
      },
    };
    const page = await render(
      <NotePage params={params({ id: 'n-1' })} searchParams={params({})} />,
    );
    const body = page.body.querySelector('.note-body');
    const below = [...page.querySelectorAll('a[href="/notes/n-1/edit#end"]')];
    expect(below.map((link) => link.textContent)).toEqual(edit ? ['編集する'] : []);
    if (edit)
      expect(body?.compareDocumentPosition(below[0] as Element)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
  },
);

it('共同編集者にも、書く画面への入口（未公開のノートの「編集」と「このバージョンに戻す」）を出す', async () => {
  const entries = async () => {
    const version = await render(
      <RevisionPage params={params({ id: 'n-1', number: '1' })} searchParams={params({})} />,
    );
    const restore = version.body.textContent?.includes(wordsIn('RestoreRevision')('restore'));
    const note = await render(
      <NotePage params={params({ id: 'n-1' })} searchParams={params({})} />,
    );
    const links = [...note.querySelectorAll('a[href^="/notes/n-1/"]')];
    return { restore, links: links.map((link) => link.getAttribute('href')) };
  };
  const show = (coEditors: { id: string }[]) => {
    fail('notes.get', refused('NOT_FOUND', 404));
    const { getDraft } = healthy.notes;
    state.api.notes.getDraft = async () => ({ ...(await getDraft()), coEditors });
  };
  const both = { restore: true, links: ['/notes/n-1/edit', '/notes/n-1/revisions'] };
  show([]);
  expect(await entries()).toEqual(both);
  show([me]);
  expect(await entries()).toEqual(both);
});

it('人のページで読む人の情報だけが取れなければ、ノートの一覧は出し、自分のページかで変わる操作は出さない', async () => {
  const pageOf = () =>
    render(<UserPage params={params({ handle: 'taro' })} searchParams={params({})} />);
  expect((await pageOf()).querySelector('a[href="/settings#profile"]')).not.toBeNull();
  fail('me.get');
  const page = await pageOf();
  expect(page.querySelector('a[href="/notes/n-1"]')).not.toBeNull();
  expect(page.querySelector('a[href="/settings#profile"]')).toBeNull();
  expect(page.body.textContent).not.toContain(wordsIn('Follow')('follow'));
});

it('配信と埋め込みが失敗したとき、横に送る表を互いに、また外側の欄と区別できる', async () => {
  const failure = { attempts: 3, reason: 'Timeout', nextAttemptAt: null };
  const event = {
    ...failure,
    id: 'e-1',
    type: 'note.published',
    target: { kind: 'note', id: 'n-1' },
  };
  state.api = {
    ...healthy,
    admin: {
      deliveries: {
        get: async () => ({
          ...(await healthy.admin.deliveries.get()),
          quarantined: 1,
          failed: [event],
        }),
      },
      semanticIndex: {
        get: async () => ({
          configured: true,
          state: 'ready',
          pending: 0,
          quarantined: 1,
          oldestPendingAt: null,
          initialBuild: { remaining: 0, quarantined: 0, quarantineLimit: 1 },
          failed: [{ ...failure, noteId: 'n-1' }],
        }),
      },
    },
  } as unknown as typeof healthy;
  // サーバーで描くときは幅が決まらないので、横にあふれたときの領域を出す。
  const area = vi
    .spyOn(scrollArea, 'ScrollArea')
    .mockImplementation(({ label, children }) => <section aria-label={label}>{children}</section>);
  try {
    const page = await render(<DeliveriesPage />);
    const labels = ['events', 'semantic-index'].flatMap((id) => {
      const section = page.querySelector(`section[aria-labelledby="${id}"]`);
      return [
        section?.querySelector('h2')?.textContent,
        section?.querySelector('section[aria-label]')?.getAttribute('aria-label'),
      ];
    });
    expect(labels).toEqual([
      'イベント',
      '配信に失敗したイベントの表',
      '意味検索',
      '埋め込みに失敗したノートの表',
    ]);
  } finally {
    area.mockRestore();
  }
});

it('管理画面の配信で片方の状態だけが取れなくても、もう片方を出し、取れなかった欄に「再読み込み」を出す', async () => {
  fail('admin.semanticIndex.get');
  const page = await render(<DeliveriesPage />);
  const section = (id: string) => page.querySelector(`section[aria-labelledby="${id}"]`);
  expect(section('events')?.textContent).toContain('41');
  expect(section('semantic-index')?.textContent).toContain('読み込めませんでした');
  expect(section('semantic-index')?.querySelector('button')?.textContent).toBe('再読み込み');
  // 管理者でなければ、欄で受けずに 404 の画面にする
  fail('admin.semanticIndex.get', refused('FORBIDDEN', 403));
  await expect(render(<DeliveriesPage />)).rejects.toThrow('404');
});

it('読む画面の題の下に、投稿した日時と更新した日時を言葉で分けて出す。一度も公開し直していなければ投稿した日時だけにする', async () => {
  const times = async () =>
    [
      ...(
        await render(<NotePage params={params({ id: 'n-1' })} searchParams={params({})} />)
      ).querySelectorAll('header time'),
    ].map((time) => time.textContent);
  expect(await times()).toEqual(['2026/12/01 9:00 JST に投稿']);
  state.api = {
    ...healthy,
    notes: {
      ...healthy.notes,
      get: async () => ({ ...shown, updatedAt: '2026-12-20T03:04:00.000Z' }),
    },
  };
  expect(await times()).toEqual(['2026/12/01 9:00 JST に投稿', '2026/12/20 12:04 JST に更新']);
});

it('本文を取り直したらMarkdownのリンクも表示したバージョンを指す', async () => {
  state.api = {
    ...healthy,
    notes: {
      ...healthy.notes,
      get: async ({ format }: { format: string }) => ({
        ...shown,
        revision: format === 'html' ? 9 : 8,
      }),
    },
  } as unknown as typeof healthy;
  const page = await render(<NotePage params={params({ id: 'n-1' })} searchParams={params({})} />);
  expect(page.body.textContent).toContain('バージョン 9');
  expect(page.querySelector('a[href="/api/v1/notes/n-1.md?revision=9"]')?.textContent).toContain(
    'Markdown',
  );
});

it.each([
  ['00:00:00', false],
  ['00:00:47', true],
  ['00:01:00', true],
] as const)('投稿後の改訂は投稿と同じ分でも更新日時を示す（%s）', async (time, changed) => {
  const updatedAt = `2026-12-01T${time}.000Z`;
  state.api = {
    ...healthy,
    notes: {
      ...healthy.notes,
      get: async () => ({ ...shown, revision: changed ? 2 : 1, updatedAt }),
    },
  };
  const page = await render(<NotePage params={params({ id: 'n-1' })} searchParams={params({})} />);
  const dates = [...page.querySelectorAll<HTMLTimeElement>('[data-note-revision] header time')];
  expect(dates.map((t) => t.dateTime)).toEqual(
    changed ? [shown.firstPublishedAt, updatedAt] : [shown.firstPublishedAt],
  );
});
