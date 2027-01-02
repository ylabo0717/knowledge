import { shots } from './shots.ts';

shots(
  'attachments',
  async ({ page, main, t, sample, writeNote, attachImage, status, shoot, film }) => {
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

    await page.setViewportSize({ width: 900, height: 900 });
    const body = await writeNote(`${sample.article.lead}\n\n`);
    await film('drop', body, async ({ hold, dropFile }) => {
      await dropFile({ name: 'booking-page.png', image }, body);
      await status('saved').waitFor();
      await body.locator('img[src^="/files/"]').waitFor();
      await hold(2000);
    });
  },
);
