import { call } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('改題した今日のメモを復元し、先に別の本体ができていたら通常のノートとして戻せる', async ({
  writer,
}) => {
  await writer.setViewportSize({ width: 390, height: 844 });
  const dailyDate = '2026-12-22';
  await writer.clock.setFixedTime(new Date('2026-12-22T10:00:00+09:00'));
  const create = (title: string) =>
    call<{ id: string }>(writer, 'POST', '/notes', {
      data: { title, markdown: '訪問記録', dailyDate },
    });
  const { id } = await create('東部商談');
  const restore = writer.getByRole('button', { name: '「東部商談」を元に戻す' });
  const check = writer.getByRole('checkbox', { name: '2026-12-22 の「今日のメモ」に戻す' });
  const current = async () => call(writer, 'GET', '/me/notes?dailyDate=2026-12-22');
  for (const busy of [false, true]) {
    await call(writer, 'DELETE', `/notes/${id}`);
    await writer.goto('/trash');
    await expect(check).not.toBeChecked();
    await check.check();
    const target = busy ? await create('西部商談') : { id };
    await restore.click();
    if (busy) {
      await expect(writer.getByText(/この日のメモに戻せませんでした/)).toBeVisible();
      await expect(check).toBeChecked();
      await check.uncheck();
      await restore.click();
    }
    await expect(restore).toHaveCount(0);
    expect(await current()).toMatchObject({ notes: [{ id: target.id }] });
    expect(await call(writer, 'GET', `/notes/${id}/draft`)).toMatchObject({
      title: '東部商談',
      markdown: '訪問記録',
    });
  }
});
