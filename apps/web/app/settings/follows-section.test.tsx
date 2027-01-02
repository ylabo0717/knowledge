// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act, use, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import type { MyFollows, TagCount } from '../../lib/api';

const sato = { id: 'u1', handle: 'sato', displayName: '佐藤 花子', disabled: false };
const suzuki = { id: 'u2', handle: 'suzuki', displayName: '鈴木 一郎', disabled: false };

const api = vi.hoisted(() => ({
  sent: [] as unknown[],
  refreshed: 0,
  /** 画面の読み直しが始まったときにすること */
  onRefresh: () => {},
  /** 送った状態と違う状態を返す（ほかの画面の書き込みが先に入ったなど） */
  contrary: false,
  error: null as Error | null,
  people: [] as { id: string; handle: string; displayName: string; disabled: boolean }[],
  tags: [] as TagCount[],
  searchFails: false,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: () => {
      api.refreshed++;
      api.onRefresh();
    },
  }),
}));
vi.mock('../../lib/api', () => {
  const write = (name: string, key: 'following' | 'muted', on: boolean) => async (to: object) => {
    api.sent.push({ [name]: to });
    if (api.error) throw api.error;
    return { [key]: on !== api.contrary };
  };
  return {
    browserApi: {
      users: {
        list: async (input: unknown) => {
          api.sent.push({ search: input });
          if (api.searchFails) throw new Error('届かない');
          return { users: api.people };
        },
        follow: write('followUser', 'following', true),
        unfollow: write('unfollowUser', 'following', false),
        mute: write('muteUser', 'muted', true),
        unmute: write('unmuteUser', 'muted', false),
      },
      tags: {
        list: async () => ({ tags: api.tags }),
        follow: write('follow', 'following', true),
        unfollow: write('unfollow', 'following', false),
        mute: write('mute', 'muted', true),
        unmute: write('unmute', 'muted', false),
      },
      notes: {
        mute: write('muteNote', 'muted', true),
        unmute: write('unmuteNote', 'muted', false),
      },
      notifications: { count: async () => ({ unseen: 0, followed: false }) },
    },
  };
});

import { noteMutes } from '../../lib/note-mutes';
import { FollowsSection } from './follows-section';

const at = (day: number) => `2026-12-${day}T00:00:00Z`;
const react = { name: 'react', followedAt: at(20) };
const nippo = { name: '日報', mutedAt: at(18) };

let root: Root;
const render = (follows: MyFollows | null, initialTab?: 'follow' | 'mute') =>
  act(async () =>
    root.render(
      <WithMessages>
        <FollowsSection follows={follows} initialTab={initialTab} />
      </WithMessages>,
    ),
  );
const show = (follows: Partial<MyFollows> = {}) =>
  render({ tags: [], mutedTags: [], authors: [], mutedAuthors: [], mutedNotes: [], ...follows });

const lists = (...tags: MyFollows['tags']): MyFollows => ({
  tags,
  mutedTags: [],
  authors: [],
  mutedAuthors: [],
  mutedNotes: [],
});
/** 読み直し中の画面を動かす口。arrive は一覧を届け、finish は最後の読み直しを終える */
const reload = { arrive: (_: MyFollows) => {}, finish: () => {} };
const loaded = Promise.resolve();
/** 読み直しが始まると、finish を呼ぶまで transition を待たせる画面 */
function ReloadingPage({ initial }: { initial: MyFollows }) {
  const [follows, setFollows] = useState(initial);
  const [reading, setReading] = useState<Promise<void>>(loaded);
  useEffect(() => {
    reload.arrive = setFollows;
    api.onRefresh = () =>
      setReading(
        new Promise((resolve) => {
          reload.finish = resolve;
        }),
      );
  }, []);
  use(reading);
  return <FollowsSection follows={follows} />;
}

const box = () => document.querySelector<HTMLInputElement>('input[type="search"]');
/** 欄の値を打った値にし、入力のイベントを送る。変換中は composing を true にする */
const type = (value: string, composing = false) =>
  act(async () => {
    const input = box();
    if (input === null) throw new Error('検索欄がない');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: composing }));
  });
/** 入力が止まったことにする */
const settle = () => act(async () => vi.runAllTimersAsync());
const search = async (value: string) => {
  await type(value);
  await settle();
};

/** 読み上げの名前が name のボタン */
const button = (name: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
const press = (name: string) =>
  act(async () => {
    const target = button(name);
    if (target === null) throw new Error(`「${name}」のボタンがない`);
    target.focus();
    target.click();
  });
const tabs = () => [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
const tab = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((each) =>
    each.textContent?.startsWith(name),
  );
/** 並んでいる行の、相手の名前とボタンの文字 */
const rows = () =>
  [...document.querySelectorAll('li')].map((row) => [
    row.querySelector('a')?.textContent,
    ...[...row.querySelectorAll('button')].map((each) => each.textContent),
  ]);
const status = () => document.querySelector('[role="status"]')?.textContent;
const alert = () => document.querySelector('[role="alert"]');

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  Object.assign(api, {
    sent: [],
    refreshed: 0,
    onRefresh: () => {},
    contrary: false,
    error: null,
    people: [sato],
    tags: [
      { name: 'react', count: 12 },
      { name: '日報', count: 3 },
    ],
    searchFails: false,
  });
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('一覧', () => {
  it('続けて押したとき、前に始めた読み直しの古い一覧では、あとから押した結果を戻さない', async () => {
    const vue = { name: 'vue', followedAt: at(19) };
    await act(async () =>
      root.render(
        <WithMessages>
          <ReloadingPage initial={lists(react, vue)} />
        </WithMessages>,
      ),
    );
    await press('「react」のフォローを解除');
    await press('「vue」のフォローを解除');
    // react だけを解除したときの一覧が、あとから届く
    await act(async () => reload.arrive(lists(vue)));
    expect(tabs()[0]).toBe('フォロー中 0');
    // 最後の読み直しが届けば、その一覧に合わせる（ほかの画面でフォローした go が並ぶ）
    await act(async () => {
      reload.arrive(lists({ name: 'go', followedAt: at(21) }));
      reload.finish();
    });
    expect(tabs()[0]).toBe('フォロー中 1');
    expect(rows()[0]?.[0]).toBe('go');
  });

  it('初めに開くタブを選べる（トップの「ミュートを見る」から来たとき）', async () => {
    await render({ ...lists(react), mutedTags: [nippo] }, 'mute');
    expect(rows()).toEqual([['日報', 'ミュートを解除']]);
  });

  it('フォローもミュートもなくても、検索欄と、どうすれば並ぶかを出す', async () => {
    await show();
    expect(document.querySelector('h3#follows')?.textContent).toBe('フォローとミュート');
    expect(box()?.getAttribute('aria-label')).toBe('人やタグを検索');
    expect(tabs()).toEqual(['フォロー中 0', 'ミュート中 0']);
    expect(document.querySelector('[role="tabpanel"]')?.textContent).toContain(
      '「フォロー」を押す',
    );
    await act(async () => tab('ミュート中')?.click());
    expect(document.querySelector('[role="tabpanel"]')?.textContent).toContain(
      '「ミュート」を押す',
    );
  });

  it('フォロー中の人とタグを新しい順に、ミュート中の人とタグは別のタブに並べる', async () => {
    await show({
      tags: [react, { name: 'csv', followedAt: at(10) }],
      authors: [{ ...sato, followedAt: at(15) }],
      mutedTags: [nippo],
      mutedAuthors: [{ ...suzuki, mutedAt: at(16) }],
    });
    expect(tabs()).toEqual(['フォロー中 3', 'ミュート中 2']);
    expect(rows()).toEqual([
      ['react', 'フォローを解除'],
      ['佐藤 花子', 'フォローを解除'],
      ['csv', 'フォローを解除'],
    ]);
    expect(document.querySelector('a[href="/users/sato"]')).not.toBeNull();
    await act(async () => tab('ミュート中')?.click());
    expect(rows()).toEqual([
      ['日報', 'ミュートを解除'],
      ['鈴木 一郎', 'ミュートを解除'],
    ]);
  });

  it('解除しても行は残り、押し間違いをその場で戻せる。件数には数えない', async () => {
    await show({ mutedTags: [nippo] });
    await act(async () => tab('ミュート中')?.click());
    await press('「日報」のミュートを解除');
    expect(rows()).toEqual([['日報', 'フォロー', 'ミュート']]);
    expect(tabs()).toEqual(['フォロー中 0', 'ミュート中 0']);
    expect(api).toMatchObject({ sent: [{ unmute: { tag: '日報' } }], refreshed: 1 });
    // キーボードでも続けて戻せるよう、フォーカスは同じ操作のボタンに残る
    expect(document.activeElement).toBe(button('「日報」をミュート'));
    // 読み直した一覧から消えても残す
    await show();
    expect(rows()).toEqual([['日報', 'フォロー', 'ミュート']]);
    await press('「日報」をミュート');
    expect(rows()).toEqual([['日報', 'ミュートを解除']]);
    expect(tabs()).toEqual(['フォロー中 0', 'ミュート中 1']);
  });

  it('解除したタグをもう一方に入れ替えると、そのタブに移り、消えるボタンのフォーカスもそのタブに移す', async () => {
    await show({ tags: [react], mutedTags: [nippo] });
    await press('「react」のフォローを解除');
    await press('「react」をミュート');
    expect(tabs()).toEqual(['フォロー中 0', 'ミュート中 2']);
    expect(document.activeElement).toBe(tab('ミュート中'));
    await act(async () => tab('ミュート中')?.click());
    expect(rows().map(([name]) => name)).toEqual(['react', '日報']);
  });

  it('無効になった人は、解除したらボタンを出さず、解除したことだけを出す（フォローもミュートもできないため）', async () => {
    const retired = { ...sato, disabled: true };
    await show({ authors: [{ ...retired, followedAt: at(15) }] });
    expect(document.body.textContent).not.toContain('@sato');
    await press('利用を終了したユーザー のフォローを解除');
    expect(rows()).toEqual([['利用を終了したユーザー']]);
    expect(document.querySelector('li')?.textContent).toContain('フォローを解除しました');
  });

  it('無効になった人のミュートも解除できる', async () => {
    const retired = { ...sato, disabled: true };
    await render({ ...lists(), mutedAuthors: [{ ...retired, mutedAt: at(15) }] }, 'mute');
    await press('利用を終了したユーザー のミュートを解除');
    expect(api.sent).toEqual([{ unmuteUser: { handle: 'sato' } }]);
    expect(rows()).toEqual([['利用を終了したユーザー']]);
    expect(document.querySelector('li')?.textContent).toContain('ミュートを解除しました');
  });

  describe('ミュートしたノート', () => {
    const memo = { id: 'n1', title: '定例のメモ', author: suzuki, mutedAt: at(16) };

    it('ミュート中のタブに、人とタグと混ぜて、題のリンクと書いた人を並べる。題がなければ「無題」、無効になった人は「利用を終了したユーザー」', async () => {
      const retired = { ...sato, disabled: true };
      await render(
        {
          ...lists(react),
          mutedTags: [nippo],
          mutedNotes: [memo, { id: 'n2', title: '', author: retired, mutedAt: at(14) }],
        },
        'mute',
      );
      expect(tabs()).toEqual(['フォロー中 1', 'ミュート中 3']);
      expect(rows()).toEqual([
        ['日報', 'ミュートを解除'],
        ['定例のメモ', 'ミュートを解除'],
        ['無題', 'ミュートを解除'],
      ]);
      const [, first, second] = document.querySelectorAll('li');
      expect(first?.querySelector('a')?.getAttribute('href')).toBe('/notes/n1');
      expect(first?.textContent).toContain('鈴木 一郎');
      expect(second?.textContent).toContain('利用を終了したユーザー');
    });

    it('解除しても行は残り、ミュートだけをし直せる（フォローは出さない）。ほかの画面のカードもそろう', async () => {
      await render({ ...lists(), mutedNotes: [memo] }, 'mute');
      await press('「定例のメモ」のミュートを解除');
      expect(rows()).toEqual([['定例のメモ', 'ミュート']]);
      expect(tabs()).toEqual(['フォロー中 0', 'ミュート中 0']);
      expect(noteMutes.get('n1')?.on).toBe(false);
      expect(document.activeElement).toBe(button('「定例のメモ」をミュート'));
      // 読み直した一覧から消えても残す
      await render(lists(), 'mute');
      await press('「定例のメモ」をミュート');
      expect(rows()).toEqual([['定例のメモ', 'ミュートを解除']]);
      expect(noteMutes.get('n1')?.on).toBe(true);
      expect(api).toMatchObject({
        sent: [{ unmuteNote: { id: 'n1' } }, { muteNote: { id: 'n1' } }],
        refreshed: 2,
      });
    });

    it('送れなければ、行を変えずに知らせる', async () => {
      api.error = new TypeError('届かない');
      await render({ ...lists(), mutedNotes: [memo] }, 'mute');
      await press('「定例のメモ」のミュートを解除');
      expect(rows()).toEqual([['定例のメモ', 'ミュートを解除']]);
      expect(alert()?.textContent).toBe(
        'ミュートを解除できませんでした。通信状況を確認して、もう一度押してください。',
      );
    });
  });

  it('10 行を超えた分は、「すべて表示」を押すと出す', async () => {
    await show({
      tags: Array.from({ length: 12 }, (_, i) => ({ name: `tag-${i + 1}`, followedAt: at(20) })),
    });
    expect(rows()).toHaveLength(10);
    const more = [...document.querySelectorAll('button')].find(
      (each) => each.textContent === 'すべて表示（12 件）',
    );
    await act(async () => more?.click());
    expect(rows()).toHaveLength(12);
    expect(more?.isConnected).toBe(false);
    expect(document.activeElement?.textContent).toBe('tag-11');
  });
});

describe('失敗', () => {
  it('API が送った状態と違う状態を返したら、変えたことにせずに知らせる', async () => {
    api.contrary = true;
    await show({ tags: [react] });
    await press('「react」のフォローを解除');
    expect(rows()).toEqual([['react', 'フォローを解除']]);
    expect(alert()?.textContent).toBe(
      'フォローを解除できませんでした。通信状況を確認して、もう一度押してください。',
    );
    expect(api.refreshed).toBe(0);
    api.contrary = false;
    await press('「react」のフォローを解除');
    expect(alert()).toBeNull();
    expect(rows()).toEqual([['react', 'フォロー', 'ミュート']]);
  });

  it('ログインが切れていたら、ログインし直すリンクを添える', async () => {
    api.error = new ORPCError('UNAUTHORIZED', { status: 401, message: 'x' });
    await show({ tags: [react] });
    await press('「react」のフォローを解除');
    expect(alert()?.querySelector('a')?.textContent).toBe('ログインし直す');
  });

  it('読み込めなければ、そのことだけを出す。出したあとの読み直しに失敗したときは、いまの行を残す', async () => {
    await render(null);
    expect(document.body.textContent).toContain('フォローとミュートを読み込めませんでした');
    expect(box()).toBeNull();
    await show({ tags: [react] });
    await render(null);
    expect(rows()).toEqual([['react', 'フォローを解除']]);
  });
});

describe('検索', () => {
  it('人とタグを検索してフォローすると、結果のボタンが変わり、一覧の先頭に並ぶ', async () => {
    await show({ tags: [{ name: 'csv', followedAt: at(10) }] });
    await type(' re ');
    expect(status()).toBe('検索中…');
    expect(tabs()).toEqual([]);
    await settle();
    expect(api.sent).toEqual([{ search: { q: 're', limit: 10 } }]);
    expect([...document.querySelectorAll('h4')].map((h) => h.textContent)).toEqual(['人', 'タグ']);
    expect(status()).toBe('2 件を表示しています');
    expect(rows()).toEqual([
      ['佐藤 花子', 'フォロー', 'ミュート'],
      ['react', 'フォロー', 'ミュート'],
    ]);
    await press('佐藤 花子 をフォロー');
    expect(api.sent.at(-1)).toEqual({ followUser: { handle: 'sato' } });
    expect(rows()[0]).toEqual(['佐藤 花子', 'フォローを解除']);
    expect(api.refreshed).toBe(1);
    await type('');
    expect(tabs()).toEqual(['フォロー中 2', 'ミュート中 0']);
    expect(rows().map(([name]) => name)).toEqual(['佐藤 花子', 'csv']);
  });

  it('ミュートもでき、すでにフォロー・ミュートしている相手には解除を出す', async () => {
    await show({ mutedTags: [nippo] });
    api.people = [];
    await search('日');
    expect(rows()).toEqual([['日報', 'ミュートを解除']]);
    await search('react');
    await press('「react」をミュート');
    expect(rows()).toEqual([['react', 'ミュートを解除']]);
    expect(api.sent.at(-1)).toEqual({ mute: { tag: 'react' } });
    expect([...document.querySelectorAll('h4')].map((h) => h.textContent)).toEqual(['タグ']);
    api.people = [sato];
    await search('さとう');
    await press('佐藤 花子 をミュート');
    expect(rows()).toEqual([['佐藤 花子', 'ミュートを解除']]);
    expect(api.sent.at(-1)).toEqual({ muteUser: { handle: 'sato' } });
  });

  it('一致するものがなければ、検索した言葉を添えて知らせる', async () => {
    api.people = [];
    await show();
    await search('zzz');
    expect(status()).toBe('「zzz」に一致する人とタグはありません。');
    expect(rows()).toEqual([]);
  });

  it('検索できなければ、前の結果を残さずに知らせる', async () => {
    await show();
    await search('re');
    api.searchFails = true;
    await search('rea');
    expect(status()).toContain('検索できませんでした');
    expect(rows()).toEqual([]);
  });

  it('日本語の変換中は検索せず、確定したら検索する', async () => {
    await show();
    await type('さ', true);
    await settle();
    expect(api.sent).toEqual([]);
    await act(async () => {
      box()?.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    await settle();
    expect(api.sent).toEqual([{ search: { q: 'さ', limit: 10 } }]);
  });
});
