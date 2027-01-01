import { shots } from './shots.ts';

shots('blocks', async ({ page, main, t, sample, writeNote, status, sideBySide, shoot }) => {
  const { blocks, code } = sample.writing;
  // 左に書き方、右に表示を並べて見せる
  await page.setViewportSize({ width: 1280, height: 900 });
  const body = main.getByRole('region', { name: t.BodyEditor.preview }).locator('.note-body');
  /** 本文を書き、プレビューを横に並べる */
  const write = async (markdown: string) => {
    await writeNote(markdown);
    await status('saved').waitFor();
    await sideBySide(true);
  };
  const both = main.locator('.note-body-side');

  await write(blocks);
  await body.locator('details').waitFor();
  await shoot(
    'boxes',
    both,
    [body.locator('.message').first(), body.locator('.message').nth(1), body.locator('details')],
    8,
  );

  await write(code);
  await body.locator('.katex-display').waitFor();
  await shoot(
    'code',
    both,
    [body.locator('.code-block'), body.locator('.katex-display'), body.locator('.footnotes')],
    8,
  );
});
