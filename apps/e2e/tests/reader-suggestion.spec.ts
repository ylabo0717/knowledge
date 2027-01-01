import { call, published } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('読者が本文から選んだ文の直し方を送ると、書き手の編集画面に届いて下書きに反映でき、読者は結果を見られる', async ({
  writer,
  reader,
}) => {
  const id = await published(writer, {
    title: '鍵のしまい方',
    // 同じ文を 2 か所に置き、選んだほうだけが変わることを確かめる
    markdown: '## 朝\n\n鍵を棚に置きます。\n\n## 夜\n\n鍵を棚に置きます。',
  });
  await reader.setViewportSize({ width: 320, height: 800 });
  await reader.goto(`/notes/${id}`);
  await expect(reader.getByRole('textbox', { name: 'コメント', exact: true })).toBeEditable();
  await expect(reader.getByRole('button', { name: '送った修正提案' })).toHaveCount(0);
  await reader.locator('.note-body[data-heading-links] p').last().selectText();
  await reader.getByRole('button', { name: '修正を提案' }).click();
  const dialog = reader.getByRole('dialog', { name: '修正を提案' });
  await expect(dialog.getByRole('button', { name: '修正提案を送る' })).toBeDisabled();
  await dialog.getByRole('textbox', { name: '修正後' }).fill('鍵を箱に入れます。');
  await dialog.getByRole('button', { name: '修正提案を送る' }).click();
  await expect(dialog.getByRole('status')).toContainText('修正提案を送りました');
  await dialog.getByRole('button', { name: '閉じる' }).click();

  const sent = reader.getByRole('dialog', { name: '送った修正提案' });
  await reader.getByRole('button', { name: '送った修正提案' }).click();
  await expect(sent.getByRole('listitem')).toContainText('確認待ち');
  await sent.getByRole('button', { name: '閉じる' }).click();

  await writer.goto(`/notes/${id}/edit`);
  await writer.getByRole('button', { name: '修正提案（1 件）' }).click();
  await writer
    .getByRole('dialog')
    .getByRole('button', { name: /^下書きに反映/ })
    .click();
  await expect(writer.getByRole('dialog')).toContainText('下書きに反映しました');
  const draft = await call<{ markdown: string }>(writer, 'GET', `/notes/${id}/draft`);
  expect(draft.markdown).toBe('## 朝\n\n鍵を棚に置きます。\n\n## 夜\n\n鍵を箱に入れます。');

  await reader.getByRole('button', { name: '送った修正提案' }).click();
  await expect(sent.getByRole('listitem')).toContainText('下書きに反映されました');
  await expect(sent.getByRole('button', { name: /^取り下げる/ })).toHaveCount(0);
});
