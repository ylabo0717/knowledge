import { published } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';

test('短い画面でも検索で選んだ題を読んでから開ける', async ({ writer }) => {
  const query = unique('Visitor');
  const title = `${query} badge`;
  const id = await published(writer, { title, markdown: 'collection' });
  const input = writer.getByRole('combobox', { name: 'ノート・本・タグ・人を検索' });
  await writer.getByRole('banner').getByRole('button', { name: '検索', exact: true }).click();
  const note = writer.getByRole('dialog').getByText(title, { exact: true });
  await expect(async () => {
    await input.fill('');
    await input.fill(query);
    await expect(note).toBeVisible({ timeout: 1000 });
  }).toPass();
  for (const [width, height] of [
    [320, 240],
    [320, 300],
    [320, 360],
    [390, 320],
    [568, 320],
    [667, 320],
    [390, 480],
    [390, 844],
  ] as const) {
    await writer.setViewportSize({ width, height });
    await input.press('ArrowDown');
    await expect(writer.getByRole('option', { selected: true })).toContainText(title);
    await expect(note).toBeInViewport({ ratio: 1 });
    await input.press('ArrowUp');
  }
  await input.press('ArrowDown');
  await writer.setViewportSize({ width: 320, height: 100 });
  await expect(note).not.toBeInViewport();
  await input.press('Enter');
  await expect(input).toBeFocused();
  await writer.setViewportSize({ width: 320, height: 360 });
  await input.press('ArrowUp');
  await input.press('ArrowDown');
  await expect(note).toBeInViewport({ ratio: 1 });
  await input.press('Enter');
  await expect(writer).toHaveURL(new RegExp(`/notes/${id}$`));
});

test('新しいノートの本文が見え、Tab で字下げせずに添付に移れる', async ({ writer }) => {
  await writer.setViewportSize({ width: 320, height: 240 });
  await writer.goto('/notes/new');
  const body = writer.getByRole('textbox', { name: '本文' });
  await expect(body).toBeFocused();
  await expect(body.locator('.cm-line').first()).toBeInViewport({ ratio: 1 });
  await writer.keyboard.insertText('hello');
  await writer.keyboard.press('Tab');
  const attach = writer.getByRole('button', { name: '画像やファイルを添付' });
  await expect(attach).toBeFocused();
  await expect(attach).toBeInViewport({ ratio: 1 });
  expect(await body.textContent()).toBe('hello');
});

test('コメントから添付、図、送信へ Tab で進める', async ({ writer }) => {
  const id = await published(writer, { title: unique('コメント'), markdown: '本文' });
  await writer.goto(`/notes/${id}`);
  const comment = writer.getByRole('textbox', { name: 'コメント', exact: true });
  await comment.click();
  await writer.keyboard.insertText('hello');
  await writer.keyboard.press('Tab');
  await expect(writer.getByRole('button', { name: '画像やファイルを添付' })).toBeFocused();
  await writer.keyboard.press('Tab');
  await writer.keyboard.press('Tab');
  await expect(writer.getByRole('button', { name: 'コメントする' })).toBeFocused();
  expect(await comment.textContent()).toBe('hello');
});
