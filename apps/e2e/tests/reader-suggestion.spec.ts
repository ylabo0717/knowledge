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
  // 狭い画面では「その他の操作」にたたんである。開いて、まだないことを確かめる
  await reader.getByRole('button', { name: 'その他の操作' }).click();
  await expect(reader.getByRole('button', { name: '本に入れる' })).toBeVisible();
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

  // 通知は、ジョブ処理があとから入れる
  const openNews = async (page: typeof writer, name: string) => {
    await expect(async () => {
      await page.goto('/notifications');
      await expect(page.getByRole('link', { name })).toBeVisible({ timeout: 1000 });
    }).toPass();
    await page.getByRole('link', { name }).click();
  };
  await openNews(writer, '「鍵のしまい方」の修正を提案しました');
  await expect(writer).toHaveURL(`/notes/${id}/edit`);
  await writer.getByRole('button', { name: '修正提案（1 件）' }).click();
  await writer
    .getByRole('dialog')
    .getByRole('button', { name: /^下書きに反映/ })
    .click();
  await expect(writer.getByRole('dialog')).toContainText('下書きに反映しました');
  const draft = await call<{ markdown: string }>(writer, 'GET', `/notes/${id}/draft`);
  expect(draft.markdown).toBe('## 朝\n\n鍵を棚に置きます。\n\n## 夜\n\n鍵を箱に入れます。');

  await openNews(reader, '「鍵のしまい方」へのあなたの修正提案が下書きに反映されました');
  await expect(reader).toHaveURL(`/notes/${id}`);
  await reader.getByRole('button', { name: 'その他の操作' }).click();
  await reader.getByRole('button', { name: '送った修正提案' }).click();
  await expect(sent.getByRole('listitem')).toContainText('下書きに反映されました');
  await expect(sent.getByRole('button', { name: /^取り下げる/ })).toHaveCount(0);
});

test('書き手は、読む画面から届いた修正提案を開いて返事を書いて見送り、読者は返事を読める', async ({
  writer,
  reader,
}) => {
  const id = await published(writer, { title: '返事のノート', markdown: '鍵を棚に置きます。' });
  await writer.goto(`/notes/${id}`);
  await expect(writer.getByRole('link', { name: '編集する' }).first()).toBeVisible();
  await expect(writer.getByRole('link', { name: /^修正提案/ })).toHaveCount(0);
  await call(reader, 'POST', `/notes/${id}/reader-suggestions`, {
    data: { exact: '棚', prefix: '鍵を', suffix: 'に置きます。', revision: 1, replacement: '箱' },
  });

  await writer.setViewportSize({ width: 320, height: 800 });
  await writer.reload();
  await writer.getByRole('link', { name: '修正提案（1 件）' }).click();
  await writer.getByRole('button', { name: '修正提案（1 件）' }).click();
  const dialog = writer.getByRole('dialog', { name: '修正提案' });
  await dialog.getByRole('button', { name: /^見送る/ }).click();
  const reply = dialog.getByRole('textbox', { name: '提案した人への返事（任意）' });
  await expect(reply).toBeFocused();
  await reply.fill('棚は備え付けです。');
  await dialog.getByRole('button', { name: /^見送る/ }).click();
  await expect(dialog.getByRole('listitem')).toContainText('返事：棚は備え付けです。');
  // 押したボタンがなくなっても、キーボードの位置は結果に残る
  await expect(dialog.getByText('見送りました')).toBeFocused();

  await reader.goto(`/notes/${id}`);
  await reader.getByRole('button', { name: '送った修正提案' }).click();
  const sent = reader.getByRole('dialog', { name: '送った修正提案' }).getByRole('listitem');
  await expect(sent).toContainText('見送られました');
  await expect(sent).toContainText('返事：棚は備え付けです。');
});
