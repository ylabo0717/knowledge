import { call, PDF, published, upload, withBoss } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

test('2 ページ目でも印刷前に表紙だけと分かり、元の資料を選べる', async ({ writer }) => {
  const pdf = await upload(writer, '発表.pdf', 'application/pdf', PDF);
  await withBoss((boss) => boss.send('attachments.read-contents'));
  await expect(async () => {
    const { content } = await call<{ content: { status: string } }>(
      writer,
      'GET',
      `/attachments/${pdf.id}`,
    );
    expect(content.status).toBe('read');
  }).toPass({ timeout: 30000 });
  const id = await published(writer, { title: unique('発表'), markdown: `![発表](${pdf.url})` });
  await writer.goto(`/notes/${id}`);
  const slides = writer.getByRole('group', { name: '発表.pdf' });
  await slides.getByRole('button', { name: '次へ' }).click();
  const second = slides.getByRole('img', { name: '2 / 2 ページ' });
  await expect(second).toBeVisible();
  const guide = slides.getByText('資料の表紙だけが載ります');
  await expect(guide).toBeVisible();
  await expect(slides.getByRole('link', { name: 'ダウンロード' })).toHaveAttribute('href', pdf.url);
  await writer.emulateMedia({ media: 'print' });
  await expect(slides.locator('img')).toBeVisible();
  await expect(second).toBeHidden();
  await expect(guide).toBeHidden();
});
