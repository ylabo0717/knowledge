import { shots } from './shots.ts';

shots('tables', async ({ page, main, t, sample, newNote, status, shoot }) => {
  const { cells } = sample.writing;
  const words = t.BodyEditor;
  await page.setViewportSize({ width: 900, height: 620 });
  await newNote(sample.article.title);
  const editor = main.locator('.cm-editor');
  await editor.click();
  await page.keyboard.insertText(`${sample.article.lead}\n\n`);
  // 表計算ソフトは、セルをタブで区切った文字と HTML の表の両方で渡す
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((rows) => {
    const table = rows.map((row) => `<tr><td>${row.join('</td><td>')}</td></tr>`).join('');
    return navigator.clipboard.write([
      new ClipboardItem({
        'text/plain': rows.map((row) => row.join('\t')).join('\n'),
        'text/html': `<table>${table}</table>`,
      }),
    ]);
  }, cells);
  await page.keyboard.press('ControlOrMeta+v');
  const offer = page.getByRole('toolbar', { name: words.tableToolbar });
  const convert = offer.getByRole('button').first();
  await shoot('paste', main, [convert]);

  await convert.click();
  await status('saved').waitFor();
  await editor.locator('.cm-line').last().click();
  const edit = editor.getByRole('button', { name: words.table.edit });
  await shoot('button', main, [edit]);

  await edit.click();
  const dialog = page.getByRole('dialog', { name: words.table.edit });
  const cell = dialog.getByRole('textbox').nth(cells[0]?.length ?? 0);
  await cell.click();
  await shoot('edit', dialog, [
    cell,
    dialog.getByRole('group', { name: words.table.actions }),
    dialog.getByRole('button', { name: words.table.apply }),
  ]);
});
