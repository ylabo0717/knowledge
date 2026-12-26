import { shots } from './shots.ts';

shots('attachments', async ({ page, t, sample, shoot }) => {
  // 本文に入れる画像。何が写っていてもよいので、トップの画面を使う
  await page.goto('/');
  const image = await page.screenshot();
  await page.setViewportSize({ width: 900, height: 600 });
  const main = page.getByRole('main');
  await page.goto('/notes/new');
  await page.getByRole('textbox', { name: t.Editor.title }).fill(sample.article.title);
  await page.waitForURL(/\/edit$/);
  const editor = main.locator('.cm-editor');
  await editor.click();
  await page.keyboard.insertText(`${sample.article.lead}\n\n`);
  const attach = main.getByRole('button', { name: t.BodyEditor.attach });
  await page.evaluate(() => window.scrollTo(0, 0));
  await shoot('button', main, [attach]);

  const chosen = page.waitForEvent('filechooser');
  await attach.click();
  await (await chosen).setFiles({
    name: 'booking-page.png',
    mimeType: 'image/png',
    buffer: image,
  });
  const edit = editor.getByRole('button', { name: t.BodyEditor.photo.edit });
  await edit.waitFor();
  await page
    .getByRole('status')
    .filter({ hasText: new RegExp(`^${t.Editor.status.saved}`) })
    .waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  await shoot('added', main, [
    editor.locator('.cm-line').filter({ hasText: '/files/' }),
    edit,
    main.getByText(t.BodyEditor.preview, { exact: true }).first(),
  ]);
});
