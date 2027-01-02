import { shots } from './shots.ts';

shots('attachments', async ({ page, main, t, sample, writeNote, attachImage, shoot }) => {
  // 本文に入れる画像。何が写っていてもよいので、トップの画面を使う
  await page.goto('/');
  const image = await page.screenshot();
  await page.setViewportSize({ width: 900, height: 600 });
  const editor = await writeNote(`${sample.article.lead}\n\n`);
  await shoot('button', main, [main.getByRole('button', { name: t.BodyEditor.attach })]);

  const edit = await attachImage(image);
  await shoot('added', main, [
    editor.locator('.cm-line').filter({ hasText: '/files/' }),
    edit,
    main.getByText(t.BodyEditor.preview, { exact: true }).first(),
  ]);
});
