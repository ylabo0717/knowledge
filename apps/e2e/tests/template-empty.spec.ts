import { call } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('空のひな形を選んでも命令が残り、編集と次の登録に進める', async ({ writer }) => {
  const { id } = await call<{ id: string }>(writer, 'POST', '/notes', {
    data: { title: '未記入', markdown: '', tags: ['ひな形'] },
  });
  await writer.goto('/notes/new');
  const editor = writer.getByRole('textbox', { name: '本文' });
  await editor.click();
  await writer.keyboard.insertText('/ひな形');
  const add = writer.getByRole('option', { name: /自分のひな形を作成.*タグ「ひな形」/ });
  await expect(add).toBeVisible();
  await writer.getByRole('option', { name: /ひな形：未記入/ }).click();
  const notice = writer.getByRole('alert').filter({ hasText: '本文がありません' });
  await expect(notice).toBeVisible();
  await expect(editor).toHaveText('/ひな形');
  const edit = writer.context().waitForEvent('page');
  await notice.getByRole('link', { name: '元のノートを別のタブで編集する' }).click();
  const draft = await edit;
  await expect(draft).toHaveURL(`/notes/${id}/edit`);
  await expect(draft.getByRole('textbox', { name: 'タイトル' })).toHaveValue('未記入');
  await draft.close();
  await editor.click();
  await writer.keyboard.press('ControlOrMeta+a');
  await writer.keyboard.insertText('/ひな形');
  const create = writer.context().waitForEvent('page');
  await add.click();
  const next = await create;
  await expect(notice).toHaveCount(0);
  await expect(next).toHaveURL(/\/notes\/new\?tag=/);
  expect(new URL(next.url()).searchParams.get('tag')).toBe('ひな形');
  await expect(next.getByText('ひな形', { exact: true })).toBeVisible();
  await next.close();
});

test('別の画面でひな形を改題して外したら、今の内容を示し、入力した命令を残す', async ({
  writer,
}) => {
  const { id, version } = await call<{ id: string; version: number }>(writer, 'POST', '/notes', {
    data: { title: '定型文X', markdown: '初稿', tags: ['ひな形'] },
  });
  await writer.setViewportSize({ width: 320, height: 800 });
  await writer.goto('/notes/new');
  const editor = writer.getByRole('textbox', { name: '本文' });
  await editor.click();
  await writer.keyboard.insertText('/定型文X');
  const candidate = writer.getByRole('option', { name: /ひな形：定型文X/ });
  await expect(candidate).toBeVisible();
  await expect(writer.getByRole('status').filter({ hasText: /^保存済み/ })).toBeVisible();
  await call(writer, 'PATCH', `/notes/${id}`, {
    headers: { 'If-Match': String(version) },
    data: { title: '定型文Y', markdown: '宿泊費は1泊8,000円まで。', tags: [] },
  });
  await candidate.click();
  const warning = writer.getByRole('alert').filter({ hasText: '挿入しませんでした' });
  await expect(warning).toContainText(/定型文X.*定型文Y.*宿泊費.*タグ「ひな形」が外れ/);
  await expect(warning.getByRole('link')).toHaveAttribute('href', `/notes/${id}/edit`);
  await expect(editor).toHaveText('/定型文X');
  await writer.reload();
  await expect(editor).toHaveText('/定型文X');
});
