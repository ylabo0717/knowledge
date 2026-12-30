import { call } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('自分の検索が0件なら同じ言葉で共同編集のノートを探せる', async ({ writer, reader }) => {
  const { handle } = await call<{ handle: string }>(reader, 'GET', '/me');
  const { id } = await call<{ id: string }>(writer, 'POST', '/notes', {
    data: { title: '地域訪問', markdown: '議事録' },
  });
  await call(writer, 'PUT', `/notes/${id}/co-editors/${handle}`, { data: {} });
  await reader.goto('/me/notes?q=地域訪問&match=literal&tag=個人');
  const search = reader.getByRole('link', { name: '同じ言葉で共同編集のノートを検索する' });
  await expect(reader.getByText(/自分が持ち主のノートだけを検索しました/)).toBeVisible();
  await search.click();
  await expect(reader.getByRole('link', { name: /地域訪問/ })).toBeVisible();
  expect(Object.fromEntries(new URL(reader.url()).searchParams)).toEqual({
    state: 'co_editing',
    q: '地域訪問',
    match: 'literal',
  });
  await expect(search).toHaveCount(0);
});
