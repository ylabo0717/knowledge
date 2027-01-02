import { type Point, placeIn, shots } from './shots.ts';

shots('edit-image', async ({ page, main, t, sample, writeNote, attachImage, shoot, film }) => {
  const words = t.BodyEditor;
  // 編集する画像。何が写っていてもよいので、トップの画面を使う
  await page.setViewportSize({ width: 1000, height: 560 });
  await page.goto('/');
  const image = await page.screenshot();
  await page.setViewportSize({ width: 900, height: 600 });
  await writeNote(`${sample.article.lead}\n\n`);
  const edit = await attachImage(image);
  await shoot('button', main, [edit]);

  // ぼかしたあとに出る注意書きまで収まる高さにする
  await page.setViewportSize({ width: 900, height: 760 });
  await edit.click();
  const dialog = page.getByRole('dialog', { name: words.photo.edit });
  const tools = dialog.getByRole('toolbar', { name: words.photo.tools });
  const canvas = dialog.getByRole('img', { name: words.photo.canvas });
  const draw = async (tool: string, from: Point, to: Point) => {
    await tools.getByRole('button', { name: tool, exact: true }).click();
    await page.mouse.move(...(await placeIn(canvas, from)));
    await page.mouse.down();
    await page.mouse.move(...(await placeIn(canvas, to)), { steps: 4 });
    await page.mouse.up();
  };
  await canvas.waitFor();
  const blur = tools.getByRole('button', { name: words.photo.blur, exact: true });
  await film(
    'blur',
    dialog,
    async ({ hold, moveTo, drag }) => {
      await hold(600, canvas);
      await moveTo(blur);
      await hold(300);
      await blur.click();
      await hold(400);
      await drag(canvas, [0.2, 0.78], [0.41, 0.86]);
      await hold(2000, canvas);
    },
    // 画面いっぱいのダイアログは画面の端から 8px しか離れていないので、既定の余白では画面からはみ出す
    { side: 0, top: 0 },
  );

  await page.setViewportSize({ width: 1100, height: 800 });
  await draw(words.photo.rect, [0.11, 0.39], [0.54, 0.5]);
  await draw(words.photo.arrow, [0.66, 0.62], [0.56, 0.49]);
  await tools.getByRole('button', { name: words.photo.number, exact: true }).click();
  await page.mouse.click(...(await placeIn(canvas, [0.11, 0.445])));
  await tools.getByRole('button', { name: words.photo.text, exact: true }).click();
  await dialog.getByRole('textbox', { name: words.photo.label }).fill(sample.writing.imageText);
  await page.mouse.click(...(await placeIn(canvas, [0.68, 0.66])));
  // 線の太さと色を選ぶ所も写るように、丸を最後に描く
  await tools.getByRole('button', { name: words.photo.ellipse, exact: true }).click();
  await dialog.getByRole('button', { name: words.photo.colors.blue, exact: true }).click();
  await draw(words.photo.ellipse, [0.74, 0.38], [0.9, 0.5]);
  await shoot('edit', dialog, [
    tools,
    canvas,
    dialog.getByRole('button', { name: words.photo.actualSize }),
    dialog.getByRole('button', { name: words.photo.apply }),
  ]);
});
