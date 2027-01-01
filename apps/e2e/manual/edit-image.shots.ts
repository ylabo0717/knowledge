import { shots } from './shots.ts';

shots('edit-image', async ({ page, main, t, sample, newNote, status, shoot }) => {
  const words = t.BodyEditor;
  // 編集する画像。何が写っていてもよいので、トップの画面を使う
  await page.setViewportSize({ width: 1000, height: 560 });
  await page.goto('/');
  const image = await page.screenshot();
  await page.setViewportSize({ width: 900, height: 600 });
  await newNote(sample.article.title);
  const editor = main.locator('.cm-editor');
  await editor.click();
  await page.keyboard.insertText(`${sample.article.lead}\n\n`);
  const chosen = page.waitForEvent('filechooser');
  await main.getByRole('button', { name: words.attach }).click();
  await (await chosen).setFiles({
    name: 'booking-page.png',
    mimeType: 'image/png',
    buffer: image,
  });
  const edit = editor.getByRole('button', { name: words.photo.edit });
  await edit.waitFor();
  await status('saved').waitFor();
  await shoot('button', main, [edit]);

  await page.setViewportSize({ width: 1100, height: 800 });
  await edit.click();
  const dialog = page.getByRole('dialog', { name: words.photo.edit });
  const tools = dialog.getByRole('toolbar', { name: words.photo.tools });
  const canvas = dialog.getByRole('img', { name: words.photo.canvas });
  /** 画像の幅と高さに対する割合の所 */
  const at = async ([x, y]: [number, number]) => {
    const box = await canvas.boundingBox();
    if (box === null) throw new Error('画像が見えない');
    return [box.x + x * box.width, box.y + y * box.height] as const;
  };
  const drag = async (tool: string, from: [number, number], to: [number, number]) => {
    await tools.getByRole('button', { name: tool, exact: true }).click();
    await page.mouse.move(...(await at(from)));
    await page.mouse.down();
    await page.mouse.move(...(await at(to)), { steps: 4 });
    await page.mouse.up();
  };
  await canvas.waitFor();
  await drag(words.photo.rect, [0.11, 0.39], [0.54, 0.5]);
  await drag(words.photo.arrow, [0.66, 0.62], [0.56, 0.49]);
  await drag(words.photo.mosaic, [0.2, 0.78], [0.41, 0.86]);
  await tools.getByRole('button', { name: words.photo.number, exact: true }).click();
  await page.mouse.click(...(await at([0.11, 0.445])));
  await tools.getByRole('button', { name: words.photo.text, exact: true }).click();
  await dialog.getByRole('textbox', { name: words.photo.label }).fill(sample.writing.imageText);
  await page.mouse.click(...(await at([0.68, 0.66])));
  await shoot('edit', dialog, [
    tools,
    canvas,
    dialog.getByRole('button', { name: words.photo.actualSize }),
    dialog.getByRole('button', { name: words.photo.apply }),
  ]);
});
