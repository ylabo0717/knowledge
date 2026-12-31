import { call, PDF, published, upload, waitForAttachmentRead } from './awkward-data.ts';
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
      `/attachments/${newPdf.id}?source=${id}`,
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

test('同じ資料を別タブで開いても掲載元に戻れ、非公開になったら資料だけを読める', async ({
  writer,
  reader,
}) => {
  const pdf = await upload(writer, '発表.pdf', 'application/pdf', PDF);
  await waitForAttachmentRead(writer, [pdf]);
  const markdown = `![発表](${pdf.url})`;
  const first = await published(writer, { title: unique('初回'), markdown });
  const second = await published(writer, { title: unique('続き'), markdown });
  const tab = await reader.context().newPage();
  const back = tab.getByRole('link', { name: '元のノートに戻る' });
  for (const id of [first, second]) {
    await reader.goto(`/notes/${id}`);
    const slides = reader.getByRole('group', { name: '発表.pdf' });
    await slides.getByRole('button', { name: '次へ' }).click();
    const large = slides.getByRole('link', { name: '大きく表示' });
    await expect(large).toHaveAttribute('href', `/attachments/${pdf.id}?source=${id}#pdf-page-2`);
    await tab.goto(await large.evaluate((a: HTMLAnchorElement) => a.href));
    await expect(back).toHaveAttribute('href', `/notes/${id}`);
    if (id === first) {
      await back.click();
      await expect(tab).toHaveURL(`/notes/${id}`);
    }
  }
  await call(writer, 'PUT', `/notes/${second}/visibility`, {
    data: { visibility: 'private', publishedRevision: 1 },
  });
  await tab.reload();
  await expect(tab.getByRole('heading', { name: '発表.pdf' })).toBeVisible();
  await expect(back).toHaveCount(0);
  await tab.close();
});
