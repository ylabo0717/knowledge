// @vitest-environment jsdom

import type { ComponentProps } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../i18n/testing';
import { listPage } from '../lib/list-page';

// 画面の移動はテストが行うので、リンクと欄はブラウザーのものにする
vi.mock('next/link', () => ({ default: (props: ComponentProps<'a'>) => <a {...props} /> }));
vi.mock('next/form', () => ({ default: (props: ComponentProps<'form'>) => <form {...props} /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }));

import { ListForm } from './list-start';
import { PagedList } from './paged-list';

const words = { label: '更新', more: '次へ', end: 'これより前にはありません' };
const toStart = wordsIn('PagedList')('toStart');
/** 位置ごとの、並ぶものと続きの位置。null は取れなかった位置 */
const pages: Record<string, { items: string[]; nextCursor: string | null } | null> = {
  '': { items: ['a', 'b'], nextCursor: '2' },
  '2': { items: ['c'], nextCursor: '3' },
  '3': { items: [], nextCursor: null },
  broken: null,
};

let root: Root;
let container: HTMLElement;

/** q で探した一覧の、cursor の位置のページ。検索欄は、画面と同じく言葉が替わると作り直す */
function Page({ q = '', cursor = '' }: { q?: string; cursor?: string }) {
  return (
    <WithMessages>
      <ListForm key={q} action="/search">
        <input name="q" defaultValue={q} />
      </ListForm>
      <a href="/elsewhere">ほか</a>
      <a href={`/search?q=${q}`}>切り替え</a>
      <PagedList
        page={listPage(cursor || undefined, pages[cursor] ?? null)}
        words={words}
        firstPath={`/search?q=${q}`}
        nextPath={(next) => `/search?q=${q}&cursor=${next}`}
        none={<p>なし</p>}
      >
        {(items) =>
          items.map((id) => (
            <li key={id}>
              <a href={`/notes/${id}`}>{id}</a>
            </li>
          ))
        }
      </PagedList>
    </WithMessages>
  );
}

const show = (props: ComponentProps<typeof Page>) =>
  act(async () => root.render(<Page {...props} />));

/** リンクで移る（Next.js と同じく、押したあとで新しい履歴の項目を足し、中身を替える） */
async function follow(name: string, props: ComponentProps<typeof Page>, init?: MouseEventInit) {
  const link = [...container.querySelectorAll('a')].find((a) => a.textContent === name);
  if (link === undefined) throw new Error(`${name} のリンクがない`);
  link.focus();
  link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
  const from = window.history.state;
  window.history.pushState({}, '', link.getAttribute('href'));
  await show(props);
  return { link, from };
}

/** 履歴を戻る。state は、戻る先の履歴の項目に残っているもの */
async function back(state: unknown, props: ComponentProps<typeof Page>) {
  window.history.replaceState(state, '', '/search');
  window.dispatchEvent(new PopStateEvent('popstate', { state }));
  await show(props);
}

const focused = () => document.activeElement;
const listStart = () => container.querySelector('[role="group"]');

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState({}, '', '/search');
  container = document.createElement('main');
  document.body.append(container);
  // リンクと欄の既定の動き（ページを移る）を止める
  container.addEventListener('click', (event) => event.preventDefault());
  container.addEventListener('submit', (event) => event.preventDefault());
  root = createRoot(container);
  await show({});
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('続き・終わり・先頭のページを開くと、新しい一覧の先頭にフォーカスを移す', async () => {
  await follow('次へ', { cursor: '2' });
  expect(focused()).toBe(listStart());
  expect(focused()?.getAttribute('aria-label')).toBe('更新');
  await follow('次へ', { cursor: '3' });
  expect(focused()).toBe(listStart());
  await follow(toStart, {});
  expect(focused()).toBe(listStart());
});

it('続きを読み込めなくても、案内の先頭にフォーカスを移す', async () => {
  await follow('次へ', { cursor: 'broken' });
  expect(focused()).toBe(listStart());
});

it('検索すると、欄が作り直されても、結果の先頭にフォーカスを移す', async () => {
  const input = container.querySelector('input');
  input?.focus();
  container.querySelector('form')?.requestSubmit();
  window.history.pushState({}, '', '/search?q=x');
  await show({ q: 'x' });
  expect(container.querySelector('input')).not.toBe(input);
  expect(focused()).toBe(listStart());
});

it('name="action" の欄がある一覧（監査ログ）でも、探すと結果の先頭にフォーカスを移す', async () => {
  const form = container.querySelector('form');
  const input = container.querySelector('input');
  if (form === null || input === null) throw new Error('検索欄がない');
  // ブラウザーでは、中の欄の name が form の属性を隠し、form.action がその欄になる。jsdom は隠さない
  Object.defineProperty(form, 'action', { value: input });
  input.focus();
  form.requestSubmit();
  window.history.pushState({}, '', '/search?q=x');
  await show({ q: 'x' });
  expect(focused()).toBe(listStart());
});

it('戻ると、押した続きへのリンクにフォーカスを戻す。もう一度戻しても動かさない', async () => {
  const { from } = await follow('次へ', { cursor: '2' });
  await back(from, {});
  expect(focused()?.getAttribute('href')).toBe('/search?q=&cursor=2');
  expect(window.history.state).toEqual({});
});

it('戻ると、同じ行き先のリンクが上にあっても、押した先頭へのリンクにフォーカスを戻す', async () => {
  await follow('次へ', { cursor: '2' });
  const { from } = await follow(toStart, {});
  await back(from, { cursor: '2' });
  expect(focused()?.textContent).toBe(toStart);
});

it('続きから戻ったあとに進むと、下に残った続きへのリンクではなく、一覧の先頭にフォーカスを移す', async () => {
  const { from } = await follow('次へ', { cursor: '2' });
  await back(from, {});
  expect(focused()?.textContent).toBe('次へ');
  await back({}, { cursor: '2' });
  expect(focused()).toBe(listStart());
});

it('進んだ先に続きがなく、押していたリンクが消えても、一覧の先頭にフォーカスを移す', async () => {
  await follow('次へ', { cursor: '2' });
  const { from } = await follow('次へ', { cursor: '3' });
  await back(from, { cursor: '2' });
  await back({}, { cursor: '3' });
  expect(focused()).toBe(listStart());
});

it('一覧の外にフォーカスがあるまま戻る・進むで替わっても、フォーカスを動かさない', async () => {
  await follow('次へ', { cursor: '2' });
  container.querySelector('input')?.focus();
  await back({}, { cursor: '3' });
  expect(focused()).toBe(container.querySelector('input'));
});

it('待つ間にほかの所へ移ったフォーカスは奪わない', async () => {
  const link = [...container.querySelectorAll('a')].find((a) => a.textContent === '次へ');
  link?.click();
  container.querySelector('input')?.focus();
  window.history.pushState({}, '', '/search?q=&cursor=2');
  await show({ cursor: '2' });
  expect(focused()).toBe(container.querySelector('input'));
});

it('続きを待つ間に戻ったりほかのリンクを押したりしたら、あとで替わった一覧へ移さない', async () => {
  const more = () => [...container.querySelectorAll('a')].find((a) => a.textContent === '次へ');
  more()?.click();
  window.dispatchEvent(new PopStateEvent('popstate'));
  await show({ q: 'y' });
  expect(focused()).toBe(document.body);
  more()?.click();
  [...container.querySelectorAll('a')].find((a) => a.textContent === 'ほか')?.click();
  await show({ q: 'z' });
  expect(focused()).toBe(document.body);
});

it('新しいタブで開いたときと、ほかのわけで一覧が替わったときは、フォーカスを動かさない', async () => {
  const { link } = await follow('次へ', { cursor: '2' }, { ctrlKey: true });
  expect(focused()).toBe(link);
  await show({ q: 'x' });
  expect(focused()).not.toBe(listStart());
});

/** 並びを ids に取り直す（読んだノートが未読の一覧から消えるときなど） */
async function reread(ids: string[]) {
  const before = pages[''];
  pages[''] = { items: ids, nextCursor: null };
  await show({});
  pages[''] = before ?? null;
}
const linkTo = (id: string) => container.querySelector<HTMLElement>(`a[href="/notes/${id}"]`);

it('取り直してフォーカスのある行が消えたら、その位置に来た行へ移す。最後の行なら前の行、1 件もなければ一覧の先頭', async () => {
  await reread(['a', 'b', 'c']);
  linkTo('b')?.focus();
  await reread(['a', 'c']);
  expect(focused()).toBe(linkTo('c'));
  await reread(['a']);
  expect(focused()).toBe(linkTo('a'));
  await reread([]);
  expect(focused()).toBe(listStart());
});

it('取り直して行が消えても、フォーカスのある行が残っているか、フォーカスがほかの所にあれば動かさない', async () => {
  await reread(['a', 'b', 'c']);
  linkTo('b')?.focus();
  await reread(['b', 'c']);
  expect(focused()).toBe(linkTo('b'));
  linkTo('b')?.blur();
  await reread(['c']);
  expect(focused()).toBe(document.body);
});
