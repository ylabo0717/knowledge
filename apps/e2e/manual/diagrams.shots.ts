import { shots } from './shots.ts';

shots('diagrams', async ({ page, main, t, sample, newNote, status, shoot }) => {
  const { mermaid, shapes } = sample.writing;
  const words = t.BodyEditor;
  await page.setViewportSize({ width: 1280, height: 900 });
  await newNote(sample.article.title);
  const editor = main.locator('.cm-editor');
  await editor.click();
  await page.keyboard.insertText(mermaid);
  await status('saved').waitFor();
  const side = main.getByRole('button', { name: words.sideBySide });
  await side.click();
  const figure = main.locator('.note-body .mermaid');
  await figure.locator('svg').first().waitFor();
  await shoot(
    'mermaid',
    main.locator('.note-body-side'),
    [editor.locator('.cm-line').first(), figure],
    8,
  );
  await side.click();

  await page.setViewportSize({ width: 900, height: 600 });
  await newNote(sample.article.title);
  await editor.click();
  await page.keyboard.insertText(`${sample.article.lead}\n\n`);
  const draw = main.getByRole('button', { name: words.diagram.draw });
  await shoot('button', main, [draw]);

  await page.setViewportSize({ width: 1280, height: 760 });
  await draw.click();
  const dialog = page.getByRole('dialog');
  const insert = dialog.getByRole('button', { name: words.diagram.insert });
  const frame = page.frameLocator(`iframe[title="${words.diagram.editor}"]`);
  const palette = frame.locator('.geSidebarContainer').first();
  const canvas = frame.locator('.geDiagramContainer');
  const [first, second] = shapes;
  await palette.locator('a.geItem').first().click();
  const shape = canvas.locator('rect[fill="#ffffff"]');
  await shape.dblclick();
  await page.keyboard.type(first);
  await page.keyboard.press('Escape');
  // 選んでいる図形の右に、矢印でつないだ同じ図形を足す
  await page.keyboard.press('Alt+Shift+ArrowRight');
  await shape.nth(1).waitFor();
  await canvas.getByText(first, { exact: true }).last().dblclick();
  await page.keyboard.type(second);
  await page.keyboard.press('Escape');
  await shoot('draw', dialog, [palette, canvas, insert]);
});
