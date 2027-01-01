import { shots } from './shots.ts';

shots('editor', async ({ page, main, t, sample, newNote, status, shoot }) => {
  const { list, find, replace } = sample.writing;
  const words = t.BodyEditor;
  // 「横に並べる」が出る幅にする
  await page.setViewportSize({ width: 1280, height: 860 });
  await newNote(sample.article.title);
  const editor = main.locator('.cm-editor');
  await editor.click();
  await page.keyboard.insertText(list);
  await status('saved').waitFor();

  const side = main.getByRole('button', { name: words.sideBySide });
  await side.click();
  const preview = main.getByRole('region', { name: words.preview });
  await preview.getByRole('heading').first().waitFor();
  await shoot('side', main, [side, preview]);
  await side.click();

  await page.setViewportSize({ width: 900, height: 860 });
  await main.getByRole('button', { name: words.find.open, exact: true }).click();
  await editor.getByRole('button', { name: words.find.showReplace }).click();
  const query = editor.getByRole('textbox', { name: words.find.search });
  const replacement = editor.getByRole('textbox', { name: words.find.replaceWith });
  await query.fill(find);
  await replacement.fill(replace);
  await shoot('find', main, [
    query,
    replacement,
    editor.getByRole('button', { name: words.find.replaceAll }),
  ]);
});
