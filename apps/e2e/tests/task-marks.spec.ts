import { published } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('ほかの人のチェックリストに自分用のチェックを付けると、開き直しても残り、書いた人の画面は変わらない', async ({
  writer,
  reader,
}) => {
  const id = await published(writer, {
    title: '初日にやること',
    markdown: '- [ ] 鍵を借りる\n- [x] 席を決める\n- [ ] 端末を受け取る',
  });
  const body = (page: typeof reader) => page.locator('.note-body');
  const errors: string[] = [];
  reader.on('pageerror', (error) => errors.push(error.message));
  await reader.goto(`/notes/${id}`);
  const key = body(reader).getByRole('checkbox', { name: '鍵を借りる' });
  const saved = reader.waitForResponse(
    (res) => res.url().endsWith(`/notes/${id}/task-marks`) && res.request().method() === 'PATCH',
  );
  await key.check();
  expect((await saved).status()).toBe(200);
  await expect(reader.getByText('1/2', { exact: true })).toBeVisible();
  await reader.reload();
  await expect(key).toBeChecked();
  await expect(body(reader).getByRole('checkbox', { name: '端末を受け取る' })).not.toBeChecked();
  await writer.goto(`/notes/${id}`);
  await expect(body(writer).getByRole('checkbox')).toHaveCount(3);
  await expect(body(writer).locator('input:checked')).toHaveCount(1);
  await expect(writer.getByText('自分用のチェック')).toHaveCount(0);
  // サーバーの HTML と食い違うと、React が画面を描き直して例外を出す
  expect(errors).toEqual([]);
});
