import { call, published } from './awkward-data.ts';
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
