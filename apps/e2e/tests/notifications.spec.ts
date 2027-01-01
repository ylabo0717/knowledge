import { call, published } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

test('通知から選んだ質問へ移ると、目にした質問は既読になり、見ていない質問は次のページまで未読で残る', async ({
  writer,
  reader,
}) => {
  await writer.setViewportSize({ width: 390, height: 844 });
  const note = await published(writer, { title: unique('質問'), markdown: '質問をどうぞ' });
  for (let i = 1; i <= 40; i++) {
    await call(reader, 'POST', `/notes/${note}/comments`, { data: { body: `質問${i}です` } });
  }
  const unread = async () => {
    const page = await call<{ items: { read: boolean; excerpt: string }[] }>(
      writer,
      'GET',
      '/notifications?limit=100',
    );
    return page.items.filter((item) => !item.read).map((item) => item.excerpt);
  };
  await expect.poll(async () => (await unread()).length).toBe(40);
  await writer.goto('/notifications');
  const bell = writer.getByRole('button', { name: '通知（未読 40 件）' });
  await bell.click();
  await expect(writer.getByRole('dialog').getByRole('listitem')).toHaveCount(8);
  await writer.keyboard.press('Escape');
  await expect(bell).toBeVisible();
  const rows = writer.getByRole('main').getByRole('listitem');
  await rows.filter({ hasText: '質問40です' }).getByRole('link').click();
  await expect(writer).toHaveURL(/\?comment=/);
  const comments = writer.getByRole('region', { name: 'コメント' });
  await expect(comments.getByText('質問40です', { exact: true })).toBeInViewport();
  // 一緒に画面に出ている 1 つ前の質問も、押さなくても既読になる
  await expect(comments.getByText('質問39です', { exact: true })).toBeInViewport();
  await expect.poll(unread).not.toContain('質問39です');
  expect(await unread()).toContain('質問1です');
  await writer.goBack();
  await expect(rows.filter({ hasText: '質問39です' })).not.toContainText('未読');
  await writer.getByText('未読のみ', { exact: true }).click();
  await expect(writer).toHaveURL(/unread=true/);
  await writer.getByText('コメント・返信のみ', { exact: true }).click();
  await expect(writer).toHaveURL(/comments=true/);
  await expect(rows.filter({ hasText: '未読' })).toHaveCount(20);
  await writer.getByRole('link', { name: '前の通知を表示' }).click();
  await expect(rows.filter({ hasText: '質問1です' })).toContainText('未読');
});

test('別のタブで最後の通知を開くと未読の印と一括ボタンが消え、再読込しても変わらない', async ({
  writer,
  reader,
}) => {
  const note = await published(writer, { title: unique('確認'), markdown: '質問をどうぞ' });
  await call(reader, 'POST', `/notes/${note}/comments`, { data: { body: '確認したい点です' } });
  await expect
    .poll(async () => {
      const { unread } = await call<{ unread: number }>(writer, 'GET', '/notifications/count');
      return unread;
    })
    .toBe(1);
  await writer.goto('/notifications');
  const all = writer.getByRole('button', { name: 'すべて既読にする' });
  await expect(all).toBeVisible();
  const other = await writer.context().newPage();
  await other.goto('/notifications');
  await other
    .getByRole('listitem')
    .filter({ hasText: '確認したい点です' })
    .getByRole('link')
    .click();
  await expect(other).toHaveURL(/\?comment=/);
  const checkRead = async () => {
    const row = writer.getByRole('listitem').filter({ hasText: '確認したい点です' });
    await expect(row).toBeVisible();
    await expect(row).not.toContainText('未読');
    await expect(all).toHaveCount(0);
    await expect(writer.getByRole('button', { name: '通知', exact: true })).toBeVisible();
  };
  await checkRead();
  await writer.reload();
  await checkRead();
});
