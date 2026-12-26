import { call } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('follow-updates', async ({ page, t, notes, shoot }) => {
  const main = page.getByRole('main');
  await page.goto('/');
  const lists = main.getByRole('navigation', { name: t.Home.switchLists });
  await lists.getByRole('link', { name: t.Home.lists.unread.label, exact: true }).click();
  await main.getByRole('region', { name: t.Home.lists.unread.label }).waitFor();
  await shoot('home', page.locator('body'), [
    lists.getByRole('link', { name: t.Home.lists.unread.label, exact: true }),
    lists.getByRole('link', { name: t.Home.lists.following.label, exact: true }),
  ]);

  const { author } = await call<{ author: { handle: string } }>(page, 'GET', `/notes/${notes[0]}`);
  await page.goto(`/users/${author.handle}`);
  const follow = main.getByRole('button', { name: t.Follow.follow, exact: true });
  await follow.waitFor();
  await shoot('follow', page.locator('body'), [
    follow,
    main.getByRole('button', { name: t.Follow.mute, exact: true }),
  ]);

  await page.goto('/settings');
  const mails = main.getByRole('region', { name: t.MailSettings.title });
  const published = mails.getByRole('combobox', { name: t.MailSettings.kind.published });
  await published.scrollIntoViewIfNeeded();
  await shoot('mail', mails, [published]);
});
