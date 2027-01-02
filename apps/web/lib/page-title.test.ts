import { ORPCError } from '@orpc/client';
import type { Metadata } from 'next';
import type { Messages } from 'next-intl';
import { createTranslator } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateMetadata as usagePage } from '../app/admin/usage/page';
import { generateMetadata as usageReadPage } from '../app/admin/usage/read/page';
import { generateMetadata as attachmentPage } from '../app/attachments/[id]/page';
import { generateMetadata as editBookPage } from '../app/books/[id]/edit/page';
import { generateMetadata as bookPage } from '../app/books/[id]/page';
import { generateMetadata as editPage } from '../app/notes/[id]/edit/page';
import { generateMetadata as notePage } from '../app/notes/[id]/page';
import { generateMetadata as revisionPage } from '../app/notes/[id]/revisions/[number]/page';
import { generateMetadata as historyPage } from '../app/notes/[id]/revisions/page';
import { generateMetadata as searchPage } from '../app/search/page';
import { generateMetadata as userPage } from '../app/users/[handle]/page';
import en from '../messages/en.json';
import ja from '../messages/ja.json';

/** API の応答。テストごとに、要る手続きだけを置き換える。置き換えていない手続きは見つからない */
const api = vi.hoisted(() => ({
  notes: { get: vi.fn(), getDraft: vi.fn() },
  revisions: { list: vi.fn() },
  users: { get: vi.fn() },
  attachments: { get: vi.fn() },
  books: { get: vi.fn() },
}));
/** 画面の言語。テストごとに日本語へ戻す */
const screen = vi.hoisted((): { locale: 'ja' | 'en' } => ({ locale: 'ja' }));
vi.mock('server-only', () => ({}));
vi.mock('./api-server', () => ({ serverApi: async () => api }));
vi.mock('next-intl/server', () => ({
  getLocale: async () => screen.locale,
  getTimeZone: async () => 'Asia/Tokyo',
  getTranslations: async (namespace: keyof Messages) =>
    createTranslator({
      locale: screen.locale,
      messages: screen.locale === 'ja' ? ja : en,
      namespace,
    }),
}));

const NOT_FOUND = 'ページが見つかりません';
const failure = (code: string) => new ORPCError(code, { defined: true });

beforeEach(() => {
  screen.locale = 'ja';
  for (const procedure of Object.values(api).flatMap((group) => Object.values(group))) {
    procedure.mockReset().mockRejectedValue(failure('NOT_FOUND'));
  }
});

const params = <T>(value: T) => ({ params: Promise.resolve(value) });
const titleOf = async (metadata: Promise<Metadata>) => (await metadata).title;

describe('利用状況のタブの題', () => {
  it('どの画面かを添え、画面の言語で出す', async () => {
    expect(await titleOf(usagePage())).toBe('利用状況（全体）');
    expect(await titleOf(usageReadPage())).toBe('利用状況（読む）');
    screen.locale = 'en';
    expect(await titleOf(usageReadPage())).toBe('Usage (Reading)');
  });
});

describe('データから付けるタブの題', () => {
  it('ノートは公開中の版の題。まだ公開していなければ、持ち主には下書きの題', async () => {
    api.notes.getDraft.mockResolvedValue({ title: '下書き' });
    expect(await titleOf(notePage(params({ id: 'n' })))).toBe('下書き');
    api.notes.get.mockResolvedValue({ title: '手順' });
    expect(await titleOf(notePage(params({ id: 'n' })))).toBe('手順');
  });

  it('書く画面は、下書きの題を使う', async () => {
    api.notes.get.mockResolvedValue({ title: '公開中' });
    api.notes.getDraft.mockResolvedValue({ title: '下書き' });
    expect(await titleOf(editPage(params({ id: 'n' })))).toBe('下書きを編集');
  });

  it('版の履歴は画面の中身と同じ題。持ち主には下書きの題、ほかの人には最後の版の題', async () => {
    api.notes.get.mockResolvedValue({ title: '公開中' });
    api.revisions.list.mockResolvedValue({
      revisions: [{ title: '新しい版' }, { title: '前の版' }],
    });
    expect(await titleOf(historyPage(params({ id: 'n' })))).toBe('新しい版の変更履歴');
    api.notes.getDraft.mockResolvedValue({ title: '下書き' });
    expect(await titleOf(historyPage(params({ id: 'n' })))).toBe('下書きの変更履歴');
  });

  it('版の画面は、その版の題と番号。ない版は 404 の画面の題', async () => {
    api.revisions.list.mockResolvedValue({ revisions: [{ number: 2, title: '手順' }] });
    const open = (number: string) => titleOf(revisionPage(params({ id: 'n', number })));
    expect(await open('2')).toBe('手順（バージョン 2）');
    expect(await open('3')).toBe(NOT_FOUND);
    expect(await open('x')).toBe(NOT_FOUND);
  });

  it('人は表示名、ファイルはファイル名、検索は探した言葉', async () => {
    api.users.get.mockResolvedValue({ handle: 'yamada', displayName: '山田', isActive: true });
    api.attachments.get.mockResolvedValue({ filename: '資料.pdf' });
    expect(await titleOf(userPage(params({ handle: 'yamada' })))).toBe('山田');
    expect(await titleOf(attachmentPage(params({ id: 'a' })))).toBe('資料.pdf');
    const search = searchPage({ searchParams: Promise.resolve({ q: 'バックアップ' }) });
    expect(await titleOf(search)).toBe('「バックアップ」の検索結果');
  });

  it('本は本の題、本の編集画面は「…を編集」', async () => {
    api.books.get.mockResolvedValue({ title: '検索を速くする' });
    expect(await titleOf(bookPage(params({ id: 'b' })))).toBe('検索を速くする');
    expect(await titleOf(editBookPage(params({ id: 'b' })))).toBe('検索を速くするを編集');
  });

  it('見つからなければ 404 の画面の題', async () => {
    expect(await titleOf(notePage(params({ id: 'n' })))).toBe(NOT_FOUND);
    expect(await titleOf(editPage(params({ id: 'n' })))).toBe(NOT_FOUND);
    expect(await titleOf(historyPage(params({ id: 'n' })))).toBe(NOT_FOUND);
    api.users.get.mockRejectedValue(failure('USER_NOT_FOUND'));
    expect(await titleOf(userPage(params({ handle: 'x' })))).toBe(NOT_FOUND);
    api.attachments.get.mockRejectedValue(failure('ATTACHMENT_NOT_FOUND'));
    expect(await titleOf(attachmentPage(params({ id: 'a' })))).toBe(NOT_FOUND);
    api.books.get.mockRejectedValue(failure('BOOK_NOT_FOUND'));
    expect(await titleOf(bookPage(params({ id: 'b' })))).toBe(NOT_FOUND);
    expect(await titleOf(editBookPage(params({ id: 'b' })))).toBe(NOT_FOUND);
  });

  it('ログインが切れたときと API の不調では、題を付けずサービスの名前だけにする（移る先は画面の中身が決める）', async () => {
    api.notes.get.mockRejectedValue(failure('UNAUTHORIZED'));
    expect(await notePage(params({ id: 'n' }))).toEqual({});
    api.revisions.list.mockRejectedValue(new Error('接続できない'));
    expect(await historyPage(params({ id: 'n' }))).toEqual({});
  });
});
