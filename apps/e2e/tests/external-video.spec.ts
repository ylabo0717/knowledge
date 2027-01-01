import type { Locator } from '@playwright/test';
import { published } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

const FILE = '00000000-0000-4000-8000-000000000001';
const SHAREPOINT = `https://contoso.sharepoint.com/sites/Team/_layouts/15/embed.aspx?UniqueId=${FILE}`;

/** SharePoint で動画を開いたときの、アドレスバーの URL */
const STREAM =
  'https://contoso.sharepoint.com/sites/Team/_layouts/15/stream.aspx?id=%2Fsites%2FTeam%2F%E6%A1%88%2Emp4&referrer=StreamWebApp';

test('外部の動画は、押すまでサイトにつながず、押すと本文の中で開く', async ({ writer }) => {
  // 外のサイトにはつながず、届いた要求を記録して、プレーヤーの代わりのページを返す
  const asked: { url: string; referer: string | undefined }[] = [];
  await writer.route(/youtube|sharepoint\.com/, async (route) => {
    const request = route.request();
    asked.push({ url: request.url(), referer: (await request.allHeaders()).referer });
    await route.fulfill({ contentType: 'text/html', body: '<p>Player</p>' });
  });
  const id = await published(writer, {
    title: unique('動画'),
    markdown: [
      'https://youtu.be/aaaaaaaaaaa?t=30',
      `<iframe src="${SHAREPOINT}" width="640" height="360" title="手順.mp4"></iframe>`,
      STREAM,
      '<iframe src="https://example.com/"></iframe>',
    ].join('\n\n'),
  });
  await writer.goto(`/notes/${id}`);
  const youtube = writer.getByRole('button', { name: 'YouTube の動画を再生' });
  const [sharepoint, stream] = [0, 1].map((index) =>
    writer.getByRole('button', { name: 'SharePoint の動画を表示' }).nth(index),
  ) as [Locator, Locator];
  await expect(youtube).toBeVisible();
  await expect(stream).toBeVisible();
  await expect(writer.getByText('<iframe src="https://example.com/">')).toBeVisible();
  expect(asked).toEqual([]);

  const origin = `${new URL(writer.url()).origin}/`;
  await youtube.click();
  await expect(writer.frameLocator('[title="YouTube の動画"]').getByText('Player')).toBeVisible();
  // 先に開くとボタンが減り、1 つ目の位置が変わる
  await stream.click();
  await expect(
    writer.frameLocator('[title="SharePoint の動画"]').getByText('Player'),
  ).toBeVisible();
  await sharepoint.press('Enter');
  await expect(writer.frameLocator('[title="手順.mp4"]').getByText('Player')).toBeVisible();
  expect(asked).toEqual([
    {
      url: 'https://www.youtube-nocookie.com/embed/aaaaaaaaaaa?autoplay=1&playsinline=1&start=30',
      referer: origin,
    },
    {
      url: 'https://contoso.sharepoint.com/sites/Team/_layouts/15/embed.aspx?id=%2Fsites%2FTeam%2F%E6%A1%88.mp4',
      referer: origin,
    },
    { url: SHAREPOINT, referer: origin },
  ]);

  // 隠れた画面で音が鳴り続けないよう、離れるとボタンに戻る
  await writer.getByRole('banner').getByRole('link', { name: 'knowledge' }).click();
  await expect(writer).toHaveURL(/\/$/);
  await writer.goBack();
  await expect(youtube).toBeVisible();
  await expect(writer.locator('.external-video iframe')).toHaveCount(0);
});
