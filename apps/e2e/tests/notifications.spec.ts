import { call, published } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

test('通知から選んだ質問へ移り、戻るとほかの質問は次のページまで未読で残る', async ({
  writer,
  reader,
}) => {
  await writer.setViewportSize({ width: 390, height: 844 });
  const note = await published(writer, { title: unique('質問'), markdown: '質問をどうぞ' });
  for (let i = 1; i <= 23; i++) {
    await call(reader, 'POST', `/notes/${note}/comments`, { data: { body: `質問${i}です` } });
  }
  const unread = async () => {
    const page = await call<{ items: { read: boolean }[] }>(
      writer,
      'GET',
      '/notifications?limit=100',
    );
    return page.items.filter((item) => !item.read).length;
  };
  await expect.poll(unread).toBe(23);
  await writer.goto('/notifications');
  const bell = writer.getByRole('button', { name: '通知（未読 23 件）' });
  await bell.click();
  await expect(writer.getByRole('dialog').getByRole('listitem')).toHaveCount(8);
  await writer.keyboard.press('Escape');
  await expect(bell).toBeVisible();
  const rows = writer.getByRole('main').getByRole('listitem');
  await rows.filter({ hasText: '質問23です' }).getByRole('link').click();
  await expect(writer).toHaveURL(/\?comment=/);
  const comments = writer.getByRole('region', { name: 'コメント' });
  await expect(comments.getByText('質問23です', { exact: true })).toBeInViewport();
  await expect.poll(unread).toBe(22);
  await writer.goBack();
  await expect(rows.filter({ hasText: '未読' })).toHaveCount(19);
  await writer.getByText('未読のみ', { exact: true }).click();
  await expect(writer).toHaveURL(/unread=true/);
  await writer.getByText('コメント・返信のみ', { exact: true }).click();
  await expect(writer).toHaveURL(/comments=true/);
  await expect(rows.filter({ hasText: '未読' })).toHaveCount(20);
  await writer.getByRole('link', { name: '前の通知を表示' }).click();
  await expect(rows.filter({ hasText: '未読' })).toHaveCount(2);
});
