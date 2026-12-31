import { call, published, upload, waitForAttachmentRead } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('使い方の一致にかかわらず、最初のノートの題、古い印、抜粋をスクロールせず読める', async ({
  writer,
}) => {
  const title = unique('ERR_42 復旧と連続一致');
  const markdown = '装置を再起動する前に記録を確認します。';
  const id = await published(writer, { title, markdown });
  await call(writer, 'PUT', `/notes/${id}/status`, { data: { status: 'outdated' } });
  const main = writer.getByRole('main');
  const link = main.getByRole('link', { name: title });
  for (const q of ['ERR_42', 'ERR_42 復旧', '連続一致']) {
    await expect(async () => {
      await writer.goto(
        `/search?${new URLSearchParams({ q, match: 'hybrid', target: 'withAttachments' })}`,
      );
      await expect(link).toBeVisible({ timeout: 1000 });
    }).toPass();
    await expect(main.getByRole('heading', { name: '使い方' })).toHaveCount(
      q === '連続一致' ? 1 : 0,
    );
    await expect(main.getByText(/検索条件の変更・保存/)).toBeVisible();
    await writer.evaluate(() => document.fonts.ready.then(() => undefined));
    const card = main
      .getByRole('listitem')
      .filter({ has: writer.getByRole('link', { name: title }) });
    for (const item of [link, card.getByText('古い情報'), card.getByText(markdown)]) {
      await expect(item).toBeInViewport({ ratio: 1 });
    }
  }
});

test('同じ語を含む添付をまとめて示し、2 番目のファイルを直接開ける', async ({ writer }) => {
  const q = unique('Count');
  const files = [];
  for (const version of [1, 2, 3]) {
    const name = `検査データ[北]_第${version}版.csv`;
    const file = await upload(writer, name, 'text/csv', `${q}\n${version}\n`);
    files.push({ ...file, name, link: `[集計表${version}](${file.url})` });
  }
  const title = unique('集計');
  const id = await published(writer, {
    title,
    markdown: files
      .map((file, index) =>
        index === 1 ? `参照 [**集計表**](${file.url}?x=1 "説明") を読む` : file.link,
      )
      .join('\n\n'),
  });
  await waitForAttachmentRead(writer, files);
  const main = writer.getByRole('main');
  const search = (q: string) =>
    writer.goto(
      `/search?${new URLSearchParams({ q, match: 'hybrid', target: 'withAttachments' })}`,
    );
  await expect(async () => {
    await search(q);
    await expect(main.getByText('一致した添付ファイル 3 件')).toBeVisible({ timeout: 1000 });
  }).toPass();
  await expect(main.getByRole('link', { name: title })).toHaveCount(1);
  for (const file of files)
    await expect(main.getByRole('link', { name: file.name })).toHaveAttribute(
      'href',
      `/attachments/${file.id}?source=${id}`,
    );
  const second = files[1];
  if (!second) throw new Error('2 番目のファイルがありません');
  await main.getByRole('link', { name: second.name }).click();
  await expect(writer).toHaveURL(`/attachments/${second.id}?source=${id}`);
  await expect(writer.getByRole('heading', { name: second.name })).toBeVisible();
  await expect(main.locator('pre mark')).toHaveText(q);
  await expect(main.getByRole('link', { name: '元のノートに戻る' })).toHaveAttribute(
    'href',
    `/notes/${id}`,
  );
  await search(second.name);
  await expect(main.getByRole('link', { name: title })).toBeVisible();
  await search(unique('missing'));
  await expect(main.getByText(/読み取り済み 3 件/)).toBeVisible();
});
