import { call, published } from './awkward-data.ts';
import { expect, signUpToTop, test } from './people.ts';

test('本から外れたノートを旧URLで開くと、読める本の最新目次に戻れる', async ({
  writer,
  reader,
}) => {
  const note = await published(writer, { title: '春の演習', markdown: '旧教材の本文' });
  const data = { title: '春の講義', visibility: 'public', noteIds: [note] };
  const { id, version } = await call<{ id: string; version: number }>(writer, 'POST', '/books', {
    data,
  });
  await call(writer, 'POST', '/books', { data: { ...data, title: '補講' } });
  const path = `/books/${id}`;
  const url = `/notes/${note}?book=${id}`;
  const changed = await call<{ version: number }>(writer, 'PATCH', path, {
    headers: { 'If-Match': String(version) },
    data: { noteIds: [] },
  });
  await reader.goto(url);
  await expect(reader.getByText('旧教材の本文', { exact: true })).toBeVisible();
  const notice = reader.getByRole('note').filter({ hasText: '現在、目次に含まれていません' });
  await expect(notice).toContainText('春の講義');
  await notice.getByRole('link', { name: '最新の目次を開く' }).click();
  await expect(reader).toHaveURL(path);
  await call(writer, 'PATCH', path, {
    headers: { 'If-Match': String(changed.version) },
    data: { visibility: 'private' },
  });
  await reader.goto(url);
  await expect(reader.getByText('旧教材の本文', { exact: true })).toBeVisible();
  await expect(reader.getByRole('main')).not.toContainText('春の講義');
  await expect(reader.locator(`a[href="${path}"]`)).toHaveCount(0);
});

test('本の持ち主だけが読めないノートの件数と編集画面の位置を確認できる', async ({
  writer,
  reader,
  browser,
  contextOptions,
}) => {
  const noteIds = [];
  for (const title of ['導入', '非公開の例題', '演習', '非公開の解答'])
    noteIds.push(await published(reader, { title, markdown: '教材の本文' }));
  const { id } = await call<{ id: string }>(writer, 'POST', '/books', {
    data: { title: '教材', visibility: 'public', noteIds },
  });
  const path = `/books/${id}`;
  for (const i of [1, 3])
    await call(reader, 'PUT', `/notes/${noteIds[i]}/visibility`, {
      data: { visibility: 'private', publishedRevision: 1 },
    });
  await writer.setViewportSize({ width: 320, height: 720 });
  await writer.goto(path);
  const notice = writer.getByRole('note');
  await expect(notice).toContainText('4 件中 2 件のノートを読めません');
  await expect(writer.getByRole('main')).not.toContainText('非公開の');
  await notice.getByRole('link', { name: '編集画面で確認する' }).click();
  await expect(writer).toHaveURL(`${path}/edit`);
  for (const i of [2, 4])
    await expect(
      writer.getByRole('button', { name: `「読めないノート（${i} 番目）」を本から外す` }),
    ).toBeVisible();
  await expect(writer.getByRole('main')).not.toContainText('非公開の');
  const context = await browser.newContext(contextOptions);
  try {
    const visitor = await context.newPage();
    await signUpToTop(visitor);
    const summary = await call(visitor, 'GET', path);
    expect(summary).toMatchObject({ noteCount: 2, noteIds: null, outline: null });
    expect(JSON.stringify(summary)).not.toContain('非公開の');
    await visitor.goto(path);
    await expect(visitor.getByRole('heading', { name: '目次' })).toBeVisible();
    await expect(visitor.getByRole('note')).toHaveCount(0);
    await expect(visitor.getByRole('main')).not.toContainText('非公開の');
  } finally {
    await context.close();
  }
});

test('同名の前後の章を、狭い画面でも見出しと番号で選び分ける', async ({ writer, reader }) => {
  const outline = [];
  for (const [title, body] of [
    ['解説', '前編'],
    ['演習', '課題'],
    ['解説', '後編'],
  ] as const) {
    if (title === '解説') outline.push({ kind: 'heading', title: body });
    outline.push({ kind: 'note', id: await published(writer, { title, markdown: body }) });
  }
  const { id, notes } = await call<{ id: string; notes: { id: string; number: number }[] }>(
    writer,
    'POST',
    '/books',
    { data: { title: '練習問題', visibility: 'public', outline } },
  );
  if (!notes[0] || !notes[1] || !notes[2]) throw new Error('目次に3件ありません');
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.goto(`/notes/${notes[1].id}?book=${id}`);
  const links = reader.getByRole('navigation', { name: '本の前後のノート' });
  await expect(
    links.getByRole('link', { name: new RegExp(`前編.*#${notes[0].number}.*解説`) }),
  ).toHaveAttribute('href', `/notes/${notes[0].id}?book=${id}`);
  await links.getByRole('link', { name: new RegExp(`後編.*#${notes[2].number}.*解説`) }).click();
  await expect(reader).toHaveURL(`/notes/${notes[2].id}?book=${id}`);
});
