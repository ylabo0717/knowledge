import { call, PDF, published, upload, waitForAttachmentRead } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

const extraPages = [8, 9, 10, 11, 12].map(
  (n) => `${n} 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R/Resources 6 0 R>>endobj\n`,
);
const sevenPages = PDF.replace(
  '4 0 R]/Count 2',
  '4 0 R 8 0 R 9 0 R 10 0 R 11 0 R 12 0 R]/Count 7',
).replace('trailer', `${extraPages.join('')}trailer`);

test('共有した資料の5ページ目を別の人が開ける。非公開に戻したら同じリンクでも読めない', async ({
  writer,
  reader,
}) => {
  const pdf = await upload(writer, '発表.pdf', 'application/pdf', sevenPages);
  await waitForAttachmentRead(writer, [pdf]);
  const id = await published(writer, { title: unique('発表'), markdown: `![発表](${pdf.url})` });
  await writer.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await writer.goto(`/notes/${id}`);
  const slides = writer.getByRole('group', { name: '発表.pdf' });
  for (let n = 2; n <= 5; n++) {
    await slides.getByRole('button', { name: '次へ' }).click();
    await expect(slides.getByRole('img', { name: `${n} / 7 ページ` })).toBeVisible();
  }
  await slides.getByRole('button', { name: 'このページのリンクをコピー' }).click();
  await expect(slides.getByText('コピーしました')).toBeVisible();
  const shared = await writer.evaluate(() => navigator.clipboard.readText());
  expect(shared).toBe(new URL(`/attachments/${pdf.id}#pdf-page-5`, writer.url()).href);
  await reader.goto(shared);
  const fifth = reader.getByRole('img', { name: '5 / 7 ページ' });
  await expect(fifth).toBeInViewport({ ratio: 0.95 });
  const second = reader.getByRole('img', { name: '2 / 7 ページ' });
  await reader.goto(`/attachments/${pdf.id}#pdf-page-2`);
  await expect(second).toBeInViewport({ ratio: 0.95 });
  await expect
    .poll(() =>
      reader.evaluate(() => JSON.parse(sessionStorage.getItem('knowledge:pdf-pages') ?? '[]')),
    )
    .toContainEqual({ id: pdf.id, page: 2 });
  await reader.goto(`/notes/${id}`);
  await reader.goto(`/attachments/${pdf.id}`);
  await expect(second).toBeInViewport({ ratio: 0.95 });
  await reader.goto(`/notes/${id}`);
  await reader.goto(shared);
  await expect(fifth).toBeInViewport({ ratio: 0.95 });
  await call(writer, 'PUT', `/notes/${id}/visibility`, {
    data: { visibility: 'private', publishedRevision: 1 },
  });
  await reader.reload();
  await expect(reader.getByRole('heading', { name: 'ページが見つかりません' })).toBeVisible();
  await expect(fifth).toHaveCount(0);
});
