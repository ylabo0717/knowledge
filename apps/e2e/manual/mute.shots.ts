import { call } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('mute', async ({ page, main, t, sample, notes, shoot }) => {
  const [first, second, last] = notes;
  const [, , target] = sample.notes;
  const [tag = ''] = target?.tags ?? [];
  const mute = main.getByRole('button', { name: t.Follow.mute, exact: true });
  await page.setViewportSize({ width: 900, height: 560 });
  await page.goto('/');
  await shoot('home', page.locator('body'), [
    main.getByRole('button', { name: t.Follow.muteNote.replace('{title}', target?.title ?? '') }),
  ]);

  await page.goto(`/notes/${last}`);
  await shoot('note', page.locator('body'), [mute]);

  await page.goto(`/tags/${encodeURIComponent(tag)}`);
  await shoot('tag', page.locator('body'), [mute]);

  const { author } = await call<{ author: { handle: string } }>(page, 'GET', `/notes/${first}`);
  await page.goto(`/users/${author.handle}`);
  await shoot('person', page.locator('body'), [mute]);

  const muted = [`/users/${author.handle}/mute`, `/tags/${encodeURIComponent(tag)}/mute`];
  // ノート・タグ・人が 1 つずつ並ぶ一覧にする。同じ人がほかの写真にも写るので、撮ったら解除する
  for (const path of [...muted, `/notes/${second}/mute`]) await call(page, 'PUT', path);
  try {
    await page.setViewportSize({ width: 900, height: 1100 });
    await page.goto('/settings?follows=muted#follows');
    const follows = main.getByRole('region', { name: t.Follows.title });
    await shoot('settings', follows, [
      follows.getByRole('searchbox', { name: t.Follows.search }),
      follows.getByRole('tab', { selected: true }),
      follows.getByRole('listitem').first().getByRole('button'),
    ]);
  } finally {
    for (const path of muted) await call(page, 'DELETE', path);
  }
});
