import sharp from 'sharp';
import { shots } from './shots.ts';

shots('markdown', async ({ page, main, t, sample, newNote, status, shoot }) => {
  const { title, lead, markdown, link } = sample.article;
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

  // 外のサイトにはつながないので、読み取った結果だけを渡す。カードの見た目は本物の画面のもの
  const url = 'https://www.example.com/short-meetings';
  const image = { url: '/link-cards/sample', width: 1200, height: 630 };
  await page.route('**/link-cards', (route) =>
    route.fulfill({ json: { cards: [{ url, ...link, image }] } }),
  );
  const picture = await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="#d0ebff"/><circle cx="600" cy="315" r="190" fill="#fff"/><path d="M600 190v125l90 60" fill="none" stroke="#1c7ed6" stroke-width="36" stroke-linecap="round"/></svg>',
    ),
  )
    .png()
    .toBuffer();
  await page.route(`**${image.url}`, (route) =>
    route.fulfill({ contentType: 'image/png', body: picture }),
  );
  await newNote(title);
  await editor.click();
  await page.keyboard.insertText(`${lead}\n\n${url}`);
  await status('saved').waitFor();
  // プレビューは、開いたときにあったノートのカードを取るので、作ったばかりのノートは開き直す
  await page.reload();
  await main.getByText(t.BodyEditor.preview, { exact: true }).first().click();
  const card = body.locator('.link-card');
  await shoot('card', body, [card]);
});
