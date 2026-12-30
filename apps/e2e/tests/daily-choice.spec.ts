import { call } from './awkward-data.ts';
import { expect, test } from './people.ts';

for (const useToday of [true, false]) {
  test(`日付変更後の最初の入力を選んだ${useToday ? '当日' : '前日'}のメモだけに保存する`, async ({
    writer,
  }) => {
    const previous = '2026-12-31';
    const current = '2027-01-01';
    await writer.clock.install({ time: new Date('2026-12-31T14:30:00Z') });
    await writer.clock.pauseAt(new Date('2026-12-31T14:59:00Z'));
    await writer.goto('/notes/new?dailyDate=2026-12-31');
    const title = writer.getByRole('textbox', { name: 'タイトル' });
    await expect(writer.getByRole('textbox', { name: '本文' })).toBeVisible();
    await expect(title).toHaveValue(previous);
    await writer.clock.fastForward(180_000);
    await writer.clock.resume();
    const choice = writer.getByRole('dialog', { name: 'どの日のメモに書きますか？' });
    await expect(choice).toBeVisible();
    if (useToday) await choice.getByRole('link', { name: /今日のメモ/ }).click();
    else await choice.getByRole('button', { name: '2026-12-31 のメモに書く' }).click();
    await expect(choice).toHaveCount(0);
    await expect(title).toHaveValue(useToday ? current : previous);
    await title.fill('訪問');
    await expect(writer.getByRole('status').filter({ hasText: /^保存済み/ })).toBeVisible();
    for (const day of [previous, current]) {
      expect(await call(writer, 'GET', `/me/notes?dailyDate=${day}`)).toMatchObject({
        notes: day === (useToday ? current : previous) ? [{ title: '訪問' }] : [],
      });
    }
  });
}
