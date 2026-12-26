// @vitest-environment jsdom

import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../../i18n/testing';
import ja from '../../../messages/ja.json';

const get = vi.hoisted(() => vi.fn());
const redirect = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('../../../lib/api-server', () => ({
  serverApi: async () => ({ books: { get } }),
  forPage: (_: string, result: Promise<unknown>) => result,
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getMessages: async () => ja,
}));
vi.mock('next/navigation', () => ({
  redirect,
  useRouter: () => ({ refresh() {}, replace() {} }),
}));

import EditBookPage from './edit/page';
import BookPage from './page';

const author = { id: 'u-1', handle: 'sato', displayName: '佐藤', disabled: false };
const note = {
  id: 'n-1',
  published: true,
  title: '手順',
  author,
  visibility: 'private',
  status: 'normal',
  updatedAt: '2026-12-01T00:00:00.000Z',
};
/** 作った人に届く本。ほかの人には noteIds と outline が null で届く */
const book = {
  id: 'b-1',
  title: '運用の本',
  emoji: null,
  description: '',
  author,
  visibility: 'public',
  noteCount: 1,
  version: 1,
  createdAt: note.updatedAt,
  updatedAt: note.updatedAt,
  notes: [note],
  headings: [] as { title: string; noteId: string }[],
  noteIds: ['n-1'] as string[] | null,
  outline: [{ kind: 'note', id: 'n-1' }] as object[] | null,
};
const theirsOf = (mine: typeof book) => ({ ...mine, noteIds: null, outline: null });
const params = Promise.resolve({ id: 'b-1' });

async function textOf(page: ReactNode, shown: typeof book): Promise<string> {
  get.mockResolvedValue(shown);
  const { prelude } = await prerender(<WithMessages>{page}</WithMessages>);
  const html = await new Response(prelude).text();
  return new DOMParser().parseFromString(html, 'text/html').querySelector('main')?.innerHTML ?? '';
}

it('編集と削除、読めない人には出ないノートの印は、作った人にだけ出す', async () => {
  const hidden = 'このノートを読めない人の画面には表示されません';
  const mine = await textOf(<BookPage params={params} />, book);
  expect(['/books/b-1/edit', '削除する', hidden].map((text) => mine.includes(text))).toEqual([
    true,
    true,
    true,
  ]);
  const theirs = await textOf(<BookPage params={params} />, theirsOf(book));
  expect(theirs).toContain('手順');
  expect(['/books/b-1/edit', '削除する', hidden].map((text) => theirs.includes(text))).toEqual([
    false,
    false,
    false,
  ]);
});

it('目次に見出しを挟み、番号は見出しをまたいで通しにする', async () => {
  const notes = ['一', '二', '三'].map((title, i) => ({ ...note, id: `n-${i + 1}`, title }));
  const headings = [
    { title: '準備', noteId: 'n-2' },
    { title: '準備', noteId: 'n-3' },
  ];
  const html = await textOf(<BookPage params={params} />, { ...book, notes, headings });
  const page = new DOMParser().parseFromString(html, 'text/html');
  const parts = [...page.querySelectorAll('h2, h3, ol')].map((part) =>
    part instanceof HTMLOListElement
      ? [part.start, ...[...part.querySelectorAll('li > span')].map((n) => n.textContent)]
      : part.textContent,
  );
  expect(parts).toEqual(['目次', [1, '1'], '準備', [2, '2'], '準備', [3, '3']]);
  const plain = await textOf(<BookPage params={params} />, { ...book, notes });
  expect(plain).not.toContain('<h3');
  expect(plain.match(/<ol[^>]*>/g)).toEqual([expect.stringContaining('start="1"')]);
});

it('空の本では、作った人にだけ、ノートの足し方を案内する', async () => {
  const empty = { ...book, notes: [], noteCount: 0 };
  const guide = '「編集する」からノートを追加';
  const mine = { ...empty, noteIds: [], outline: [] };
  expect(await textOf(<BookPage params={params} />, mine)).toContain(guide);
  const theirs = await textOf(<BookPage params={params} />, theirsOf(empty));
  expect(theirs).toContain('まだノートがありません');
  expect(theirs).not.toContain(guide);
});

it('読めないノートだけが残った本では、作った人に、ノートがまだないとは言わない', async () => {
  const unreadable = { ...book, notes: [], noteCount: 0 };
  const mine = await textOf(<BookPage params={params} />, unreadable);
  expect(mine).toContain('いま読めるノートがありません');
  expect(mine).not.toContain('まだノートがありません');
  const theirs = await textOf(<BookPage params={params} />, theirsOf(unreadable));
  expect(theirs).toContain('まだノートがありません');
});

it('編集画面は、作った人だけに出し、ほかの人は本のページへ移す', async () => {
  expect(await textOf(<EditBookPage params={params} />, book)).toContain('保存する');
  expect(redirect).not.toHaveBeenCalled();
  // 本物の redirect も投げて、そこで描くのをやめる
  redirect.mockImplementation(() => {
    throw new Error('移った');
  });
  await expect(textOf(<EditBookPage params={params} />, theirsOf(book))).rejects.toThrow('移った');
  expect(redirect).toHaveBeenCalledWith('/books/b-1');
});

it('書いた人が古いとしたノートは、開く前に分かるよう、目次のリンクの名前に「古い情報」が入る', async () => {
  const notes = [note, { ...note, id: 'n-2', title: '前の手順', status: 'outdated' }];
  const html = await textOf(<BookPage params={params} />, theirsOf({ ...book, notes }));
  const links = new DOMParser()
    .parseFromString(html, 'text/html')
    .querySelectorAll('a[href*="?book="]');
  expect([...links].map((a) => a.textContent?.trim())).toEqual(['手順', '前の手順 古い情報']);
});
