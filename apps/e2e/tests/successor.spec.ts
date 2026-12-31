import type { Page, Route } from '@playwright/test';
import { call, published } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

async function waitForCandidates(writer: Page, q: string, ids: string[]) {
  await expect
    .poll(async () => {
      const page = await call<{ results: { id: string }[] }>(
        writer,
        'GET',
        `/search?${new URLSearchParams({ q, match: 'partial' })}`,
      );
      return page.results.map((note) => note.id);
    })
    .toEqual(expect.arrayContaining(ids));
}

test('別の画面の案内先を確認してから、選んでいた候補に差し替える', async ({ writer, reader }) => {
  const create = (title: string) => published(writer, { title, markdown: '申請方法' });
  const old = await create(unique('旧手順'));
  const a = await create(unique('旧受付'));
  const title = unique('新受付');
  const b = await create(title);
  const c = await create(unique('臨時受付'));
  const path = `/notes/${old}`;
  await call(writer, 'PUT', `${path}/status`, { data: { status: 'outdated', successorId: a } });
  await waitForCandidates(writer, title, [b]);
  await writer.goto(path);
  const notice = writer.getByRole('note').filter({ hasText: '情報は古い' });
  await notice.getByPlaceholder('新しいノートを検索').fill(title);
  await writer.getByRole('option').filter({ hasText: title }).click();
  const apply = notice.getByRole('button', { name: 'リンクを表示' });
  await expect(apply).toBeVisible();
  const other = await writer.context().newPage();
  await call(other, 'PUT', `${path}/status`, { data: { successorId: c } });
  await other.close();
  const check = async (id: string) => {
    const note = await call<{ successor: { id: string } }>(reader, 'GET', path);
    expect(note.successor.id).toBe(id);
    await reader.goto(path);
    await expect(reader.getByRole('note').locator(`a[href="/notes/${id}"]`)).toBeVisible();
  };
  await check(c);
  await expect(notice.locator(`a[href="/notes/${a}"]`)).toBeVisible();
  const result = writer.waitForResponse(
    (r) => r.url().endsWith(`${path}/status`) && r.request().method() === 'PUT',
  );
  await apply.click();
  expect((await result).status()).toBe(409);
  await check(c);
  await expect(notice.getByRole('alert')).toContainText('確認');
  await expect(notice.locator(`a[href="/notes/${c}"]`)).toBeVisible();
  await expect(notice.getByRole('link').filter({ hasText: title })).toBeVisible();
  await apply.click();
  await expect(notice.locator(`a[href="/notes/${b}"]`)).toBeVisible();
  await check(b);
});

for (const intervenes of [false, true]) {
  test(
    intervenes
      ? '保存中に選び直しても別画面の差し替えは上書きしない'
      : '保存中に同じ画面で選び直したら最後の案内先を保存する',
    async ({ writer, reader }) => {
      const create = (title: string) => published(writer, { title, markdown: '届出' });
      const old = await create(unique('申請'));
      const q = unique('案内');
      const a = await create(q + '旧');
      const b = await create(q + '新');
      const c = await create(unique('窓口'));
      const path = `/notes/${old}`;
      await call(writer, 'PUT', `${path}/status`, { data: { status: 'outdated' } });
      await waitForCandidates(writer, q, [a, b]);
      await writer.goto(path);
      const choose = async (title: string) => {
        await writer.getByPlaceholder('新しいノートを検索').fill(q);
        await writer.getByRole('option').filter({ hasText: title }).click();
        await writer.getByRole('button', { name: 'リンクを表示' }).click();
      };
      const pending = Promise.withResolvers<Route>();
      await writer.route(`**${path}/status`, (route) => pending.resolve(route), { times: 1 });
      await choose(q + '旧');
      const route = await pending.promise;
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      await choose(q + '新');
      if (intervenes) await call(writer, 'PUT', `${path}/status`, { data: { successorId: c } });
      await route.fulfill({ response });
      const expected = intervenes ? c : b;
      const notice = writer.getByRole('note').filter({ hasText: '情報は古い' });
      await expect(notice.locator(`a[href="/notes/${expected}"]`)).toBeVisible();
      if (intervenes) await expect(notice.getByRole('alert')).toContainText('確認');
      const note = await call<{ successor: { id: string } }>(reader, 'GET', path);
      expect(note.successor.id).toBe(expected);
    },
  );
}
