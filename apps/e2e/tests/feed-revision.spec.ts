import { call, published } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('改題と再改訂の後も初回の題と各版のリンクを区別する', async ({ writer, reader }) => {
  const tag = '規程改訂';
  await call(reader, 'PUT', `/tags/${encodeURIComponent(tag)}/follow`);
  const id = await published(writer, {
    title: '介護休暇',
    markdown: '14日以内に申請します。'.repeat(20),
    tags: [tag],
  });
  const path = `/notes/${id}`;
  await reader.goto('/?list=following');
  await expect(reader.locator(`a[href="${path}/revisions/1"]`)).toContainText('初回公開');
  await expect
    .poll(
      async () =>
        (await call<{ items: { note: { id: string } }[] }>(reader, 'GET', '/feed')).items.some(
          (i) => i.note.id === id,
        ),
      { timeout: 20000 },
    )
    .toBe(true);
  for (const [n, title] of [
    [2, '締切変更'],
    [3, '申請先変更'],
  ] as const) {
    const draft = await call<{ version: number }>(writer, 'GET', `${path}/draft`);
    const changed = await call<{ version: number }>(writer, 'PATCH', path, {
      headers: { 'If-Match': String(draft.version) },
      data: { title, markdown: `7日以内に申請します。\n${title}` },
    });
    await call(writer, 'POST', `${path}/publish`, {
      headers: { 'If-Match': String(changed.version) },
      data: { visibility: 'public', publishedRevision: n - 1 },
    });
    await reader.goto('/?list=following');
    await expect(reader.locator(`a[href="${path}/revisions/${n}"]`)).toContainText('改訂');
    await reader.goto('/?list=feed');
    await expect(
      reader
        .getByRole('listitem')
        .filter({ has: reader.locator(`a[href="${path}/revisions/1"]`) })
        .getByText('フィードに載ったときのタイトル「介護休暇」', { exact: true }),
    ).toBeVisible();
    await expect(reader.locator(`a[href="${path}"]`).first()).toContainText(title);
    await expect(reader.locator(`a[href="${path}/revisions/1"]`)).toBeVisible();
    await reader.locator(`a[href="${path}/revisions/${n}"]`).click();
    await expect(reader).toHaveURL(new RegExp(`${path}/revisions/${n}$`));
  }
});
