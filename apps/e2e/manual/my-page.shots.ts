import { call, withBoss } from '../tests/awkward-data.ts';
import { expect } from '../tests/people.ts';
import { samples } from './samples.ts';
import { sessionFile } from './setup.ts';
import { shots } from './shots.ts';

shots('my-page', async ({ browser, page, writer, main, locale, t, sample, publish, shoot }) => {
  const others = await Promise.all(
    [sample.member, samples[locale === 'ja' ? 'en' : 'ja'].reader].map(async ({ address }) =>
      (await browser.newContext({ storageState: sessionFile(address) })).newPage(),
    ),
  );
  // 1 つめのノートは 1 人、2 つめは 2 人、3 つめは 3 人が読む
  for (const [index, note] of sample.notes.entries()) {
    const id = await publish(note);
    for (const reader of [writer, ...others].slice(0, index + 1)) {
      await call(reader, 'POST', `/notes/${id}/views`, { data: {} });
      await call(reader, 'PUT', `/notes/${id}/like`);
    }
  }
  await Promise.all(others.map((other) => other.context().close()));
  // ノートごとの読者数は 10 分ごとに集計される。待たずに、いま集計させる
  await withBoss((boss) => boss.send('insights.rollup'));
  await expect
    .poll(async () => {
      const { notes } = await call<{ notes: { readers: number }[] }>(page, 'GET', '/me/insights');
      return notes.map(({ readers }) => readers);
    })
    .toEqual([3, 2, 1]);

  await page.setViewportSize({ width: 900, height: 1300 });
  await page.goto('/me');
  // 12 月だけは、今年へのリンクが「活動の記録」の下ではなくページの上にある
  const review = main.locator('a[href^="/me/years/"]').last();
  await shoot('numbers', main, [
    main.getByText(t.MyPage.readersThisMonth, { exact: true }),
    main.getByRole('region', { name: t.MyPage.byNote }).getByRole('table'),
    review,
  ]);

  await review.click();
  await shoot('year', main, [
    main.getByRole('region', { name: t.MyPage.summary }).locator('dl'),
    main.getByRole('region', { name: t.YearReview.topNotes }),
  ]);
});
