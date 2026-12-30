// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/notes/n' }));
const notes = vi.hoisted(() => ({
  like: vi.fn(),
  unlike: vi.fn(),
  bookmark: vi.fn(),
  unbookmark: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({ browserApi: { notes } }));

import { BookmarkButton } from '../../bookmark-button';
import { LikeButton, LikeScope } from './like-button';
import { SideReactions } from './side-reactions';

let root: Root;
// ブックマークの状態はノートごとにタブで覚えるので、テストごとに別のノートにする
let id = 'n-0';
const inSide = (name: string) => find('aside', name);
const inBody = (name: string) => find('section', name);
const find = (area: string, name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(`${area} button`)].find((button) =>
    button.textContent?.includes(name),
  );
const press = (button: HTMLButtonElement | undefined) => act(async () => button?.click());
const pressed = (name: string) =>
  [inSide(name), inBody(name)].map((button) => button?.getAttribute('aria-pressed'));

const render = (canLike: boolean) =>
  act(async () =>
    root.render(
      <WithMessages>
        <LikeScope id={id} initial={{ count: 2, liked: false }} canLike={canLike} hint={null}>
          <SideReactions
            revision={7}
            id={id}
            target={{ title: '手順', number: 42 }}
            bookmarked={false}
          />
          <section>
            <LikeButton place="bottom" />
            <BookmarkButton
              id={id}
              target={{ title: '手順', number: 42 }}
              initial={false}
              place="note-bottom"
            />
          </section>
        </LikeScope>
      </WithMessages>,
    ),
  );

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  for (const call of Object.values(notes)) call.mockReset();
  id = `n-${Number(id.slice(2)) + 1}`;
  root = createRoot(document.body);
  await render(true);
});
afterEach(async () => {
  await act(async () => root.unmount());
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

it('いいねは、本文の横と下のどちらで押しても、両方の状態と数がそろう', async () => {
  notes.like.mockResolvedValue({ count: 3, liked: true });
  notes.unlike.mockResolvedValue({ count: 2, liked: false });
  await press(inSide('いいね'));
  expect(pressed('いいね')).toEqual(['true', 'true']);
  expect(inBody('いいね')?.textContent).toContain('3');
  await press(inBody('いいね'));
  expect(pressed('いいね')).toEqual(['false', 'false']);
  expect(inSide('いいね')?.textContent).toContain('2');
});

it('いいねを送っている間は、どちらのボタンからも送らない', async () => {
  let answer: (likes: { count: number; liked: boolean }) => void = () => {};
  notes.like.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await press(inSide('いいね'));
  await press(inBody('いいね'));
  expect(notes.like).toHaveBeenCalledTimes(1);
  await act(async () => answer({ count: 3, liked: true }));
  expect(pressed('いいね')).toEqual(['true', 'true']);
});

it('いいねできなければ状態を変えず、押したボタンのそばにだけ知らせる', async () => {
  notes.like.mockRejectedValue(new TypeError('Failed to fetch'));
  await press(inSide('いいね'));
  expect(pressed('いいね')).toEqual(['false', 'false']);
  expect(document.querySelector('aside [role=alert]')?.textContent).toContain(
    'いいねできませんでした',
  );
  expect(document.querySelector('section [role=alert]')).toBeNull();
});

it('本文の横のブックマークを押すと下のボタンもそろい、結果を読み上げる', async () => {
  notes.bookmark.mockResolvedValue({ bookmarked: true });
  await press(inSide('ブックマーク'));
  expect(pressed('ブックマーク')).toEqual(['true', 'true']);
  expect(document.querySelector('aside [role=status]')?.textContent).toContain(
    'ブックマークしました',
  );
  // 読み上げだけの文なので、見えないリンクに Tab で止まらせない
  expect(document.querySelector('aside [role=status] a')).toBeNull();
});

it('いいねできない人には、本文の下に数だけを出し、ボタンはどこにも出さない', async () => {
  await render(false);
  expect(pressed('いいね')).toEqual([undefined, undefined]);
  expect(document.querySelector('section')?.textContent).toContain('いいね 2');
  expect(document.querySelector('aside')?.textContent).not.toContain('いいね');
  expect(inSide('ブックマーク')).toBeDefined();
});

it('本文の横で続けて失敗したら、重ならないよう、後に押したほうのわけだけを出す', async () => {
  notes.like.mockRejectedValue(new TypeError('Failed to fetch'));
  notes.bookmark.mockRejectedValue(new TypeError('Failed to fetch'));
  const alerts = () =>
    [...document.querySelectorAll('aside [role=alert]')].map((alert) => alert.textContent);
  await press(inSide('いいね'));
  await press(inSide('ブックマーク'));
  expect(alerts()).toEqual([expect.stringContaining('ブックマークできませんでした')]);
  // ボタンの隣の数を押しただけでは変わらない
  await act(async () =>
    document.querySelector<HTMLElement>('aside button ~ span[aria-hidden]')?.click(),
  );
  expect(alerts()).toEqual([expect.stringContaining('ブックマークできませんでした')]);
  await press(inSide('いいね'));
  expect(alerts()).toEqual([expect.stringContaining('いいねできませんでした')]);
});

it('本文の横からコメント欄に移れる。読み込み中は件数を出さない', () => {
  const link = document.querySelector('aside a');
  expect(link?.getAttribute('href')).toBe('#note:comments');
  expect(link?.textContent).toBe('コメント');
});

it('ノートのリンクには、開いていたコメントや見出しを含めない', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  window.history.replaceState(null, '', '/notes/n?comment=c#section');
  await press(inSide('ノートのリンクをコピー'));
  expect(writeText).not.toHaveBeenCalled();
  await press(find('[role=dialog]', '最新のバージョンへのリンクをコピー'));
  expect(writeText).toHaveBeenCalledWith(`${location.origin}/notes/${id}`);
  await press(find('[role=dialog]', 'バージョン 7 の全文へのリンクをコピー'));
  expect(writeText).toHaveBeenLastCalledWith(
    `${location.origin}/notes/${id}/revisions/7?view=full`,
  );
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('コピーしました');
});

it('リンクをコピーできなければ、ノートの URL を表示し、次の操作で消す', async () => {
  vi.stubGlobal('navigator', {});
  await press(inSide('ノートのリンクをコピー'));
  await press(find('[role=dialog]', 'バージョン 7 の全文へのリンクをコピー'));
  const alert = () => document.querySelector('[role=dialog] [role=alert]')?.textContent;
  expect(alert()).toContain(`${location.origin}/notes/${id}/revisions/7?view=full`);
  await press(find('[role=dialog]', '最新のバージョンへのリンクをコピー'));
  expect(alert()).toContain(`${location.origin}/notes/${id}`);
  expect(alert()).not.toContain('revisions');
});
