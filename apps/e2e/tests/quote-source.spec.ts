import { call, published } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('表の一行を引用すると、改訂後も選んだ版の列と節が読める', async ({ writer, reader }) => {
  const id = await published(writer, {
    title: '見積',
    markdown: '## 一括\n\n| 案 | 単価 | 数量 |\n|---|---|---|\n| A | 123 | 45 |\n| B | 123 | 45 |',
  });
  const path = `/notes/${id}`;
  await reader.setViewportSize({ width: 320, height: 800 });
  await reader.goto(path);
  // 本文は先に届く。選択の変化を受け取れるよう、コメントの入力欄が使えるまで待つ。
  const editor = reader.getByRole('textbox', { name: 'コメント', exact: true });
  await expect(editor).toBeEditable();
  const row = reader.locator('.note-body[data-heading-links] tbody tr').first();
  await row.evaluate((tr) => document.getSelection()?.selectAllChildren(tr));
  await reader.getByRole('button', { name: 'コメント', exact: true }).click();
  await editor.click();
  await reader.keyboard.insertText('単価の確認です');
  await reader.getByRole('button', { name: 'コメントする' }).click();
  const comment = reader.getByRole('article', { name: /のコメント .* #1$/ });
  const quote = comment.getByRole('button', { name: /本文のこの文へ移動/ });
  const source = comment.getByRole('link', { name: '引用元: バージョン 1 の全文' });
  const check = async () => {
    await expect(quote).toContainText('案 A');
    await expect(quote).toContainText('単価 123');
    await expect(quote).toContainText('数量 45');
    await expect(comment).toContainText('一括');
    await expect(source).toHaveAttribute('href', `${path}/revisions/1?view=full`);
  };
  await check();
  await quote.click();
  await expect(comment).not.toContainText('いまの本文では引用した箇所を特定できません');
  await check();

  const draft = await call<{ version: number }>(writer, 'GET', `${path}/draft`);
  const changed = await call<{ version: number }>(writer, 'PATCH', path, {
    data: { markdown: '## 分納\n\n| 案 | 数量 | 単価 |\n|---|---|---|\n| A | 123 | 45 |' },
    headers: { 'If-Match': String(draft.version) },
  });
  await call(writer, 'POST', `${path}/publish`, {
    data: { visibility: 'public', publishedRevision: 1 },
    headers: { 'If-Match': String(changed.version) },
  });
  await reader.reload();
  await expect(reader.locator('.note-body[data-heading-links]')).toContainText('分納');
  await check();
  await source.click();
  await expect(reader.getByRole('main')).toContainText('| 案 | 単価 | 数量 |');

  // 本文を読めても、指定した人にだけ見せるノートの過去の版は読めない。
  const { handle } = await call<{ handle: string }>(reader, 'GET', '/me');
  await call(writer, 'PUT', `${path}/visibility`, {
    data: { visibility: 'restricted', readers: [handle], publishedRevision: 2 },
  });
  const denied = reader.waitForResponse(
    (response) => new URL(response.url()).pathname === `/api/v1${path}/revisions/1`,
  );
  await reader.goto(path);
  expect((await denied).status()).toBe(404);
  await expect(quote).toContainText('123');
  await expect(quote).not.toContainText('単価');
  await expect(comment).not.toContainText('一括');
  await expect(source).toHaveCount(0);
});
