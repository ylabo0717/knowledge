import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../i18n/testing';
import ja from '../messages/ja.json';

const alice = { id: 'u-1', handle: 'alice', displayName: 'アリス', email: null, disabled: false };
const bob = { ...alice, id: 'u-2', handle: 'bob', displayName: 'ボブ' };
/** 人のページに並ぶノート。題がなく、まだ公開していない */
const untitled = (id: string) => ({
  id,
  number: 1,
  title: '',
  emoji: null,
  tags: [],
  author: alice,
  updatedAt: '2026-11-26T01:00:00Z',
  published: false,
  visibility: 'public',
  status: 'current',
  aiGenerated: false,
  likeCount: 0,
  commentCount: 0,
});
const profile = { role: 'member', introduction: null, pickedNotes: [] };
const api = {
  me: {
    get: async () => ({ ...alice, ...profile }),
    insights: async () => ({
      rollupStartedAt: undefined as string | undefined,
      inheritedCount: 0,
      contributions: [],
      contributionPeriod: { from: '2025-11-27', to: '2026-11-26' },
      months: [],
      notes: [],
    }),
    yearReview: async () => ({
      period: { from: '2025-01-01', to: '2025-12-31' },
      notes: [],
      inheritedCount: 0,
      readers: 0,
      likes: 0,
      aiReferences: 0,
      contributions: [],
      topNotes: [],
      longRead: null,
    }),
    follows: {
      list: async () => ({
        tags: [],
        authors: [],
        mutedTags: [],
        mutedAuthors: [],
        mutedNotes: [],
      }),
    },
    drafts: async () => ({
      drafts: [
        { id: 'n-1', title: '', provisionalTitle: '打ち合わせのメモ' },
        { id: 'n-2', title: '', provisionalTitle: null },
      ],
    }),
    tasks: vi.fn(async (_input: { tag?: string }) => ({
      notes: [
        {
          id: 'n-1',
          title: '準備',
          provisionalTitle: null,
          updatedAt: '2026-11-26T01:00:00Z',
          tasks: ['会場を取る', '会場を取る'],
          owner: null,
          published: true,
          version: 3,
          taskLines: [2, 17],
          taskDetails: [
            {
              text: '会場を取る',
              line: 2,
              heading: '北棟',
              parent: '準備',
              continuation: '午前中',
            },
            { text: '会場を取る', line: 17, quoted: true },
          ],
          moreTasks: false,
        },
      ],
      nextCursor: 'more',
    })),
  },
  users: {
    get: async ({ handle }: { handle: string }) => ({
      ...(handle === 'alice' ? alice : bob),
      ...profile,
    }),
    commonGround: async () => ({ items: [] }),
  },
  notes: { list: async () => ({ notes: [untitled('n-1'), untitled('n-2')], nextCursor: null }) },
  tags: { list: async () => ({ tags: [] }) },
};
vi.mock('server-only', () => ({}));
vi.mock('../lib/api-server', async (original) => ({
  ...(await original<typeof import('../lib/api-server')>()),
  serverApi: async () => api,
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getTimeZone: async () => 'Asia/Tokyo',
  getMessages: async () => ja,
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {} }),
  usePathname: () => '/',
}));

import OpenTasksPage from './me/notes/tasks/page';
import MyPage from './me/page';
import YearReviewPage from './me/years/[year]/page';
import UserPage from './users/[handle]/page';

async function htmlOf(page: ReactNode) {
  const { prelude } = await prerender(<WithMessages>{page}</WithMessages>);
  return await new Response(prelude).text();
}

/** 題の代わりとして薄く出している、下書きを開くリンクの数 */
const mutedTitles = (html: string) =>
  [...html.matchAll(/<a [^>]*href="\/notes\/n-\d\/edit"[^>]*>/g)].filter(([tag]) =>
    /\btext-muted\b/.test(tag),
  ).length;

/** 下書きを開くリンクの文字。書く画面に移ることを伝える読み上げの文は除く */
const draftTitles = (html: string) =>
  [...html.matchAll(/<a [^>]*href="\/notes\/n-\d\/edit"[^>]*>([^<]*)/g)].map(([, text]) => text);

it('マイページの「自分のノート」は、自分のノートの一覧を開く', async () => {
  const html = await htmlOf(<MyPage searchParams={Promise.resolve({})} />);
  const [, href] = /<a [^>]*href="([^"]*)"[^>]*>(?:(?!<\/a>).)*自分のノート/.exec(html) ?? [];
  expect(href).toBe('/me/notes');
});

it('担当する4件のうち引き継ぎ3件と現在全員に公開している3件を区別する', async () => {
  const insights = await api.me.insights();
  vi.spyOn(api.me, 'insights').mockResolvedValueOnce({
    ...insights,
    rollupStartedAt: '2026-11-25T15:20:00Z',
    inheritedCount: 3,
    notes: [1, 2, 3, 4].map((number) => ({
      ...untitled(`n-${number}`),
      number,
      createdAt: '2026-06-01T00:00:00Z',
      published: true,
      visibility: number === 1 ? 'private' : 'public',
      readers: 0,
      views: 0,
      aiReferences: 0,
      backlinks: 0,
    })) as never[],
  });
  const html = await htmlOf(<MyPage searchParams={Promise.resolve({})} />);
  expect(html).toContain('2026/11/26 0:20 JST');
  expect(html).toContain('自分で作成 1 件、引き継ぎ 3 件。いま全員に公開中 3 件。');
});

it.each([
  ['読まれた月', { readers: 2, aiReferences: 0 }, { bars: true, table: true }],
  ['AI だけが参照した月', { readers: 0, aiReferences: 4 }, { bars: false, table: true }],
  ['反応のない月', { readers: 0, aiReferences: 0 }, { bars: false, table: false }],
])(
  'マイページは、%sだけなら、中身のある棒と表だけを出し、引き継ぎがなければ内訳を出さない',
  async (_, counts, shown) => {
    const insights = await api.me.insights();
    vi.spyOn(api.me, 'insights').mockResolvedValueOnce({
      ...insights,
      months: [{ month: '2026-11-01', ...counts }] as never[],
    });
    const html = await htmlOf(<MyPage searchParams={Promise.resolve({})} />);
    expect({
      bars: html.includes('aria-label="月ごとの読者（延べ）"'),
      table: html.includes('月ごとの表'),
    }).toEqual(shown);
    expect(html).not.toContain('引き継ぎ 0 件');
  },
);

it('ノートごとの集計に、読者数と閲覧回数を並べる。集計待ちなら、どちらも 0 とは書かない', async () => {
  const insights = await api.me.insights();
  vi.spyOn(api.me, 'insights').mockResolvedValueOnce({
    ...insights,
    notes: [
      { readers: 3, views: 1200, readersPending: false },
      { readers: 0, views: 0, readersPending: true },
    ].map((numbers, i) => ({
      ...untitled(`n-${i}`),
      createdAt: '2026-06-01T00:00:00Z',
      aiReferences: 0,
      backlinks: 0,
      ...numbers,
    })) as never[],
  });
  const html = await htmlOf(<MyPage searchParams={Promise.resolve({})} />);
  const rows = (html.split('id="note-insights"')[1]?.match(/<tr>.*?<\/tr>/gs) ?? []).map((row) =>
    [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs)]
      .slice(1, 3)
      .map(([, cell]) => cell?.replaceAll(/<[^>]*>/g, '')),
  );
  expect(rows).toEqual([
    ['読者数', '閲覧回数'],
    ['3', '1,200'],
    ['集計待ち', '集計待ち'],
  ]);
});

it('12 月と 1 月に上で知らせている年のふりかえりは、下の年の並びにくり返さない', async () => {
  const insights = await api.me.insights();
  const written = (createdAt: string) => ({
    ...untitled('n-1'),
    createdAt,
    readers: 0,
    views: 0,
    aiReferences: 0,
    backlinks: 0,
  });
  const reviewLinks = async (to: string, ...created: string[]) => {
    vi.spyOn(api.me, 'insights').mockResolvedValueOnce({
      ...insights,
      contributionPeriod: { from: '2025-12-28', to },
      notes: created.map(written) as never[],
    });
    const html = await htmlOf(<MyPage searchParams={Promise.resolve({})} />);
    return [...html.matchAll(/href="\/me\/years\/(\d+)"/g)].map(([, year]) => year);
  };
  const [thisYear, lastYear] = ['2026-06-01T00:00:00Z', '2025-06-01T00:00:00Z'];
  expect(await reviewLinks('2026-12-27', thisYear, lastYear)).toEqual(['2026', '2025']);
  expect(await reviewLinks('2026-12-27', thisYear)).toEqual(['2026']);
  expect(await reviewLinks('2026-11-26', thisYear, lastYear)).toEqual(['2026', '2025']);
});

it.each([
  [0, null],
  [3, '自分で作成 1 件、引き継ぎ 3 件。いま全員に公開中 3 件。'],
])(
  '年間ふりかえりは、引き継ぎが %i 件のとき、内訳を引き継ぎがある人にだけ出す',
  async (inheritedCount, breakdown) => {
    const review = await api.me.yearReview();
    vi.spyOn(api.me, 'yearReview').mockResolvedValueOnce({
      ...review,
      inheritedCount,
      notes: [1, 2, 3, 4].map((number) => ({
        ...untitled(`n-${number}`),
        visibility: number === 1 ? 'private' : 'public',
      })) as never[],
    });
    const html = await htmlOf(<YearReviewPage params={Promise.resolve({ year: '2025' })} />);
    expect(html).toContain('作成されたノート');
    expect(/自分で作成[^<]*/.exec(html)?.[0] ?? null).toBe(breakdown);
  },
);

const userPage = (handle: string) => (
  <UserPage params={Promise.resolve({ handle })} searchParams={Promise.resolve({})} />
);

it('自分の人のページでは、題のない下書きを仮見出しで見分けられる。仮見出しがなければ「無題」と出す', async () => {
  expect(draftTitles(await htmlOf(userPage('alice')))).toEqual(['打ち合わせのメモ', '無題']);
});

it('ほかの人のページには、自分の下書きの仮見出しを使わない', async () => {
  expect(draftTitles(await htmlOf(userPage('bob')))).toEqual(['無題', '無題']);
});

it('人のページのカードには、上に出ている書いた人をくり返さない', async () => {
  const html = await htmlOf(userPage('alice'));
  expect(html).toContain('アリス');
  expect(html).not.toContain('href="/users/alice"');
});

it('人のページでも、「まず読んでほしいノート」がほかの人に引き継がれていれば、書いた人を出す', async () => {
  const pickedNotes = [{ ...untitled('n-9'), author: bob }];
  vi.spyOn(api.users, 'get').mockResolvedValueOnce({
    ...alice,
    ...profile,
    pickedNotes: pickedNotes as never[],
  });
  const html = await htmlOf(userPage('alice'));
  expect(html.match(/href="\/users\/[a-z]+"/g)).toEqual(['href="/users/bob"']);
});

it('題のないノートを薄く出すのは、仮見出しのときだけにする', async () => {
  expect(mutedTitles(await htmlOf(userPage('alice')))).toBe(1);
  expect(mutedTitles(await htmlOf(userPage('bob')))).toBe(0);
});

it('未完了タスクの一覧は、ノートを ul の直下の li に並べる', async () => {
  const html = await htmlOf(<OpenTasksPage searchParams={Promise.resolve({})} />);
  expect(html).toMatch(
    /href="\/me\/notes\/n-1#task-3-2"[^>]*>.*?北棟.*?会場を取る.*?2 行目<\/span><\/a>/,
  );
  expect(html).toMatch(
    /href="\/me\/notes\/n-1#task-3-17"[^>]*>.*?引用.*?会場を取る.*?17 行目<\/span><\/a>/,
  );
  expect(html).toContain('未完了 2 件');
  expect(html).toContain('北棟');
  expect(html).toContain('午前中');
  expect(html).toContain('引用');
  expect(html).not.toMatch(/<ul[^>]*>\s*<ul/);
});

it('ほかの人のノートのタスクは、持ち主の名前と、読む画面へのリンクだけを出す', async () => {
  const page = await api.me.tasks({});
  const [note] = page.notes;
  api.me.tasks.mockResolvedValueOnce({
    ...page,
    notes: [
      { ...note, owner: bob, version: null } as never,
      { ...note, id: 'n-2', owner: bob } as never,
    ],
  });
  const html = await htmlOf(<OpenTasksPage searchParams={Promise.resolve({})} />);
  const [, readOnly = '', shared = ''] = html.split('持ち主: ボブ');
  expect(html).toContain('href="/notes/n-1"');
  expect(readOnly).not.toContain('role="checkbox"');
  expect(shared).toContain('role="checkbox"');
  expect(shared).toContain('href="/me/notes/n-2?state=co_editing#task-3-2"');
});

it('担当で絞り込め、タグと続きのページにも引き継ぐ', async () => {
  const html = await htmlOf(
    <OpenTasksPage searchParams={Promise.resolve({ tag: 'Go', assignee: 'me' })} />,
  );
  expect(api.me.tasks).toHaveBeenLastCalledWith(
    expect.objectContaining({ tag: 'Go', assignee: 'me' }),
  );
  expect(html).toMatch(
    /<a aria-current="page"[^>]*href="\/me\/notes\/tasks\?tag=Go&amp;assignee=me"[^>]*>自分の担当</,
  );
  expect(html).toContain('href="/me/notes/tasks?tag=Go&amp;assignee=others"');
  expect(html).toContain('href="/me/notes/tasks?tag=Go&amp;assignee=me&amp;cursor=more"');
});

it('返す数の上限を超えるタスクがあるノートは、続きがあると分かる件数にする', async () => {
  const page = await api.me.tasks({});
  api.me.tasks.mockResolvedValueOnce({
    ...page,
    notes: page.notes.map((note) => ({ ...note, moreTasks: true })),
  });
  const html = await htmlOf(<OpenTasksPage searchParams={Promise.resolve({})} />);
  expect(html).toContain('未完了 2 件超（先頭の 2 件を表示）');
});

it('タスクを選んでも絞ったタグを保ち、全件にも戻れる', async () => {
  const html = await htmlOf(<OpenTasksPage searchParams={Promise.resolve({ tag: '巡回' })} />);
  expect(api.me.tasks).toHaveBeenLastCalledWith(expect.objectContaining({ tag: '巡回' }));
  expect(html).toContain('タグ「巡回」の絞り込みを外す');
  expect(html).toContain(`href="/me/notes?tag=${encodeURIComponent('巡回')}"`);
  expect(html).toContain(
    `href="/me/notes/tasks?tag=${encodeURIComponent('巡回')}&amp;cursor=more"`,
  );
  expect(html).toContain('href="/me/notes/tasks"');
  expect(html).toContain(`href="/me/notes/n-1?tag=${encodeURIComponent('巡回')}#task-3-17"`);
});
