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
  await notice.getByRole('link', { name: 'ひな形を別のタブで編集する' }).click();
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
