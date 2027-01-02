import { call, withBoss } from '../tests/awkward-data.ts';
import { expect } from '../tests/people.ts';
import { samples } from './samples.ts';
import { sessionFile } from './setup.ts';
import { shots } from './shots.ts';

shots('my-page', async ({ browser, page, writer, main, locale, t, sample, publish, shoot }) => {
  const ids: string[] = [];
  for (const note of sample.notes) ids.push(await publish(note));

  const others = [sample.member, samples[locale === 'ja' ? 'en' : 'ja'].reader];
  const contexts = await Promise.all(
    others.map(({ address }) => browser.newContext({ storageState: sessionFile(address) })),
  );
  const readers = [writer, ...(await Promise.all(contexts.map((context) => context.newPage())))];
  // 1 つめのノートは 1 人、2 つめは 2 人、3 つめは 3 人が読む
  for (const [index, id] of ids.entries()) {
    for (const reader of readers.slice(0, index + 1)) {
      await call(reader, 'POST', `/notes/${id}/views`, { data: {} });
      await call(reader, 'PUT', `/notes/${id}/like`);
    }
  }
  await call(writer, 'POST', `/notes/${ids[2]}/comments`, {
    data: { body: sample.comments.question },
  });
  await Promise.all(contexts.map((context) => context.close()));
  // ノートごとの読者数は 10 分ごとに集計される。待たずに、いま集計させる
  await withBoss(async (boss) => {
    await boss.send('insights.rollup');
    await expect
      .poll(async () => {
        const { notes } = await call<{ notes: { readers: number }[] }>(page, 'GET', '/me/insights');
        return notes.reduce((sum, { readers: count }) => sum + count, 0);
      })
      .toBe(6);
  });

  await page.setViewportSize({ width: 900, height: 1300 });
  await page.goto('/me');
  const review = main.getByRole('region', { name: t.MyPage.activity }).getByRole('link');
  await shoot('numbers', main, [
    main.getByText(t.MyPage.readersThisMonth, { exact: true }),
    main.getByRole('region', { name: t.MyPage.byNote }).getByRole('table'),
    review.first(),
  ]);

  await review.first().click();
  await shoot('year', main, [
    main.getByRole('region', { name: t.MyPage.summary }).locator('dl'),
    main.getByRole('region', { name: t.YearReview.topNotes }),
  ]);
});
