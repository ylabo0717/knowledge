import { call } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('削除確認の途中で公開した本は、再確認するまで読者に残る', async ({ writer, reader }) => {
  const title = '輪読会の予定';
  const { id, version } = await call<{ id: string; version: number }>(writer, 'POST', '/books', {
    data: { title, visibility: 'private' },
  });
  const path = `/books/${id}`;
  await writer.goto(path);
  const remove = writer.getByRole('button', { name: '削除する', exact: true });
  const confirm = writer
    .getByRole('alertdialog')
    .getByRole('button', { name: '本を削除', exact: true });
  await remove.click();
  await expect(confirm).toBeVisible();
  await call(writer, 'PATCH', path, {
    headers: { 'If-Match': String(version) },
    data: { visibility: 'public' },
  });
  await confirm.click();
  await expect(
    writer.getByText('ほかの画面で変更されました。ページを再読み込みしてください。'),
  ).toBeVisible();
  await reader.goto(path);
  await expect(reader.getByRole('heading', { name: title })).toBeVisible();
  await writer.reload();
  await remove.click();
  await confirm.click();
  await expect(writer).toHaveURL('/books');
  expect((await reader.request.get(`/api/v1${path}`)).status()).toBe(404);
});
