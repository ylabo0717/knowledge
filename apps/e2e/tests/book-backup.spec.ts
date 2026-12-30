import { call, published } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('別の画面が改題したあと、紹介文と目次を手元に残し、ほかの画面の変更は上書きしない', async ({
  writer,
  reader,
}) => {
  const a = await published(writer, { title: '演習A', markdown: '課題' });
  const b = await published(writer, { title: '演習B', markdown: '解説' });
  const { id, version } = await call<{ id: string; version: number }>(writer, 'POST', '/books', {
    data: {
      title: '月曜',
      visibility: 'public',
      outline: [
        { kind: 'heading', title: '第1週' },
        { kind: 'note', id: a },
        { kind: 'note', id: b },
      ],
    },
  });
  const path = `/books/${id}`;
  await writer.goto(`${path}/edit`);
  await writer.getByRole('textbox', { name: '紹介文' }).fill('宿題と解説');
  await writer.getByRole('button', { name: /演習B」を上へ移動/ }).click();
  await call(writer, 'PATCH', path, {
    data: { title: '火曜' },
    headers: { 'If-Match': String(version) },
  });
  await writer.getByRole('button', { name: '保存する' }).click();
  const backup = writer.getByRole('textbox', {
    name: '直前に保存しようとしたタイトル・紹介文・目次',
  });
  await expect(backup).toHaveValue(/^月曜\n\n宿題と解説\n\n【第1週】\n1\. .*演習B\n2\. .*演習A$/);
  await expect(writer.getByRole('button', { name: '手元の本をコピー' })).toBeVisible();
  await writer.getByRole('button', { name: '保存する' }).click();
  await expect(backup).toBeVisible();
  const latest = await call<{ title: string; description: string; notes: { id: string }[] }>(
    reader,
    'GET',
    path,
  );
  expect(latest.title).toBe('火曜');
  expect(latest.description).toBe('');
  expect(latest.notes.map((note) => note.id)).toEqual([a, b]);
});
