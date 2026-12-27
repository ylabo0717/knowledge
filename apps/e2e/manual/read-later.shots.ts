import { call } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('read-later', async ({ page, main, t, sample, notes, shoot }) => {
  const [first, , last] = notes;
  await page.setViewportSize({ width: 900, height: 620 });
  await page.goto(`/notes/${last}`);
  const mark = main
    .getByRole('complementary', { name: t.Like.reactions })
    .getByRole('button', { name: t.Bookmark.bookmark });
  await mark.click();
  await shoot('mark', page.locator('body'), [mark]);

  await call(page, 'PUT', `/notes/${first}/bookmark`);
  await page.goto('/bookmarks');
  await shoot('list', page.locator('body'), [
    main.getByRole('searchbox', { name: t.Bookmarks.search }),
    main.getByRole('link', { name: sample.notes[0]?.title }),
  ]);

  // 読んだ位置は、見出しを読み始めてしばらくすると残る
  await page.goto(`/notes/${last}`);
  await main.locator('.note-body h2').evaluate((heading) => heading.scrollIntoView());
  await page.waitForFunction(
    () => localStorage.getItem('knowledge:reading')?.includes('"heading":"'),
    undefined,
    { timeout: 30_000 },
  );
  await page.goto('/');
  await page.goto(`/notes/${last}`);
  await shoot('resume', page.locator('body'), [
    main.getByRole('button', { name: t.ReadingResume.resume }),
  ]);
});
