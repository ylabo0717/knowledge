import { call, published } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

test('別の画面の案内先を確認してから、選んでいた候補に差し替える', async ({ writer, reader }) => {
  const create = (title: string) => published(writer, { title, markdown: '申請方法' });
  const old = await create(unique('旧手順'));
  const a = await create(unique('旧受付'));
  const title = unique('新受付');
  const b = await create(title);
  const c = await create(unique('臨時受付'));
  const path = `/notes/${old}`;
  await call(writer, 'PUT', `${path}/status`, { data: { status: 'outdated', successorId: a } });
  // 公開した候補が検索に反映されてから、画面で選ぶ。
  await expect
    .poll(async () => {
      const page = await call<{ results: { id: string }[] }>(
        writer,
        'GET',
        `/search?${new URLSearchParams({ q: title, match: 'partial' })}`,
      );
      return page.results.map((note) => note.id);
    })
    .toContain(b);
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
