import { shots } from './shots.ts';

shots('publish', async ({ page, main, t, sample, newNote, status, shoot }) => {
  const { title, tag, lead, list } = sample.article;
  const titleBox = await newNote(title);
  await page.getByRole('button', { name: t.TagInput.label }).click();
  await page.keyboard.type(tag);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  const editor = main.locator('.cm-editor');
  await editor.click();
  await page.keyboard.insertText(`${lead}\n\n${list.map((step) => `- ${step}`).join('\n')}`);
  // 題の保存の「保存済み」と取り違えないよう、本文がいったん未保存になるのを待つ
  await status('unsaved').waitFor();
  await status('saved').waitFor();
  const settings = page.getByRole('button', { name: t.Publish.openAction.settings });
  await shoot('write', main, [
    titleBox,
    main.getByRole('listitem').filter({ hasText: tag }).first(),
    editor,
    main.getByText(t.BodyEditor.preview, { exact: true }).first(),
    settings,
  ]);

  await settings.click();
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: t.Publish.confirm.public });
  await shoot('settings', dialog, [
    dialog.locator('label').filter({ hasText: t.Publish.choice.public.guide }),
    confirm,
  ]);
  await confirm.click();
  const read = page.getByRole('link', { name: t.Publish.read.published });
  await shoot('done', dialog, [dialog.getByRole('button', { name: t.CopyLink.copy }), read]);
});
