import { call } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('follow-updates', async ({ page, main, t, notes, shoot }) => {
  await page.goto('/');
  const lists = main.getByRole('navigation', { name: t.Home.switchLists });
  // 名前に未読の数も入る
  const unread = lists.getByRole('link', { name: t.Home.lists.unread.label });
  await unread.click();
  await main.getByRole('region', { name: t.Home.lists.unread.label }).waitFor();
  await shoot('home', page.locator('body'), [
    unread,
    lists.getByRole('link', { name: t.Home.lists.following.label, exact: true }),
  ]);

  const { author } = await call<{ author: { handle: string } }>(page, 'GET', `/notes/${notes[0]}`);
  await page.goto(`/users/${author.handle}`);
  const follow = main.getByRole('button', { name: t.Follow.follow, exact: true });
  await shoot('follow', page.locator('body'), [
    follow,
    main.getByRole('button', { name: t.Follow.mute, exact: true }),
  ]);

  await page.goto('/settings');
  const mails = main.getByRole('region', { name: t.MailSettings.title });
  const published = mails.getByRole('combobox', { name: t.MailSettings.kind.published });
  await shoot('mail', mails, [published]);
});
