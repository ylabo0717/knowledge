import { call, PDF, published, upload, withBoss } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

test('横に並べた資料のページ送りではプレビューの追従を止めない', async ({ writer }) => {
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

  await writer.setViewportSize({ width: 1600, height: 900 });
  await writer.goto(`/notes/${id}/edit`);
  const side = writer.getByRole('button', { name: '横に並べる' });
  await expect(side).toBeVisible();
  if ((await side.getAttribute('aria-pressed')) !== 'true') await side.click();
  const sync = writer.getByRole('button', { name: '本文に合わせる' });
  const slides = writer.getByRole('group', { name: /発表.pdf/ });
  const next = slides.getByRole('button', { name: '次へ' });
  await expect(next).toBeVisible();
  await expect(sync).toHaveCount(0);
  await next.press('PageDown');
  await expect(slides.getByRole('status')).toHaveText('2 / 2 ページ');
  await expect(sync).toHaveCount(0);
  await next.press('ArrowDown');
  await expect(sync).toBeVisible();
});
