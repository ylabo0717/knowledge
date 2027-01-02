// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../../i18n/testing';
import type { OwnNote } from '../../../lib/api';
import ja from '../../../messages/ja.json';

const counts = {
  all: 9,
  unpublished: 4,
  changed: 2,
  public: 3,
  private: 2,
  co_editing: 0,
  tags: [
    { name: '定例', count: 5 },
    { name: '設計', count: 1 },
  ],
};
const memo: OwnNote = {
  version: 0,
  id: 'n-1',
  number: 12,
  title: '定例',
  tags: [],
  emoji: null,
  aiGenerated: false,
  visibility: 'public',
  provisionalTitle: null,
  opening: '準備するもの',
  excerpt: '来年の予算を決める',
  publishedRevision: null,
  hasUnpublishedChanges: true,
  hasUnpublishedAgentEdits: false,
  pinned: false,
  status: 'normal',
  readers: 0,
  views: 0,
  owner: null,
  lastEditedByType: 'human',
  updatedAt: '2026-11-26T01:00:00Z',
};
const getCounts = vi.fn(async () => counts);
const list = vi.fn(async (_input: { match?: string }) => ({
  notes: [memo],
  nextCursor: null,
  highlights: ['予算'],
}));
vi.mock('server-only', () => ({}));
vi.mock('../../../lib/api-server', async (original) => ({
  ...(await original<typeof import('../../../lib/api-server')>()),
  serverApi: async () => ({
    me: {
      notes: {
        list: (input: { match?: string }) => list(input),
        counts: () => getCounts(),
      },
    },
  }),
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
}));

import type { OwnNotesQuery } from '../../../lib/own-notes';
import { ownNotesView } from './own-notes';

async function documentOf(part: ReactNode) {
  const { prelude } = await prerender(<WithMessages>{part}</WithMessages>);
  return new DOMParser().parseFromString(await new Response(prelude).text(), 'text/html');
}

/** 絞り込みのリンク。名前（読み上げの名前があればそれ）で引く */
async function filtersOf(query: OwnNotesQuery, open?: string) {
  const { filters } = await ownNotesView(query, open);
  const links = [...(await documentOf(filters)).querySelectorAll('nav a')];
  return Object.fromEntries(
    links.map((link) => [
      link.getAttribute('aria-label') ?? link.querySelector('span')?.textContent,
      {
        href: decodeURIComponent(link.getAttribute('href') ?? ''),
        current: link.hasAttribute('aria-current'),
        count: /(\d+) 件/.exec(link.textContent ?? '')?.[1],
      },
    ]),
  );
}

it('未完了タスクへ選んだタグを渡す', async () => {
  const { filters } = await ownNotesView({ state: 'all', tag: '巡回' });
  const link = (await documentOf(filters)).querySelector('a[href^="/me/notes/tasks"]');
  expect(link?.getAttribute('href')).toBe(`/me/notes/tasks?tag=${encodeURIComponent('巡回')}`);
});

it('今日更新したノートの見出しに、どこの時間帯の今日かを添える', async () => {
  // 先の日時は今日に入れるので、いまの時刻によらない
  const today = { ...memo, updatedAt: '9999-12-01T00:00:00Z' };
  list.mockResolvedValueOnce({ notes: [today], nextCursor: null, highlights: [] });
  const page = await documentOf((await ownNotesView({ state: 'all' })).list);
  expect(page.querySelector('h2')?.textContent).toBe('今日（日本時間）');
});

it('状態とタグを重ねて絞れる。片方を押してももう片方を保ち、選んでいるタグをもう一度押すと外れる', async () => {
  const filters = await filtersOf({ state: 'private', tag: '定例', cursor: 'c' }, 'n-1');
  expect(filters).toMatchObject({
    すべて: { href: '/me/notes/n-1?tag=定例', current: false },
    未公開の変更: { href: '/me/notes/n-1?state=changed&tag=定例', current: false },
    非公開: { href: '/me/notes/n-1?state=private&tag=定例', current: true },
    'タグ「定例」の絞り込みを外す': { href: '/me/notes/n-1?state=private', current: true },
    設計: { href: '/me/notes/n-1?state=private&tag=設計', current: false },
  });
});

it('選んでいるタグのノートがなくなっても、そのタグを外せる', async () => {
  expect(await filtersOf({ state: 'public', tag: '終わった企画' })).toMatchObject({
    'タグ「終わった企画」の絞り込みを外す': { href: '/me/notes?state=public', current: true },
  });
});

it('件数は、押した先に並ぶ件数と合うときだけ出す', async () => {
  const shown = async (query: OwnNotesQuery) => {
    const { 未公開の変更: state, 設計: tag } = await filtersOf(query);
    return [state?.count, tag?.count];
  };
  expect(await shown({ state: 'all' })).toEqual(['2', '1']);
  // 状態で絞っている間にタグを押すと両方で絞るので、タグだけの件数は合わない。逆も同じ
  expect(await shown({ state: 'private' })).toEqual(['2', undefined]);
  expect(await shown({ state: 'all', tag: '定例' })).toEqual([undefined, '1']);
  expect(await shown({ state: 'private', tag: '定例' })).toEqual([undefined, undefined]);
  expect(await shown({ state: 'all', q: '予算' })).toEqual([undefined, undefined]);
  expect(await shown({ state: 'all', dailyDate: '2026-12-22' })).toEqual([undefined, undefined]);
});

it('番号の途中にも一致させて探す。検索の結果から移ってきたら、そこと同じ一致のしかたのまま探す', async () => {
  await ownNotesView({ state: 'all', q: 'ERR_42' });
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ match: 'partial' }));
  await ownNotesView({ state: 'all', q: 'ERR_42', match: 'all' });
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ match: 'all' }));
});

it('検索欄は、開いているノートと状態とタグを保って送る。言葉を外しても、状態とタグは残る', async () => {
  const query = {
    state: 'changed',
    tag: '定例',
    q: '予算 会議',
    dailyDate: '2026-12-22',
    match: 'literal',
    cursor: 'c',
  };
  const { search, list } = await ownNotesView(query as OwnNotesQuery, 'n-1');
  const form = (await documentOf(search)).querySelector('form');
  expect(form?.getAttribute('action')).toBe('/me/notes/n-1');
  expect([...(form?.querySelectorAll('input') ?? [])].map((i) => [i.name, i.value])).toEqual([
    ['q', '予算 会議'],
    ['dailyDate', '2026-12-22'],
    ['state', 'changed'],
    ['tag', '定例'],
  ]);
  const clearDaily = [...(form?.querySelectorAll('a') ?? [])].find(
    (a) => a.textContent === '日付を外す',
  );
  expect(decodeURIComponent(clearDaily?.getAttribute('href') ?? '')).toBe(
    '/me/notes/n-1?state=changed&tag=定例&q=予算+会議&match=literal',
  );
  const shared = await ownNotesView({ state: 'co_editing' });
  expect((await documentOf(shared.search)).querySelector('input[name="dailyDate"]')).toBeNull();
  const clear = [...(await documentOf(list)).querySelectorAll('a')].find(
    (a) => a.textContent === '検索の言葉を外す',
  );
  expect(decodeURIComponent(clear?.getAttribute('href') ?? '')).toBe(
    '/me/notes/n-1?state=changed&tag=定例&dailyDate=2026-12-22',
  );
});

it('絞り込みを替えても、検索の言葉と一致のしかたを保つ', async () => {
  const filters = await filtersOf({ state: 'all', q: '予算', match: 'literal' });
  expect(filters).toMatchObject({
    公開中: { href: '/me/notes?state=public&q=予算&match=literal' },
    設計: { href: '/me/notes?tag=設計&q=予算&match=literal' },
  });
});

it('検索すると、行の書き出しの代わりに、一致したところの抜粋を印を付けて出す', async () => {
  const row = async (query: OwnNotesQuery) =>
    (await documentOf((await ownNotesView(query)).list)).querySelector('li');
  const found = await row({ state: 'all', q: '予算' });
  expect(found?.textContent).toContain('来年の予算を決める');
  expect(found?.textContent).not.toContain('準備するもの');
  expect(found?.querySelector('mark')?.textContent).toBe('予算');
});

it('語が多すぎれば API を呼ばずに、語を減らすか連続一致で検索するよう案内する', async () => {
  list.mockClear();
  const q = 'a b c d e f g h i';
  const view = await ownNotesView({ state: 'public', q });
  const page = await documentOf(view.list);
  expect(list).not.toHaveBeenCalled();
  expect(page.body.textContent).toContain('8 語まで');
  expect(page.querySelector('a')?.getAttribute('href')).toBe(
    '/me/notes?state=public&q=a+b+c+d+e+f+g+h+i&match=literal',
  );
});

it('言葉が長すぎれば API を呼ばずに、短くするよう案内する', async () => {
  list.mockClear();
  const view = await ownNotesView({ state: 'all', q: 'が'.repeat(201) });
  const page = await documentOf(view.list);
  expect(list).not.toHaveBeenCalled();
  expect(page.body.textContent).toContain('200 文字まで');
  expect(page.querySelector('button')).toBeNull();
});

it('共同編集の絞り込みは、共同編集のノートがあるか、選んでいるときだけ出す', async () => {
  const shows = async (query: OwnNotesQuery) => (await filtersOf(query)).共同編集;
  expect(await shows({ state: 'all' })).toBeUndefined();
  expect(await shows({ state: 'co_editing' })).toMatchObject({ current: true });
  counts.co_editing = 2;
  expect(await shows({ state: 'all' })).toEqual({
    href: '/me/notes?state=co_editing',
    current: false,
    count: '2',
  });
  counts.co_editing = 0;
});

it('件数を取れないときは、共同編集の絞り込みを件数なしで出す', async () => {
  getCounts.mockRejectedValueOnce(new Error('500'));
  expect((await filtersOf({ state: 'all' })).共同編集).toEqual({
    href: '/me/notes?state=co_editing',
    current: false,
    count: undefined,
  });
});

it.each([true, false])(
  'AI が直接変えた下書きの行にだけ「AI が編集」の印を出す（%s）',
  async (edited) => {
    list.mockResolvedValueOnce({
      notes: [{ ...memo, publishedRevision: 1, hasUnpublishedAgentEdits: edited }],
      nextCursor: null,
      highlights: [],
    });
    const row = (await documentOf((await ownNotesView({ state: 'all' })).list)).querySelector('li');
    expect(row?.textContent?.includes('AI が編集')).toBe(edited);
  },
);

it('後任には引き継ぎと未公開の変更を一緒に知らせる', async () => {
  list.mockResolvedValueOnce({
    notes: [{ ...memo, inherited: true, publishedRevision: 1 }],
    nextCursor: null,
    highlights: [],
  });
  const row = (await documentOf((await ownNotesView({ state: 'all' })).list)).querySelector('li');
  expect(row?.textContent).toContain('引き継いだノート');
  expect(row?.textContent).toContain('未公開の変更');
});

it('共同編集のノートの行には持ち主を出し、ピン留めのボタンと読まれた人数は出さない', async () => {
  const owner = { id: 'u-bob', handle: 'bob', displayName: '鈴木', disabled: false };
  const row = async () =>
    (await documentOf((await ownNotesView({ state: 'co_editing' })).list)).querySelector('li');
  expect((await row())?.querySelector('button')).not.toBeNull();
  list.mockResolvedValueOnce({
    notes: [{ ...memo, owner, readers: null, views: null }],
    nextCursor: null,
    highlights: [],
  });
  const shared = await row();
  expect(shared?.textContent).toContain('持ち主: 鈴木');
  expect(shared?.querySelector('button')).toBeNull();
  expect(shared?.textContent).not.toContain('人に読まれ');
});

it('同じ題のノートが並んでも、それぞれの番号と書き出しで見分けられる', async () => {
  list.mockResolvedValueOnce({
    notes: [
      { ...memo, excerpt: null },
      { ...memo, excerpt: null, id: 'n-2', number: 34, opening: '決まったこと' },
    ],
    nextCursor: null,
    highlights: [],
  });
  const { list: shown } = await ownNotesView({ state: 'all' });
  const rows = [...(await documentOf(shown)).querySelectorAll('li')].map((row) => [
    row.textContent?.match(/準備するもの|決まったこと/)?.[0],
    [...row.querySelectorAll('span')].find((el) => /^#\d+$/.test(el.textContent ?? ''))
      ?.textContent,
  ]);
  expect(rows).toEqual([
    ['準備するもの', '#12'],
    ['決まったこと', '#34'],
  ]);
});

it('読まれたノートの行に、読んだ人の数を出し、読み返した人がいれば回数も出す', async () => {
  const shownFor = async (numbers: { readers: number; views: number }) => {
    list.mockResolvedValueOnce({
      notes: [{ ...memo, ...numbers }],
      nextCursor: null,
      highlights: [],
    });
    const { list: shown } = await ownNotesView({ state: 'all' });
    return (await documentOf(shown)).querySelector('li')?.textContent;
  };
  expect(await shownFor({ readers: 3, views: 8 })).toContain('3 人に計 8 回読まれました');
  expect(await shownFor({ readers: 2, views: 2 })).toContain('2 人に読まれました');
  expect(await shownFor({ readers: 0, views: 0 })).not.toContain('読まれました');
});

it('1 件も書いていない人にだけ、書き方の「使い方」へのリンクを出す', async () => {
  const before = { ...counts };
  Object.assign(counts, { all: 0 });
  const linksOf = async (query: OwnNotesQuery) => {
    list.mockResolvedValueOnce({ notes: [], nextCursor: null, highlights: [] });
    const { list: shown } = await ownNotesView(query);
    return (await documentOf(shown)).querySelectorAll('a[href="/help/publish"]').length;
  };
  expect(await linksOf({ state: 'all' })).toBe(1);
  Object.assign(counts, before);
  expect(await linksOf({ state: 'all', q: 'ない言葉' })).toBe(0);
});

it('ピン留めの対象を一覧で確認できる', async () => {
  const { list } = await ownNotesView({ state: 'all' });
  const doc = await documentOf(list);
  expect(doc.body.textContent).toContain('ピン留めは自分の一覧だけ');
  expect(doc.querySelector('button[aria-label="「定例」をピン留め"]')).not.toBeNull();
});

it('自分の下書きは開く前に共同編集者の名前が分かる', async () => {
  list.mockResolvedValueOnce({
    notes: [
      { ...memo, coEditors: [{ id: '2', displayName: '佐藤', handle: 'sato', disabled: false }] },
    ],
    nextCursor: null,
    highlights: [],
  });
  const page = await documentOf((await ownNotesView({ state: 'all' })).list);
  expect(page.querySelector('a[href="/me/notes/n-1"]')?.textContent).toContain(
    '佐藤さんと下書きを共有中',
  );
});

it('所有分の検索が0件のときだけ、同じ言葉で共同編集に移る。所有分がない場合も案内する', async () => {
  const link = async (query: OwnNotesQuery) => {
    const { list: part } = await ownNotesView(query, 'n-1');
    const doc = await documentOf(part);
    return [...doc.querySelectorAll('a')].find(
      (a) => a.textContent === '同じ言葉で共同編集のノートを検索する',
    );
  };
  const query: OwnNotesQuery = { state: 'private', tag: '営業', q: '見積 定例', match: 'literal' };
  expect(await link(query)).toBeUndefined();
  for (const count of [0, 1]) {
    list.mockResolvedValueOnce({ notes: [], nextCursor: null, highlights: [] });
    getCounts.mockResolvedValueOnce({ ...counts, all: 0, co_editing: count });
    const doc = await documentOf((await ownNotesView(query)).list);
    expect(doc.body.textContent).toContain('自分が持ち主のノートだけを検索しました');
    expect(doc.querySelector('a[href="/help/publish"]')).not.toBeNull();
    expect(doc.body.textContent.includes('同じ言葉で共同編集のノートを検索する')).toBe(count === 1);
  }
  for (const state of ['private', 'co_editing'] as const) {
    list.mockResolvedValueOnce({ notes: [], nextCursor: null, highlights: [] });
    getCounts.mockResolvedValueOnce({ ...counts, all: 1, co_editing: 1 });
    const shown = await link({ ...query, state });
    if (state === 'co_editing') expect(shown).toBeUndefined();
    else {
      expect(shown, '共同編集のノートを検索するリンク').toBeDefined();
      expect(shown?.parentElement?.textContent).toContain('自分が持ち主のノート');
      expect(decodeURIComponent(shown?.getAttribute('href') ?? '')).toBe(
        '/me/notes/n-1?state=co_editing&q=見積+定例&match=literal',
      );
    }
  }
});
