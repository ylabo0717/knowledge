import { shots } from './shots.ts';

shots('markdown', async ({ page, main, t, sample, newNote, status, shoot }) => {
  const { title, lead, markdown } = sample.article;
  // 候補の一覧がボタンの下に開く高さにする
  await page.setViewportSize({ width: 900, height: 1000 });
  await newNote(title);
  const editor = main.locator('.cm-editor');
  await editor.click();
  await page.keyboard.insertText(`${lead}\n\n`);
  const insert = editor.getByRole('button', { name: t.BodyEditor.insert });
  await insert.click();
  await shoot('insert', main, [insert, page.getByRole('listbox')]);

  await page.keyboard.press('Escape');
  await page.keyboard.insertText(markdown);
  await status('saved').waitFor();
  await main.getByText(t.BodyEditor.preview, { exact: true }).first().click();
  const body = main.locator('.note-body');
  await shoot('preview', body, [
    body.getByRole('heading').first(),
    body.locator('ul'),
    body.getByRole('table'),
  ]);
});
