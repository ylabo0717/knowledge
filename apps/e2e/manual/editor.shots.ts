import { shots } from './shots.ts';

shots('editor', async ({ page, main, t, sample, writeNote, status, sideBySide, shoot }) => {
  const { list, find, replace } = sample.writing;
  const words = t.BodyEditor;
  // 「横に並べる」が出る幅にする
  await page.setViewportSize({ width: 1280, height: 860 });
  const editor = await writeNote(list);
  await status('saved').waitFor();

  const side = await sideBySide(true);
  const preview = main.getByRole('region', { name: words.preview });
  await preview.getByRole('heading').first().waitFor();
  await shoot('side', main, [side, preview]);
  await sideBySide(false);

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
