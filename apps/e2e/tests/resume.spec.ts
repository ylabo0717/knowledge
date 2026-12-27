import { call, draft, published } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('開いたまま日本時間の午前 0 時を過ぎると、今日のメモの予告と行き先が一緒に変わる', async ({
  writer,
}) => {
  await writer.clock.install({ time: new Date('2026-12-21T14:00:00Z') });
  await writer.clock.pauseAt(new Date('2026-12-21T14:59:59Z'));
  await writer.goto('/me/notes');
  const link = writer.getByRole('link', { name: /今日のメモ/ });
  await expect(link).toContainText('2026-12-21');
  await writer.clock.fastForward(1000);
  await writer.clock.resume();
  await expect(link).toContainText('2026-12-22');
  await link.click();
  await expect(writer.getByRole('textbox', { name: 'タイトル' })).toHaveValue('2026-12-22');
});

test('今日のメモは最初の保存前に改題しても、日付を題にした通常の投稿とは別に開く', async ({
  writer,
}) => {
  // 日付が変わる直前に走っても、リンクを押すたび同じ日を探す
  await writer.clock.setFixedTime(new Date('2026-12-22T10:00:00+09:00'));
  await published(writer, { title: '2026-12-22', markdown: '通常の投稿' });
  const today = writer.getByRole('link', {
    name: '今日のメモ（日本時間） 2026-12-22',
    exact: true,
  });
  await writer.goto('/me/notes');
  await today.click();
  const title = writer.getByRole('textbox', { name: 'タイトル' });
  await expect(title).toHaveValue('2026-12-22');
  await title.fill('シフトメモ');
  await writer.getByRole('textbox', { name: '本文' }).click();
  await writer.keyboard.insertText('引き継ぎの本文');
  await writer.waitForURL(/\/notes\/[^/]+\/edit$/);
  await expect(writer.getByRole('status').filter({ hasText: /^保存済み/ })).toBeVisible();
  const id = new URL(writer.url()).pathname.split('/')[2];
  await writer.goto('/me/notes');
  await today.click();
  await expect(writer).toHaveURL(`/me/notes/${id}`);
  await expect(title).toHaveValue('シフトメモ');
  await expect(writer.getByRole('textbox', { name: '本文' })).toHaveText('引き継ぎの本文');
});

test('検索の使い方はタグで絞ると消え、言葉とタグを残して下書きを探せる', async ({ writer }) => {
  await draft(writer, { title: '当番表', markdown: '南34', tags: ['夜間当番'] });
  await draft(writer, { title: '別の当番表', markdown: '南34' });
  await writer.goto('/search?q=ノート');
  const manual = writer.getByRole('region', { name: '使い方' });
  await expect(manual.getByRole('link').first()).toBeVisible();
  await writer.goto('/search?q=南34&tag=夜間当番');
  const link = writer.getByRole('main').getByRole('link', { name: '自分のノート' });
  await expect(link).toBeVisible();
  await expect(manual).toHaveCount(0);
  await link.click();
  await expect(writer).toHaveURL(
    (url) =>
      url.pathname === '/me/notes' &&
      url.searchParams.get('q') === '南34' &&
      url.searchParams.get('tag') === '夜間当番',
  );
  await expect(writer.getByRole('link', { name: /当番表/ })).toHaveCount(1);
});

test('同文の未完了タスクのうち選んだ方に書き足せる', async ({ writer }) => {
  await writer.setViewportSize({ width: 390, height: 844 });
  const gap = '移動\n'.repeat(100);
  const { id } = await draft(writer, {
    title: '当番',
    markdown: `- [ ] 点検\n\n${gap}\n- [ ] 点検\n\n${gap}`,
  });
  await writer.goto('/me/notes/tasks');
  await writer.getByRole('link', { name: /点検/ }).nth(1).click();
  const body = writer.getByRole('textbox', { name: '本文' });
  await expect(body).toBeFocused();
  const task = body.getByText('- [ ] 点検', { exact: true });
  await expect(task).toBeInViewport();
  await task.evaluate((line) => window.scrollBy(0, line.getBoundingClientRect().top - 600));
  await expect
    .poll(() => task.evaluate((line) => line.getBoundingClientRect().top))
    .toBeGreaterThan(405);
  await writer.setViewportSize({ width: 390, height: 405 });
  await expect(task).toBeInViewport({ ratio: 1 });
  await writer.keyboard.insertText('する');
  await expect(body.getByText('- [ ] 点検する', { exact: true })).toBeInViewport();
  await expect(writer.getByRole('status').filter({ hasText: /^保存済み/ })).toBeVisible();
  expect(await call(writer, 'GET', `/notes/${id}/draft`)).toMatchObject({
    markdown: `- [ ] 点検\n\n${gap}\n- [ ] 点検する\n\n${gap}`,
  });
});
