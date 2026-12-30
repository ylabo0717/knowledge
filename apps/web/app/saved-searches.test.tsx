// @vitest-environment jsdom

import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import type { SearchQuery } from '../lib/note-display';
import {
  type SavedConditions,
  savedConditionsOf,
  savedSearches,
  saveSearch,
} from '../lib/saved-searches';

const USER = '019fdc00-0000-7000-8000-000000000001';
const QUERY: SearchQuery = { q: '障害', match: 'hybrid', sort: 'relevance', target: 'any' };
/** だれが見ているかの確認。hold の間は、answer を呼ぶまで返らない */
const me = vi.hoisted(() => ({
  id: '',
  hold: false,
  answer: () => {},
}));
vi.mock('../lib/api', () => ({
  browserApi: {
    me: {
      get: () =>
        new Promise((resolve) => {
          me.answer = () => resolve({ id: me.id });
          if (!me.hold) me.answer();
        }),
    },
  },
}));

import { SaveSearch } from './saved-searches';

let root: Root;
/** 検索の結果の画面。shown が false なら、ほかのページへ移って隠れている */
const show = (shown = true) =>
  act(async () =>
    root.render(
      <WithMessages>
        <Activity mode={shown ? 'visible' : 'hidden'}>
          <SaveSearch query={QUERY} />
        </Activity>
      </WithMessages>,
    ),
  );
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  me.id = USER;
  me.hold = false;
  localStorage.clear();
  saveSearch(localStorage, USER, savedConditionsOf(QUERY) as SavedConditions);
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await show();
  await act(async () => button('名前を変更')?.click());
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const button = (name: string) =>
  [...document.querySelectorAll('button')].find((el) => el.textContent === name);
const field = () => document.querySelector<HTMLInputElement>('input[name=name]');
const type = (value: string) =>
  act(async () => {
    const element = field();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, value);
    element?.dispatchEvent(new Event('input', { bubbles: true }));
  });
const saveName = () => act(async () => button('名前を保存')?.click());
const names = () => savedSearches(localStorage, USER).map((search) => search.name);

it('名前を変えたら欄を閉じて、操作の行のボタンへフォーカスを移す', async () => {
  await type('週次');
  await saveName();
  expect(names()).toEqual(['週次']);
  expect(field()).toBeNull();
  expect(document.activeElement?.textContent).toBe('名前を変更');
});

it('別の人がログインし直していたら、前の人の画面からは端末の記録を変えない', async () => {
  const before = { ...localStorage };
  me.id = '019fdc00-0000-7000-8000-000000000002';
  await type('週次');
  await saveName();
  expect({ ...localStorage }).toEqual(before);
});

it('保存を待つ間に名前を書き足したら、欄を閉じず、書いた文字とフォーカスを残す', async () => {
  me.hold = true;
  await type('週次');
  field()?.focus();
  await saveName();
  await type('週次の確認');
  field()?.focus();
  await act(async () => me.answer());
  expect(names()).toEqual(['週次']);
  expect(field()?.value).toBe('週次の確認');
  expect(document.activeElement).toBe(field());
});

it('削除を待つ間にほかの所へ移ったら、フォーカスを奪わない', async () => {
  me.hold = true;
  button('保存した検索を削除')?.focus();
  await act(async () => button('保存した検索を削除')?.click());
  document.querySelector('summary')?.focus();
  await act(async () => me.answer());
  expect(names()).toEqual([]);
  expect(document.activeElement?.tagName).toBe('SUMMARY');
});

it('名前を保存する間に、一緒に消える欄のボタンへ移っても、操作の行のボタンへフォーカスを移す', async () => {
  me.hold = true;
  field()?.focus();
  await saveName();
  button('キャンセル')?.focus();
  await act(async () => me.answer());
  expect(field()).toBeNull();
  expect(document.activeElement?.textContent).toBe('名前を変更');
});

it('条件を保存してから離れて「戻る」で来ても、ボタンへフォーカスを移さない', async () => {
  await act(async () => button('保存した検索を削除')?.click());
  await act(async () => button('この条件を保存')?.click());
  const link = document.querySelector<HTMLInputElement>('input[aria-label="検索条件のリンク"]');
  expect(link?.value).toBe(`${window.location.origin}/search?q=%E9%9A%9C%E5%AE%B3&match=hybrid`);
  expect(document.body.textContent).toContain(
    'この端末にだけ保存しました。ログアウトすると削除されます。',
  );
  expect(field()).toBeNull();
  expect(document.activeElement?.textContent).toBe('名前を変更');
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  await show(false);
  await show();
  expect(document.activeElement).toBe(document.body);
});
it.each([true, false])(
  'コピーする前にリンクを開く人の保存範囲を説明する（ブックマーク内=%s）',
  async (personal) => {
    const writeText = vi.fn(async (_url: string) => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const query: SearchQuery = personal ? { ...QUERY, scope: 'bookmarks' } : QUERY;
    await act(async () =>
      root.render(
        <WithMessages>
          <SaveSearch query={query} />
        </WithMessages>,
      ),
    );
    const copy = button('リンクをコピー');
    expect(copy).toBeDefined();
    expect(document.body.textContent?.includes('リンクを開いた人がブックマーク')).toBe(personal);
    await act(async () => copy?.click());
    const url = new URL(writeText.mock.calls[0]?.[0] ?? '');
    expect(url.searchParams.get('scope')).toBe(personal ? 'bookmarks' : null);
    expect(url.searchParams.get('q')).toBe(QUERY.q);
    expect(url.href).not.toContain(USER);
  },
);
