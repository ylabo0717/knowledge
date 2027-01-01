import { call, published } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('本のノートを読んで戻ると、自分のノートでも既読が付き、まだ読んでいないノートから続きを読める', async ({
  writer,
}) => {
  const first = await published(writer, { title: '手順の一', markdown: '一' });
  const second = await published(writer, { title: '手順の二', markdown: '二' });
  const { id } = await call<{ id: string }>(writer, 'POST', '/books', {
    data: { title: '手順の本', visibility: 'private', noteIds: [first, second] },
  });
  const resume = writer.getByRole('link', { name: '続きから読む' });
  await writer.goto(`/books/${id}`);
  await expect(resume).toHaveCount(0);
  // 読んだと数える 5 秒を、待たずに時計を進めて過ごす
  await writer.clock.install();
  await writer.getByRole('link', { name: '最初から読む' }).click();
  await expect(writer.getByRole('heading', { level: 1, name: '手順の一' })).toBeVisible();
  const recorded = writer.waitForResponse((res) => res.url().endsWith(`/notes/${first}/views`));
  await writer.clock.runFor(5_000);
  expect((await recorded).status()).toBe(204);
  await writer.goBack();
  await expect(resume).toHaveAttribute('href', `/notes/${second}?book=${id}`);
  await expect(writer.getByText('既読', { exact: true })).toHaveCount(1);
});
