import { call, draft } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('同じ題と書き出しのノートを見分け、見つからないものと更新されたものを外してから ZIP を作る', async ({
  writer,
  reader,
}) => {
  await writer.setViewportSize({ width: 390, height: 844 });
  const create = (tag: string, body: string) =>
    draft(writer, { title: '商談議事録', markdown: `定例打合せの記録\n\n${body}`, tags: [tag] });
  const keep = await create('A社', '納期は来週');
  const gone = await create('B社', '見積は来月');
  const edit = await create('C社', '調整中');
  expect((await reader.request.get(`/api/v1/notes/${gone.id}/draft`)).status()).toBe(404);
  const submissions: string[] = [];
  const reads: string[] = [];
  writer.on('request', (request) => {
    if (request.url().endsWith('/me/notes.zip')) submissions.push(request.postData() ?? '');
    if (request.url().endsWith('/draft')) reads.push(request.url());
  });
  await writer.goto('/settings');
  await writer.getByRole('button', { name: '自分のノートをダウンロード' }).click();
  const dialog = writer.getByRole('dialog');
  await dialog.getByText('ノートを選ぶ', { exact: true }).click();
  const row = (tag: string) => dialog.getByRole('listitem').filter({ hasText: tag });
  await expect(row('B社')).toContainText('定例打合せの記録');
  expect(reads).toEqual([]);
  await row('B社').getByRole('button', { name: '本文を確認' }).click();
  await expect(row('B社')).toContainText('見積は来月');
  await expect(row('B社').getByRole('checkbox')).not.toBeChecked();
  for (const tag of ['A社', 'B社', 'C社']) await row(tag).getByRole('checkbox').click();
  await call(writer, 'DELETE', `/notes/${gone.id}`);
  await call(writer, 'PATCH', `/notes/${edit.id}`, {
    headers: { 'If-Match': String(edit.version) },
    data: { markdown: '改訂' },
  });
  const download = dialog.getByRole('button', { name: 'ダウンロード', exact: true });
  await download.click();
  await expect(dialog.getByRole('alert')).toContainText('選んだノートを確認してください。');
  await expect(dialog.getByRole('alert')).not.toContainText('ログイン');
  await dialog.getByText('すべてのノート', { exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByText('ノートを選ぶ', { exact: true }).click();
  await dialog.getByRole('button', { name: '一覧を再読み込み' }).click();
  await expect(row('C社')).toContainText('更新されました');
  await expect(row('C社').getByRole('checkbox')).not.toBeChecked();
  await expect(row('A社').getByRole('checkbox')).toBeChecked();
  await expect(dialog.getByRole('alert')).toContainText(gone.id.slice(-8));
  await expect(dialog).not.toContainText('見積は来月');
  await expect(dialog).not.toContainText('ログイン');
  expect(reads).toHaveLength(1);
  expect(submissions).toHaveLength(1);
  const started = writer.waitForEvent('download');
  await download.click();
  expect(await (await started).failure()).toBeNull();
  expect(submissions).toHaveLength(2);
  expect(new URLSearchParams(submissions[1]).getAll('id')).toEqual([keep.id]);
});

test('書き出しで次のページの案件を検索し、選んだ対象を保持する', async ({ writer }) => {
  await writer.setViewportSize({ width: 390, height: 844 });
  await draft(writer, { title: '離島見積', tags: ['見積'], markdown: '来月納品' });
  for (let i = 0; i < 20; i++) await draft(writer, { title: `別の案件 ${i}`, markdown: '下書き' });
  await writer.goto('/settings');
  await writer.getByRole('button', { name: '自分のノートをダウンロード' }).click();
  const dialog = writer.getByRole('dialog');
  await dialog.getByText('ノートを選ぶ', { exact: true }).click();
  await dialog.getByRole('checkbox', { name: /別の案件 19/ }).click();
  await expect(dialog).not.toContainText('離島見積');
  await dialog.getByLabel('タイトルと本文').fill('離島');
  await dialog.getByLabel('タグ', { exact: true }).fill('見積');
  await dialog.getByRole('button', { name: '絞り込む', exact: true }).click();
  await dialog.getByRole('checkbox', { name: /離島見積/ }).click();
  await expect(dialog.getByRole('checkbox', { name: /別の案件 19/ })).toBeChecked();
  await expect(dialog).toContainText('2 件を選択中');
  const clear = dialog.getByRole('button', { name: '条件をクリア' });
  await clear.focus();
  await clear.press('Enter');
  await expect(dialog.getByLabel('タイトルと本文')).toHaveValue('');
  await expect(clear).toBeFocused();
});
