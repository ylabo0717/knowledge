import { shots } from './shots.ts';

shots('getting-started', async ({ page, t, sample, notes, shoot }) => {
  const header = page.getByRole('banner');
  const main = page.getByRole('main');
  const menu = header.getByRole('button', { name: new RegExp(`^${t.AccountMenu.menu}`) });

  await page.goto('/');
  const list = main.locator('ul').filter({ hasText: sample.notes[0]?.title });
  await list.waitFor();
  await shoot('home', page.locator('body'), [
    list,
    header.getByRole('button', { name: t.HeaderSearch.search }),
    menu,
    header.getByRole('link', { name: t.Layout.write }),
  ]);

  await menu.click();
  const help = page.getByRole('menuitem', { name: t.AccountMenu.help, exact: true });
  await shoot('menu', page.getByRole('menu'), [help]);
  await page.keyboard.press('Escape');

  await page.goto(`/notes/${notes.at(-1)}`);
  const like = main.getByRole('button', { name: t.Like.like }).filter({ visible: true }).first();
  const bookmark = main
    .getByRole('button', { name: t.Bookmark.bookmark })
    .filter({ visible: true })
    .first();
  await like.waitFor();
  await shoot('read', main, [like, bookmark]);

  await page.setViewportSize({ width: 900, height: 540 });
  await page.goto('/notes/new');
  const title = page.getByRole('textbox', { name: t.Editor.title });
  const status = (text: string) =>
    page.getByRole('status').filter({ hasText: new RegExp(`^${text}`) });
  await title.fill(sample.practice.title);
  await page.waitForURL(/\/edit$/);
  await status(t.Editor.status.saved).waitFor();
  const body = main.locator('.cm-editor');
  await body.click();
  await page.keyboard.type(sample.practice.body);
  // 題の保存の「保存済み」と取り違えないよう、本文がいったん未保存になるのを待つ
  await status(t.Editor.status.unsaved).waitFor();
  await status(t.Editor.status.saved).waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  const settings = page.getByRole('button', { name: t.Publish.openAction.settings });
  await shoot('write', main, [title, body, settings]);

  await page.setViewportSize({ width: 900, height: 760 });
  await settings.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: t.Publish.audience.private }).check();
  const confirm = dialog.getByRole('button', { name: t.Publish.confirm.firstPrivate });
  await confirm.waitFor();
  await shoot('publish', dialog, [dialog.getByText(t.Publish.audience.private), confirm]);
});
