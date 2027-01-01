import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../i18n/testing';
import type { MyFollows, NoteSummary } from '../lib/api';
import ja from '../messages/ja.json';

const me = { id: 'u-me', handle: 'taro', displayName: '太郎', disabled: false };
const bob = { id: 'u-bob', handle: 'bob', displayName: 'Bob', disabled: false };
const note = (id: string, title: string, author = bob): NoteSummary => ({
  id,
  published: true,
  title,
  number: 1,
  tags: [],
  emoji: null,
  aiGenerated: false,
  author,
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  likeCount: 0,
  commentCount: 0,
});
const listed = [note('n-1', 'ほかの人のノート'), note('n-2', '自分のノート', me)];
const noFollows: MyFollows = {
  tags: [],
  mutedTags: [],
  authors: [],
  mutedAuthors: [],
  mutedNotes: [],
};
const state = {
  follows: noFollows,
  knownViewer: true,
  noNotes: false,
  seen: true,
  guide: async () => ({ startHere: null as { kind: string; id: string; title: string } | null }),
};
const api = {
  notes: {
    list: vi.fn(async (_query: { unread?: 'only' }) => ({
      notes: state.noNotes ? [] : listed.map((n) => ({ ...n, publishedRevision: 2 })),
      nextCursor: null,
    })),
  },
  revisions: { list: async () => ({ revisions: [{ number: 1, title: '前のタイトル' }] }) },
  feed: vi.fn(async (_query: { aiGenerated?: 'hide' }) => ({
    items: (state.noNotes ? [] : listed).map((item, at) => ({
      seq: 9 - at,
      kind: 'new',
      firstPost: false,
      at: item.updatedAt,
      revision: 1,
      publishedRevision: 1,
      authorType: 'human',
      note: item,
      excerpt: null,
    })),
    nextCursor: null,
  })),
  tags: { list: async () => ({ tags: [] }) },
  siteGuide: () => state.guide(),
  notifications: { list: vi.fn(async () => ({ items: [], followed: null, nextCursor: null })) },
  me: {
    get: async () => {
      if (!state.knownViewer) throw new TypeError('Failed to fetch');
      return { ...me, siteGuideSeen: state.seen };
    },
    unreadCount: vi.fn(async (_query: { aiGenerated?: 'hide' }) => ({ count: 3 })),
    bookmarked: async () => ({ noteIds: [] }),
    follows: {
      list: async () => state.follows,
      notes: vi.fn(async (_query: { aiGenerated?: 'hide' }) => ({
        items: (state.noNotes ? [] : listed).map((item) => ({
          note: item,
          reasons: { author: true, tags: [] },
        })),
        nextCursor: null,
      })),
    },
  },
};
vi.mock('server-only', () => ({}));
/** 待つ時間の上限は、時計ではなくテストが決める */
const settlesWithin = vi.hoisted(() => vi.fn<(work: Promise<unknown>) => Promise<boolean>>());
vi.mock('../lib/settles-within', () => ({ settlesWithin }));
vi.mock('../lib/api-server', async (original) => ({
  ...(await original<typeof import('../lib/api-server')>()),
  serverApi: async () => api,
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getMessages: async () => ja,
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {} }),
  usePathname: () => '/',
}));

import * as feedCheck from './feed-check';
import Home from './page';
import * as reading from './reading-update';
import * as skeleton from './skeleton-when-slow';

async function htmlOf(page: ReactNode) {
  const { prelude } = await prerender(<WithMessages>{page}</WithMessages>);
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}
const home = (list?: string, aiGenerated?: 'hide', cursor?: string) =>
  htmlOf(
    <Home
      searchParams={Promise.resolve({
        ...(list && { list }),
        ...(aiGenerated && { aiGenerated }),
        ...(cursor && { feed: cursor }),
      })}
    />,
  );
/** ミュートのボタンの名前 */
const muteButtons = (html: string) =>
  [...html.matchAll(/<button.*?<\/button>/gs)]
    .map(([button]) => button.replaceAll(/<[^>]*>/g, ''))
    .filter((name) => name.endsWith('をミュート'));

beforeEach(() => {
  Object.assign(state, { follows: noFollows, knownViewer: true, noNotes: false, seen: true });
  for (const read of [api.notes.list, api.feed, api.me.follows.notes, api.notifications.list]) {
    read.mockClear();
  }
  // 中身が終わるまで待つ
  settlesWithin.mockReset().mockImplementation((work) =>
    work.then(
      () => true,
      () => true,
    ),
  );
});

it('一覧の読み込み中も、最初のリンクで一覧にフォーカスを移せる', async () => {
  const loading = vi
    .spyOn(skeleton, 'SkeletonWhenSlow')
    .mockImplementation(async () => <span>読み込み中</span>);
  try {
    const html = await home();
    expect(html).toMatch(/<section id="notes-list" tabindex="-1"[^>]*>.*読み込み中.*<\/section>/is);
  } finally {
    loading.mockRestore();
  }
});

it('フィードに旧版が1回だけ載っても並べ方は出さず、同じノートが2回並ぶと出す', async () => {
  const [item] = (await api.feed({})).items;
  if (!item) throw new Error('掲載がない');
  const old = { ...item, publishedRevision: 2 };
  api.feed.mockResolvedValueOnce({ items: [old], nextCursor: null });
  const once = await home('feed');
  expect(once).toContain('前のタイトル');
  expect(once).not.toContain('まとめずに時系列で表示');
  api.feed.mockResolvedValueOnce({
    items: [{ ...old, revision: 2, seq: 10, kind: 'update' }, old],
    nextCursor: null,
  });
  expect(await home('feed')).toContain('まとめずに時系列で表示');
});

it('フォロー中が空なら、設定で人を探すか、タグの一覧に移れる', async () => {
  state.noNotes = true;
  const html = await home('following');
  expect(html).toContain('href="/settings#follows"');
  expect(html).toContain('設定の「フォローとミュート」で人を探す');
  expect(html).toContain('href="/tags"');
  state.follows = {
    ...noFollows,
    tags: [{ name: '総務', followedAt: '2026-12-01T00:00:00.000Z' }],
  };
  expect(await home('following')).not.toContain('href="/settings#follows"');
});

describe('トップのミュート', () => {
  it.each([undefined, 'unread', 'feed', 'following'])(
    'どの一覧（%s）でも、ほかの人のノートのカードだけにミュートのボタンがある',
    async (list) => {
      const html = await home(list);
      expect(html).toContain('自分のノート');
      expect(muteButtons(html)).toEqual(['「ほかの人のノート」をミュート']);
      // だれが見ているか取れなければ、自分のノートか分からないので出さない
      state.knownViewer = false;
      expect(muteButtons(await home(list))).toEqual([]);
    },
  );

  it('ノートだけをミュートしていても、一覧の終わりに、除いていることと変える所を示す', async () => {
    const says = async () =>
      (await home()).includes('ミュート中のノート・人・タグは表示していません');
    expect(await says()).toBe(false);
    state.follows = {
      ...noFollows,
      mutedNotes: [{ id: 'n-3', title: '題', author: bob, mutedAt: '2026-12-01T00:00:00.000Z' }],
    };
    expect(await says()).toBe(true);
  });
});

describe('トップの「はじめての方へ」', () => {
  it('案内をまだ見ていない人にだけ出す。だれか分からなければ出さず、一覧はそのまま出す', async () => {
    const shown = (html: string) => html.includes('はじめての方へ');
    expect(shown(await home())).toBe(false);
    state.seen = false;
    expect(shown(await home())).toBe(true);
    state.knownViewer = false;
    const html = await home();
    expect(shown(html)).toBe(false);
    expect(html).toContain('ほかの人のノート');
  });

  it('管理者が選んだノートを出す。取れなければ、「このサイトについて」だけを案内する', async () => {
    state.seen = false;
    state.guide = async () => ({
      startHere: { kind: 'note', id: 'n-9', title: '最初に読むノート' },
    });
    expect(await home()).toContain('最初に読むノート');
    state.guide = async () => {
      throw new TypeError('Failed to fetch');
    };
    const html = await home();
    expect(html).toContain('はじめての方へ');
    expect(html).toContain('このサイトについて読む');
  });
});

describe('トップの未読', () => {
  it('端末に読み位置だけが残っても、未読では前回読んだ後の更新を調べない', async () => {
    const mark = vi
      .spyOn(reading, 'ReadingUpdate')
      .mockImplementation(({ label }) => <span>{label}</span>);
    try {
      expect(await home()).toContain('この端末で読んだ後に更新');
      mark.mockClear();
      const unread = await home('unread');
      expect(unread).toContain('ほかの人のノート');
      expect(mark).not.toHaveBeenCalled();
    } finally {
      mark.mockRestore();
    }
  });

  it('「すべての更新」と同じ範囲から、まだ読んでいないノートだけを取る。「すべての更新」では絞らない', async () => {
    await home('unread');
    const all = { state: 'published', muted: 'hide' };
    expect(api.notes.list.mock.calls).toEqual([[{ ...all, unread: 'only' }]]);
    api.notes.list.mockClear();
    await home();
    expect(api.notes.list.mock.calls).toEqual([[all]]);
  });

  it('公開されたノートがまだなければ、書く案内と「使い方」へのリンクを出す', async () => {
    state.noNotes = true;
    const html = await home();
    expect(html).toContain('ノートを書く');
    expect(html).toContain('href="/help/getting-started"');
  });

  it('どの一覧でも、除いているものに合わせた未読の数を添え、数えられなくても切り替えは使える', async () => {
    expect(await home('feed', 'hide')).toContain('（3 件）');
    expect(api.me.unreadCount).toHaveBeenLastCalledWith({ aiGenerated: 'hide' });
    api.me.unreadCount.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const html = await home();
    expect(html).not.toContain('件）');
    expect(html).toContain('/?list=unread');
  });

  it('未読の数が時間内に届かないか、一覧が先に届いたら、数を待たずに出す', async () => {
    // 数が届かないまま時間の上限になった
    api.me.unreadCount.mockReturnValueOnce(new Promise(() => {}));
    const waits = settlesWithin.getMockImplementation() ?? (async () => true);
    settlesWithin.mockResolvedValue(false);
    expect(await home()).not.toContain('件）');
    settlesWithin.mockImplementation(waits);
    // 時間の上限になる前に、一覧が届いた
    api.me.unreadCount.mockReturnValueOnce(new Promise(() => {}));
    const html = await home();
    expect(html).not.toContain('件）');
    expect(html).toContain('/?list=unread');
  });

  it('「すべて既読にする」は、未読の先頭のページにだけ出す', async () => {
    expect(await home('unread')).toContain('すべて既読にする');
    expect(await home('updates')).not.toContain('すべて既読にする');
  });

  it('すべて読んだら、未読がないことと、どうすれば並ぶかを出し、ノートを書く案内は出さない', async () => {
    state.noNotes = true;
    const html = await home('unread');
    expect(html).toContain(
      '未読のノートはありません。ほかの人がノートを公開すると、ここに並びます。',
    );
    expect(html).not.toContain('ノートを書く');
    expect(html).not.toContain('未読の続きを表示');
  });
});

describe('トップの「AI 生成を除く」', () => {
  const lists = [
    ['updates', api.notes.list, '/'],
    ['unread', api.notes.list, '/?list=unread'],
    ['feed', api.feed, '/?list=feed'],
    ['following', api.me.follows.notes, '/?list=following'],
  ] as const;
  /** 切り替えのリンク */
  const toggle = (html: string) =>
    [...html.matchAll(/<a[^>]*>(?:(?!<\/a>).)*AI 生成を除く<\/a>/gs)].map(([link]) => link);

  it.each(lists)(
    '%s は、押すと同じ一覧の先頭から AI 生成を除き、もう一度押すと戻る',
    async (list, read, all) => {
      const [off, ...others] = toggle(await home(list));
      const hiding = `${all}${all === '/' ? '?' : '&amp;'}aiGenerated=hide`;
      expect(others).toEqual([]);
      expect(off).toContain(`href="${hiding}"`);
      expect(off).not.toContain('aria-current');
      expect(read.mock.lastCall?.[0]).not.toMatchObject({ aiGenerated: 'hide' });
      const [on] = toggle(await home(list, 'hide'));
      expect(on).toContain(`href="${all}"`);
      expect(on).toContain('aria-current="true"');
      expect(read.mock.lastCall?.[0]).toMatchObject({ aiGenerated: 'hide' });
    },
  );

  it.each(lists)(
    '%s で何も並ばなければ、除いているためだと分かり、戻せる',
    async (list, _read, all) => {
      state.noNotes = true;
      state.follows = {
        ...noFollows,
        tags: [{ name: '総務', followedAt: '2026-12-01T00:00:00.000Z' }],
      };
      const html = await home(list, 'hide');
      expect(html).toContain('AI 生成を除くと、表示できるノートはありません。');
      const back = html.match(/<a([^>]*)>AI 生成も表示する/)?.[1];
      expect(back).toContain(`href="${all}"`);
      // 押すとリンクは消えるので、フォーカスを一覧の先頭へ移すリンク（ListLink）にする
      expect(back).toContain('data-list-link');
      expect(html).not.toContain('公開されたノートはまだありません');
    },
  );

  it('何もフォローしていなければ、除いていても、フォローする相手を探す案内を出す', async () => {
    state.noNotes = true;
    expect(await home('following', 'hide')).toContain('href="/settings#follows"');
  });

  it('除いて「フィード」が空でも、載る条件は開かず、「すべての更新」へのリンクでも除いたままにする', async () => {
    state.noNotes = true;
    const rules = (html: string) =>
      html.match(/<details[^>]*>(?:(?!<\/details>).)*フィードに載る条件.*?<\/details>/s)?.[0];
    const hiding = rules(await home('feed', 'hide'));
    expect(hiding).toMatch(/^<details(?![^>]* open)/);
    expect(hiding).toMatch(/href="\/\?aiGenerated=hide"[^>]*>すべての更新/);
    const all = rules(await home('feed'));
    expect(all).toMatch(/^<details[^>]* open/);
    expect(all).toMatch(/href="\/"[^>]*>すべての更新/);
  });

  it('除いた「フィード」では、見せていない項目まで確認済みにしないよう「ここまで確認」を出さない', async () => {
    const bar = vi.spyOn(feedCheck, 'FeedCheckBar').mockReturnValue(<span>確認のバー</span>);
    try {
      const filtered = await home('feed', 'hide');
      expect(filtered).not.toContain('確認のバー');
      expect(filtered).toContain('非表示の更新まで確認済み');
      expect(filtered).toContain('絞り込みを解除するには');
      state.noNotes = true;
      for (const cursor of [undefined, 'next']) {
        const empty = await home('feed', 'hide', cursor);
        expect(empty).toContain('絞り込みを解除するには');
        expect(empty.includes('これより前にフィードに載ったノートはありません。')).toBe(!!cursor);
        expect(empty).not.toContain('確認のバー');
      }
      state.noNotes = false;
      expect(await home('feed')).not.toContain('非表示の更新まで確認済み');
      expect(await home('feed')).toContain('確認のバー');
    } finally {
      bar.mockRestore();
    }
  });

  it('除いて「フォロー中」を開いても、見せていない新着を既読にしない', async () => {
    await home('following', 'hide');
    expect(api.notifications.list).not.toHaveBeenCalled();
    await home('following');
    expect(api.notifications.list).toHaveBeenCalled();
  });
});
