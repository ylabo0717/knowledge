// @vitest-environment jsdom

import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import type { NoteSummary } from '../lib/api';
import { NoteItem } from './note-item';

const save = vi.hoisted(() => vi.fn(async () => ({ bookmarked: true })));
vi.mock('../lib/api', () => ({
  browserApi: { notes: { bookmark: save, unbookmark: async () => ({ bookmarked: false }) } },
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({}) }));

const noteOf = (overrides: Partial<NoteSummary> = {}): NoteSummary => ({
  id: 'n-1',
  published: true,
  title: '点検の手順',
  number: 1,
  tags: [],
  emoji: null,
  aiGenerated: false,
  author: { id: 'u-bob', handle: 'bob', displayName: 'Bob', disabled: false },
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  likeCount: 7,
  commentCount: 0,
  ...overrides,
});

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('ul')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const show = (
  note: NoteSummary,
  { locale, ...props }: Partial<ComponentProps<typeof NoteItem>> & { locale?: 'ja' | 'en' } = {},
) =>
  act(async () =>
    root.render(
      <WithMessages locale={locale}>
        <NoteItem note={note} {...props} />
      </WithMessages>,
    ),
  );

/** コメントの欄へのリンクの、行き先と読み上げの名前（aria-hidden を除いた文字）。なければ null */
const commentsLink = () => {
  const link = document.querySelector<HTMLAnchorElement>('a[href$="#note:comments"]');
  if (link === null) return null;
  const spoken = link.cloneNode(true) as HTMLElement;
  for (const hidden of spoken.querySelectorAll('[aria-hidden]')) hidden.remove();
  return { href: link.getAttribute('href'), name: spoken.textContent };
};

it('同じカードで付け直しても本の位置を送り、題からは単体を開ける', async () => {
  await show(noteOf({ id: 'spring' }), { bookmarked: true, bookmarkBookId: 'course' });
  const button = document.querySelector<HTMLButtonElement>('button[aria-label^="ブックマーク"]');
  expect(button?.getAttribute('aria-pressed')).toBe('true');
  await act(async () => button?.click());
  expect(button?.getAttribute('aria-pressed')).toBe('false');
  await act(async () => button?.click());
  expect(save).toHaveBeenCalledWith({ id: 'spring', bookId: 'course' });
  expect(document.querySelector('a')?.getAttribute('href')).toBe('/notes/spring');
});

describe('カードのコメントの数', () => {
  it.each([
    ['ja', 3, 'コメント 3 件'],
    ['ja', 0, 'コメント 0 件'],
    ['en', 1, '1 comment'],
    ['en', 0, '0 comments'],
  ] as const)(
    '%s で %i 件なら「%s」という名前の、コメントの欄へのリンクを出す（0 も出す）',
    async (locale, commentCount, name) => {
      await show(noteOf({ id: 'a/b', commentCount }), { locale });
      expect(commentsLink()).toEqual({ href: '/notes/a%2Fb#note:comments', name });
    },
  );

  it('題のリンクの行き先は変えず、題のリンクの中には入れない', async () => {
    await show(noteOf());
    const [title, , comments] = document.querySelectorAll('a');
    expect(title?.getAttribute('href')).toBe('/notes/n-1');
    expect(comments?.getAttribute('href')).toBe('/notes/n-1#note:comments');
    expect(comments?.parentElement?.closest('a')).toBeNull();
  });

  it('まだ公開していないノートには出さない', async () => {
    await show(noteOf({ published: false }));
    expect(document.querySelector('a')?.getAttribute('href')).toBe('/notes/n-1/edit');
    expect(commentsLink()).toBeNull();
  });
});

it('書いた人が古いとしたノートは、題のリンクの説明でも「古い情報」と伝える。ほかのノートには付けない', async () => {
  const description = () => {
    const link = document.querySelector('a[href="/notes/n-1"]');
    return document.getElementById(link?.getAttribute('aria-describedby') ?? '')?.textContent;
  };
  await show(noteOf());
  expect(description()).toBeUndefined();
  await show(noteOf({ status: 'outdated' }));
  expect(description()).toBe('古い情報');
});

it('ブックマークでは同じ題でもリンクの名前と書き出しから会社と金額を区別できる', async () => {
  for (const [number, bookmarkExcerpt] of [
    [21, '甲 123円'],
    [22, '乙 456円'],
    [23, '丙 789円'],
    [24, null],
  ] as const) {
    await show(noteOf({ number, title: '見積' }), { bookmarked: true, bookmarkExcerpt });
    const link = document.querySelector('a[href="/notes/n-1"]');
    expect(link?.textContent).toContain(`見積 #${number}`);
    if (bookmarkExcerpt) expect(document.body.textContent).toContain(bookmarkExcerpt);
    else expect(document.body.textContent).not.toContain('丙');
  }
});
