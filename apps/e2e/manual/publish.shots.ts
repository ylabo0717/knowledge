import { shots } from './shots.ts';

shots('publish', async ({ page, t, sample, shoot }) => {
  const main = page.getByRole('main');
  const { title, tag, lead, list } = sample.article;
  await page.goto('/notes/new');
  const titleBox = page.getByRole('textbox', { name: t.Editor.title });
  await titleBox.fill(title);
  await page.waitForURL(/\/edit$/);
  await page.getByRole('button', { name: t.TagInput.label }).click();
  await page.keyboard.type(tag);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  const editor = main.locator('.cm-editor');
  await editor.click();
  await page.keyboard.insertText(`${lead}\n\n${list.map((step) => `- ${step}`).join('\n')}`);
  const status = (text: string) =>
    page.getByRole('status').filter({ hasText: new RegExp(`^${text}`) });
  await status(t.Editor.status.unsaved).waitFor();
  await status(t.Editor.status.saved).waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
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
  await confirm.waitFor();
  await shoot('settings', dialog, [dialog.getByText(t.Publish.audience.public), confirm]);
  await confirm.click();
  const read = page.getByRole('link', { name: t.Publish.read });
  await read.waitFor();
  await shoot('done', dialog, [dialog.getByRole('button', { name: t.CopyLink.copy }), read]);
});
