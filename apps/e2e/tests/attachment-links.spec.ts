import { PDF, published, upload, waitForAttachmentRead } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

test('同名・同サイズの添付をプレビューと本文で区別し、指定した版を開ける', async ({
  writer,
  reader,
}) => {
  const csv = (qty: number) =>
    upload(writer, '日次報告.csv', 'text/csv', `item,qty\nPaper,${qty}\n`);
  const pdf = (rev: string) =>
    upload(writer, '移管手順.pdf', 'application/pdf', PDF.replace('Paper', rev));
  const oldCsv = await csv(42);
  const newCsv = await csv(43);
  const oldPdf = await pdf('rev A');
  const newPdf = await pdf('rev B');
  const id = await published(writer, {
    title: unique('引き継ぎ'),
    markdown: [
      `報告 [日次報告.csv](${oldCsv.url}) [日次報告.csv](${newCsv.url})`,
      `手順 [移管手順.pdf](${oldPdf.url}) [移管手順.pdf](${newPdf.url})`,
      `改訂版 [報告の改訂版](${newCsv.url}) [手順の改訂版](${newPdf.url})`,
    ].join('\n\n'),
  });
  await waitForAttachmentRead(writer, [oldCsv, newCsv, oldPdf, newPdf]);
  await writer.setViewportSize({ width: 390, height: 844 });
  await writer.goto(`/notes/${id}/edit`);
  await writer.getByRole('tab', { name: 'プレビュー' }).click();
  await expect(writer.getByText(/リンク名に「修正前」/)).toBeVisible();
  const numbered = /添付\d+/;
  const preview = writer
    .getByRole('region', { name: /プレビュー/ })
    .getByRole('link', { name: numbered });
  await expect(preview).toHaveCount(6);
  const numbers = (await preview.allTextContents()).map((text) => text.match(numbered)?.[0]);
  expect(new Set(numbers).size).toBe(4);
  await expect(async () => {
    await reader.goto(`/notes/${id}`);
    await expect(reader.getByRole('link', { name: /手順の改訂版.*閲覧/ })).toBeVisible({
      timeout: 1000,
    });
  }).toPass();
  for (const width of [1280, 390]) {
    await reader.setViewportSize({ width, height: 844 });
    const links = reader.getByRole('link', { name: numbered });
    await expect(links).toHaveCount(6);
    expect((await links.allTextContents()).map((text) => text.match(numbered)?.[0])).toEqual(
      numbers,
    );
    for (const link of await links.all()) await expect(link).toBeVisible();
    await expect(reader.getByRole('link', { name: /報告の改訂版.*ダウンロード/ })).toHaveAttribute(
      'href',
      newCsv.url,
    );
    await expect(reader.getByRole('link', { name: /手順の改訂版.*閲覧/ })).toHaveAttribute(
      'href',
      `/attachments/${newPdf.id}`,
    );
  }
  for (const [file, marker] of [
    [newCsv, 'Paper,43'],
    [newPdf, 'rev B'],
  ] as const) {
    const response = await reader.request.get(file.url);
    expect(response.ok()).toBe(true);
    expect((await response.body()).toString()).toContain(marker);
  }
});
