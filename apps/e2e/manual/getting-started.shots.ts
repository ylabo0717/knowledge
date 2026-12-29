import { shots } from './shots.ts';

shots('getting-started', async ({ page, main, t, sample, notes, newNote, status, shoot }) => {
  const header = page.getByRole('banner');
  const menu = header.getByRole('button', { name: new RegExp(`^${t.AccountMenu.menu}`) });

  await page.goto('/');
  const list = main.locator('ul').filter({ hasText: sample.notes[0]?.title });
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
  const actions = main.getByRole('complementary', { name: t.Like.reactions });
  await shoot('read', main, [
    like,
    actions.getByRole('link'),
    bookmark,
    actions.getByRole('button', { name: t.Like.copyLink }),
  ]);

  await page.setViewportSize({ width: 900, height: 540 });
  const title = await newNote(sample.practice.title);
  await status('saved').waitFor();
  const body = main.locator('.cm-editor');
  await body.click();
  await page.keyboard.type(sample.practice.body);
  // 題の保存の「保存済み」と取り違えないよう、本文がいったん未保存になるのを待つ
  await status('unsaved').waitFor();
  await status('saved').waitFor();
  const settings = page.getByRole('button', { name: t.Publish.openAction.settings });
  await shoot('write', main, [title, body, settings]);

  await page.setViewportSize({ width: 900, height: 760 });
  await settings.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: t.Publish.choice.private.label }).check();
  const confirm = dialog.getByRole('button', { name: t.Publish.confirm.firstPrivate });
  await shoot('publish', dialog, [
    dialog.locator('label').filter({ hasText: t.Publish.choice.private.guide }),
    confirm,
  ]);
});
