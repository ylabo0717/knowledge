import { call, published } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

test('長い説明でも図の全体表示を保ち、説明の末尾まで読める', async ({ writer }) => {
  const description = 'この操作で点灯している橙色のランプを確認します。'.repeat(6);
  const caption = '末尾の番号を確認します。'.repeat(12);
  const file = await writer.screenshot({ scale: 'css' });
  const { url } = await call<{ url: string }>(writer, 'POST', '/attachments', {
    headers: { 'Sec-Fetch-Site': 'same-origin' },
    multipart: { file: { name: '例.png', mimeType: 'image/png', buffer: file } },
  });
  const id = await published(writer, {
    title: unique('図の説明'),
    markdown: `![${description}](${url})\n*${caption}*`,
  });
  await writer.setViewportSize({ width: 320, height: 500 });
  await writer.goto(`/notes/${id}`);
  await writer.getByRole('button', { name: /橙色.*拡大/ }).click();
  const dialog = writer.getByRole('dialog');
  const image = dialog.getByRole('img', { name: description });
  await expect(image).toBeVisible();
  await expect.poll(async () => (await image.boundingBox())?.width).toBeGreaterThan(240);
  await expect(dialog.getByRole('heading')).toHaveText(description);
  await expect(dialog.locator('figcaption')).toHaveText(caption);
  for (const text of [dialog.getByRole('heading').locator('span'), dialog.locator('figcaption')]) {
    await expect(text).toBeVisible();
    expect(
      await text.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop > 0 && Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight) <= 1;
      }),
    ).toBe(true);
  }
});
