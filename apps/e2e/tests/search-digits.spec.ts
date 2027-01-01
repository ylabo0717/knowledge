import { call, published } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

test('全角数字の再検索は、選んだ範囲で読める半角のノートだけを数える', async ({
  writer,
  reader,
}) => {
  const tag = unique('見積');
  const note = (title: string) =>
    published(writer, { title, tags: [tag], markdown: '費用は162000円' });
  const first = await note('公開の見積');
  const second = await note('社内の見積');
  const path = (q: string, scope = 'all') =>
    `/search?${new URLSearchParams({ q, tag, match: 'literal', scope })}`;
  const retry = (n: number) =>
    reader.getByRole('link', { name: `半角の「162000」で検索（ノート ${n} 件）`, exact: true });

  await expect
    .poll(
      async () =>
        (await call<{ results: unknown[] }>(reader, 'GET', path('162000'))).results.length,
    )
    .toBe(2);
  await reader.goto(path('１６２０００'));
  await expect(retry(2)).toBeVisible();
  await reader.goto(path('１６２０００', 'bookmarks'));
  // 半角にしても 0 件の範囲では、勧めない
  await expect(reader.getByRole('region', { name: /検索結果/ })).toContainText('ノート 0 件');
  await expect(reader.getByRole('link', { name: /半角の「162000」で検索/ })).toHaveCount(0);
  await call(reader, 'PUT', `/notes/${first}/bookmark`);
  await reader.reload();
  await expect(retry(1)).toBeVisible();
  await call(writer, 'PUT', `/notes/${second}/visibility`, {
    data: { visibility: 'private', publishedRevision: 1 },
  });
  await reader.goto(path('１６２０００'));
  await expect(retry(1)).toBeVisible();
  expect(new URL(reader.url()).searchParams.get('q')).toBe('１６２０００');
  await retry(1).click();
  const results = reader.getByRole('region', { name: '「162000」の検索結果（ノート 1 件）' });
  await expect(results.getByRole('link', { name: '公開の見積' })).toBeVisible();
  await expect(results).not.toContainText('社内の見積');
  await expect(results).toContainText('「162000」を連続一致で');
});
