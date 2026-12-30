import { ORPCError } from '@orpc/client';
import { expect, it } from 'vitest';
import type { Book } from './api';
import { type BookContent, type BooksApi, bookSaver } from './book-saver';

const content: BookContent = {
  title: '検索を速くする',
  emoji: null,
  description: '',
  visibility: 'private',
  outline: [
    { kind: 'heading', title: '準備' },
    { kind: 'note', id: 'a' },
    { kind: 'note', id: 'b' },
  ],
};
/** 中身のとおりに保存された本 */
const bookOf = (body: Partial<BookContent>, over: Partial<Book> = {}): Book =>
  ({ id: 'book-1', version: 2, ...content, ...body, ...over }) as Book;
const problem = (code: string, status: number, data?: unknown) =>
  new ORPCError(code, { defined: true, status, message: code, data });

type Sent = { headers: Record<string, string>; body: Partial<BookContent>; writer?: string };

/** 送るたびに replies の先頭から順に答える API。opened を渡せば更新、渡さなければ作成。鍵は k1、k2…の順に発行する */
function setup(
  opened: { id: string; version: number } | null,
  ...replies: ((sent: Sent) => Book)[]
) {
  const requests: Sent[] = [];
  const reply = async (input: Omit<Sent, 'writer'>, options: { context: { writer: string } }) => {
    const sent = { headers: input.headers, body: input.body, ...options.context };
    requests.push(sent);
    const next = replies[requests.length - 1];
    if (next === undefined) throw new Error('答えが足りない');
    return next(sent);
  };
  let issued = 0;
  const api = { create: reply, update: reply } as unknown as BooksApi;
  return {
    ...bookSaver(api, opened && { ...opened, noteIds: [] }, 'u1', () => `k${++issued}`),
    requests,
  };
}
const lost = () => {
  throw new TypeError('Failed to fetch');
};

it('作る本を、API が保存する形にそろえ、書いた人を添えて送る', async () => {
  const { save, requests } = setup(null, ({ body }) => bookOf(body));
  expect(await save({ ...content, title: ' 題 ', description: '1\r\n2' })).toEqual({
    kind: 'saved',
    id: 'book-1',
  });
  expect(requests).toEqual([
    {
      headers: { 'idempotency-key': 'k1' },
      body: { ...content, title: '題', description: '1\n2' },
      writer: 'u1',
    },
  ]);
});

it('見出しも API が保存する形にそろえて送り、応答の項目の順が違っても保存できたとみなす', async () => {
  const { save, requests } = setup({ id: 'book-1', version: 1 }, () =>
    bookOf({
      outline: [
        { title: '準備', kind: 'heading' },
        { id: 'a', kind: 'note' },
      ],
    }),
  );
  const outline: BookContent['outline'] = [
    { kind: 'heading', title: ' 準備\0 ' },
    { kind: 'note', id: 'a' },
  ];
  expect(await save({ ...content, outline })).toMatchObject({ kind: 'saved' });
  expect(requests[0]?.body.outline?.[0]).toEqual({ kind: 'heading', title: '準備' });
});

it('保存した本の見出しが、送ったものと違えば、保存できたとは言わない', async () => {
  const outline = content.outline.with(0, { kind: 'heading', title: '実行' });
  const { save } = setup({ id: 'book-1', version: 1 }, () => bookOf({ outline }));
  expect(await save(content)).toEqual({ kind: 'changed' });
});

it('応答だけを失った作成を送り直すときは、同じ鍵と初回の内容で送り、内容を変えていれば、できた本を更新する', async () => {
  const { save, requests } = setup(
    null,
    lost,
    ({ body }) => bookOf(body, { version: 1 }),
    ({ body }) => bookOf(body),
    ({ body }) => bookOf(body, { version: 3 }),
  );
  const renamed = { ...content, title: '別の題' };
  expect(await save(content)).toMatchObject({ kind: 'failed' });
  expect(await save(renamed)).toEqual({ kind: 'saved', id: 'book-1' });
  // 保存できた画面に戻ってもう一度保存しても、同じ本を更新する
  await save(content);
  expect(requests.map(({ headers, body }) => [headers, body.title])).toEqual([
    [{ 'idempotency-key': 'k1' }, content.title],
    [{ 'idempotency-key': 'k1' }, content.title],
    [{ 'if-match': '1' }, renamed.title],
    [{ 'if-match': '2' }, content.title],
  ]);
});

it('公開の本は、非公開で作ってから公開にする', async () => {
  const { save, requests } = setup(
    null,
    ({ body }) => bookOf(body, { version: 1 }),
    ({ body }) => bookOf(body),
  );
  expect(await save({ ...content, visibility: 'public' })).toEqual({ kind: 'saved', id: 'book-1' });
  expect(requests.map(({ headers, body }) => [headers, body.visibility])).toEqual([
    [{ 'idempotency-key': 'k1' }, 'private'],
    [{ 'if-match': '1' }, 'public'],
  ]);
});

it('作れたか分からない公開の本を、非公開に変えて送り直しても、公開の本は一度も作らない', async () => {
  const { save, requests } = setup(null, lost, ({ body }) => bookOf(body, { version: 1 }));
  await save({ ...content, visibility: 'public' });
  expect(await save(content)).toEqual({ kind: 'saved', id: 'book-1' });
  expect(requests.map(({ body }) => body.visibility)).toEqual(['private', 'private']);
});

it('仮の非公開本を作っても、改訂で公開を断られた章は次の保存でも照合する', async () => {
  const { save, savedNoteIds } = setup(
    null,
    ({ body }) => bookOf(body, { version: 1, noteIds: ['a', 'b'] }),
    () => {
      throw problem('BOOK_NOTES_UNAVAILABLE', 422, { noteIds: ['b'] });
    },
    ({ body }) => bookOf(body, { noteIds: ['a', 'b'] }),
  );
  const open = { ...content, visibility: 'public' as const };
  expect(await save(open)).toEqual({ kind: 'unavailable', noteIds: ['b'] });
  expect(savedNoteIds()).toEqual([]);
  expect(await save(open)).toMatchObject({ kind: 'saved' });
  expect(savedNoteIds()).toEqual(['a', 'b']);
});

it('作れたあとの公開だけに失敗したら、次の保存は同じ本を公開にする', async () => {
  const { save, requests } = setup(
    null,
    ({ body }) => bookOf(body, { version: 1 }),
    lost,
    ({ body }) => bookOf(body),
  );
  const open = { ...content, visibility: 'public' as const };
  expect(await save(open)).toMatchObject({ kind: 'failed' });
  expect(await save(open)).toEqual({ kind: 'saved', id: 'book-1' });
  expect(requests.map(({ headers }) => headers['if-match'])).toEqual([undefined, '1', '1']);
});

it('作れたか分からない本が、送り直すと中身のせいで断られたら、いまの内容で新しく作る', async () => {
  const { save, requests } = setup(
    null,
    lost,
    () => {
      throw problem('BOOK_NOTES_UNAVAILABLE', 422, { noteIds: ['b'] });
    },
    ({ body }) => bookOf(body),
  );
  await save(content);
  expect(await save({ ...content, outline: [{ kind: 'note', id: 'a' }] })).toMatchObject({
    kind: 'saved',
  });
  expect(requests.map(({ headers }) => headers['idempotency-key'])).toEqual(['k1', 'k1', 'k2']);
});

it('更新は開いたときのバージョン番号を付けて送る', async () => {
  const { save, requests } = setup({ id: 'book-1', version: 3 }, ({ body }) => bookOf(body));
  expect(await save(content)).toEqual({ kind: 'saved', id: 'book-1' });
  expect(requests[0]?.headers).toEqual({ 'if-match': '3' });
});

it('応答だけを失った更新を送り直して食い違っても、もう送った内容になっていれば保存できたとみなす', async () => {
  const { save } = setup({ id: 'book-1', version: 1 }, lost, ({ body }) => {
    throw problem('CONFLICT', 409, { current: bookOf(body) });
  });
  await save(content);
  expect(await save(content)).toEqual({ kind: 'saved', id: 'book-1' });
});

it('応答だけを失った更新のあとに内容を変えて保存しても、自分の前の保存を、ほかの画面の変更と取り違えない', async () => {
  const { save, requests } = setup(
    { id: 'book-1', version: 1 },
    lost,
    () => {
      throw problem('CONFLICT', 409, { current: bookOf(content) });
    },
    ({ body }) => bookOf(body, { version: 3 }),
  );
  await save(content);
  expect(await save({ ...content, title: '別の題' })).toEqual({ kind: 'saved', id: 'book-1' });
  expect(requests.map(({ headers }) => headers['if-match'])).toEqual(['1', '1', '2']);
});

it('ほかの画面が先に変えていたか、送った内容と違う本が返ったら、保存できたとは言わない', async () => {
  const other = bookOf({ outline: [{ kind: 'note', id: 'b' }] });
  const { save } = setup(
    { id: 'book-1', version: 1 },
    () => {
      throw problem('CONFLICT', 409, { current: other });
    },
    () => other,
  );
  expect(await save(content)).toEqual({ kind: 'changed' });
  expect(await save(content)).toEqual({ kind: 'changed' });
});

it('入れられないノートがあれば、その ID を返す', async () => {
  const { save } = setup(null, () => {
    throw problem('BOOK_NOTES_UNAVAILABLE', 422, { noteIds: ['b'] });
  });
  expect(await save(content)).toEqual({ kind: 'unavailable', noteIds: ['b'] });
});
