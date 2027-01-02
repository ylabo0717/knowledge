import { call } from './awkward-data.ts';
import { overflowing, overflowingPanels } from './layout.ts';
import { expect, test } from './people.ts';
import { withReviewExtension } from './review-extension.ts';

test('拡張機能を入れた人は、選んだ文のレビューを自分の PC の AI に頼み、届いた提案を採るまで下書きは変わらない', async ({
  writer: page,
}) => {
  // 同じ文を 2 か所に置き、選んだほうだけが変わることを確かめる
  const markdown = '## 朝\n\n鍵をを用意する。\n\n秘密の段落。\n\n## 夜\n\n鍵をを用意する。';
  const { id } = await call<{ id: string }>(page, 'POST', '/notes', {
    data: { title: '鍵の使い方', markdown },
  });
  const review = page.getByRole('button', { name: 'AI レビュー' });
  // 入れていない人の編集画面には出さない
  await page.goto(`/notes/${id}/edit`);
  const body = page.getByRole('textbox', { name: '本文' });
  await expect(body).toBeVisible();
  await expect(review).toHaveCount(0);

  const typo = {
    original: '鍵をを用意する。',
    replacement: '鍵を用意する。',
    reason: '「を」が重なっています。',
    category: 'typo',
    priority: 'high',
    evidence: null,
  };
  const manuscripts = await withReviewExtension(page, [
    typo,
    // 選んだ所の外を指す指摘は、提案にしない
    { ...typo, original: '秘密の段落。', replacement: '' },
  ]);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.reload();
  await expect(review).toBeVisible();
  await body.locator('.cm-line').last().click({ clickCount: 3 });
  await expect(review).toHaveCount(2);
  const problems = async () => [
    ...(await page.evaluate(overflowing)),
    ...(await page.evaluate(overflowingPanels)),
  ];
  expect(await problems()).toEqual([]);
  // 名前が折れて、選んだ文を隠す高さにならない
  const toolbar = await page.getByRole('toolbar', { name: '選んだ文字の書式' }).boundingBox();
  expect(toolbar?.height).toBeLessThan(60);
  // 選んだ文のツールバーは、ページのいちばん後ろに出る
  await review.last().click();
  const dialog = page.getByRole('dialog', { name: 'AI レビュー' });
  await expect(dialog.getByRole('combobox', { name: '依頼する AI' })).toBeVisible();
  expect(await problems()).toEqual([]);
  await dialog.getByRole('button', { name: 'レビューを依頼' }).click();

  await page.getByRole('button', { name: '修正提案（1 件）' }).click();
  // 選んでいない文は、PC の AI に渡す原稿に入らない
  expect(manuscripts).toEqual([expect.stringContaining('鍵をを用意する。')]);
  expect(manuscripts[0]).not.toContain('秘密の段落');
  const draft = () => call<{ markdown: string }>(page, 'GET', `/notes/${id}/draft`);
  expect((await draft()).markdown).toBe(markdown);
  const suggestions = page.getByRole('dialog', { name: '修正提案' });
  await suggestions.getByRole('button', { name: /^下書きに反映/ }).click();
  await expect(suggestions.getByText('下書きに反映しました')).toBeFocused();
  expect((await draft()).markdown).toBe(
    '## 朝\n\n鍵をを用意する。\n\n秘密の段落。\n\n## 夜\n\n鍵を用意する。',
  );
});
