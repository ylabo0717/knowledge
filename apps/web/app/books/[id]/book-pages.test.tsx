// @vitest-environment jsdom

import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../../i18n/testing';
import ja from '../../../messages/ja.json';

const get = vi.hoisted(() => vi.fn());
const reads = vi.hoisted(() => vi.fn(async () => ({ noteIds: [] as string[] })));
const redirect = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('../../../lib/api-server', () => ({
  serverApi: async () => ({ books: { get, reads } }),
  forPage: (_: string, result: Promise<unknown>) => result,
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getTimeZone: async () => 'Asia/Tokyo',
  getMessages: async () => ja,
}));
vi.mock('next/navigation', () => ({
  redirect,
  useRouter: () => ({ refresh() {}, replace() {} }),
}));

import { BookItem } from '../book-item';
import EditBookPage from './edit/page';
import BookPage from './page';

const author = { id: 'u-1', handle: 'sato', displayName: '佐藤', disabled: false };
const note = {
  id: 'n-1',
  number: 51,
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

it('目次に見出しを挟み、読む順とノート番号を区別する', async () => {
  const notes = ['一', '二', '三'].map((title, i) => ({
    ...note,
    id: `n-${i + 1}`,
    number: 51 - i,
    title,
  }));
  const headings = [
    { title: '準備', noteId: 'n-2' },
    { title: '準備', noteId: 'n-3' },
  ];
  const html = await textOf(<BookPage params={params} />, { ...book, notes, headings });
  const page = new DOMParser().parseFromString(html, 'text/html');
  const parts = [...page.querySelectorAll('h2, h3, ol')].map((part) =>
    part instanceof HTMLOListElement
      ? [
          part.start,
          ...[...part.querySelectorAll('a[href*="?book="]')].map((n) => n.textContent.trim()),
        ]
      : part.textContent,
  );
  expect(parts).toEqual(['目次', [1, '#51 一'], '準備', [2, '#50 二'], '準備', [3, '#49 三']]);
  const plain = await textOf(<BookPage params={params} />, { ...book, notes });
  expect(plain).not.toContain('<h3');
  expect(plain.match(/<ol[^>]*>/g)).toEqual([expect.stringContaining('start="1"')]);
});

it('目次での位置が変わっても、同じノート番号から同じ手順に進める', async () => {
  const current = { ...note, id: 'current', number: 87, title: '現行手順', visibility: 'public' };
  const old = { ...note, id: 'old', number: 12, title: '旧手順', visibility: 'public' };
  for (const notes of [
    [old, note, current],
    [old, current],
  ]) {
    const shown = theirsOf({ ...book, notes, noteCount: notes.length });
    const html = await textOf(<BookPage params={params} />, shown);
    const page = new DOMParser().parseFromString(html, 'text/html');
    const link = page.querySelector('a[href="/notes/current?book=b-1"]');
    expect(link?.textContent.trim()).toBe('#87 現行手順');
    expect(page.body.textContent.includes('#51')).toBe(notes.includes(note));
  }
});

it('読めないノートの件数と編集上の位置は本の持ち主だけに示す', async () => {
  const partial = {
    ...book,
    noteIds: ['n-1', 'hidden-a', 'n-3', 'hidden-b'],
    notes: [note, { ...note, id: 'n-3', number: 53 }],
    noteCount: 2,
  };
  const html = await textOf(<BookPage params={params} />, partial);
  expect(html).toContain('4 件中 2 件のノートを読めません');
  expect(html).toContain('編集画面の 2、4 番目です');
  expect(html).not.toContain('hidden-a');
  const theirs = await textOf(<BookPage params={params} />, theirsOf(partial));
  expect(theirs).not.toContain('件のノートを読めません');
  expect(theirs).not.toContain('編集画面で確認する');
});

it('空の本では、作った人にだけ、ノートの足し方を案内する', async () => {
  const empty = { ...book, notes: [], noteCount: 0 };
  const guide = '「編集する」からノートを追加';
  const mine = { ...empty, noteIds: [], outline: [] };
  expect(await textOf(<BookPage params={params} />, mine)).toContain(guide);
  const theirs = await textOf(<BookPage params={params} />, theirsOf(empty));
  expect(theirs).toContain('現在表示できるノートはありません');
  expect(theirs).not.toContain(guide);
});

it('読めないノートだけが残った本では、作った人に、ノートがまだないとは言わない', async () => {
  const unreadable = { ...book, notes: [], noteCount: 0 };
  const mine = await textOf(<BookPage params={params} />, unreadable);
  expect(mine).toContain('いま読めるノートがありません');
  expect(mine).not.toContain('まだノートがありません');
  const theirs = await textOf(<BookPage params={params} />, theirsOf(unreadable));
  expect(theirs).toContain('現在表示できるノートはありません');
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
  const notes = [note, { ...note, id: 'n-2', number: 32, title: '前の手順', status: 'outdated' }];
  const html = await textOf(<BookPage params={params} />, theirsOf({ ...book, notes }));
  const links = new DOMParser()
    .parseFromString(html, 'text/html')
    .querySelectorAll('li a[href*="?book="]');
  expect([...links].map((a) => a.textContent?.trim())).toEqual([
    '#51 手順',
    '#32 前の手順 古い情報',
  ]);
});

it('ノートだけを改訂した場合、本の情報とノートの更新日時を分けて示す', async () => {
  const changed = '2026-12-25T00:00:00.000Z';
  const html = await textOf(<BookPage params={params} />, {
    ...book,
    notes: [{ ...note, updatedAt: changed }],
  });
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(doc.querySelector(`time[datetime="${book.updatedAt}"]`)?.textContent).toContain(
    '本の情報と目次の更新',
  );
  expect(doc.querySelector(`li time[datetime="${changed}"]`)?.parentElement?.textContent).toContain(
    'ノートの更新',
  );
});

it('一覧と収録先で使う本のカードは、更新日時が本の情報と目次のものだと示す', async () => {
  const html = await textOf(
    <main>
      <ul>
        <BookItem book={{ ...book, visibility: 'public' }} />
      </ul>
    </main>,
    book,
  );
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(
    doc.querySelector(`time[datetime="${book.updatedAt}"]`)?.parentElement?.textContent,
  ).toContain('本の情報と目次の更新');
});

it('読んだノートに印を付け、途中まで読んだ本では続きから読める。印を読み込めなくても、最初から読める', async () => {
  const notes = ['n-1', 'n-2', 'n-3'].map((id) => ({ ...note, id, title: id }));
  const shown = theirsOf({ ...book, notes });
  const seen = async () => {
    const html = await textOf(<BookPage params={params} />, shown);
    const page = new DOMParser().parseFromString(html, 'text/html');
    return {
      read: [...page.querySelectorAll('li')].map((row) => row.textContent.includes('既読')),
      starts: [...page.querySelectorAll('a[href*="?book="]:not(li a)')].map((a) => [
        a.textContent,
        a.getAttribute('href'),
      ]),
    };
  };
  const start = ['最初から読む', '/notes/n-1?book=b-1'];
  expect(await seen()).toEqual({ read: [false, false, false], starts: [start] });
  reads.mockResolvedValueOnce({ noteIds: ['n-1', 'n-3'] });
  expect(await seen()).toEqual({
    read: [true, false, true],
    starts: [['続きから読む', '/notes/n-2?book=b-1'], start],
  });
  reads.mockResolvedValueOnce({ noteIds: ['n-1', 'n-2', 'n-3'] });
  expect(await seen()).toEqual({ read: [true, true, true], starts: [start] });
  reads.mockRejectedValueOnce(new Error('つながらない'));
  expect(await seen()).toEqual({ read: [false, false, false], starts: [start] });
});
