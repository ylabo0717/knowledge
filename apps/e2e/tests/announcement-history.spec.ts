import { call } from './awkward-data.ts';
import { expect, test, unique } from './people.ts';
import { ADMIN_STATE, SWEEP_TAG } from './sweep-data.ts';

const about = '/admin/settings/about';
const announcement = '/admin/settings/announcement';

for (const viewport of [
  { width: 1366, height: 768 },
  { width: 390, height: 844 },
]) {
  test.describe(`お知らせの書きかけ（${viewport.width}px）`, { tag: SWEEP_TAG }, () => {
    test.use({ viewport, storageState: ADMIN_STATE });

    test('履歴で戻った後に設定から開き直すと、配信せずに本文と終了日時を残す', async ({ page }) => {
      const settings = page.getByRole('main');
      const open = settings.getByRole('link', { name: 'お知らせ', exact: true });
      const leave = settings.getByRole('link', { name: 'このサイトについて', exact: true });
      const message = settings.getByRole('textbox', { name: 'お知らせの文' });
      const end = settings.locator('input[name="expiresAt"]');
      const saved = () => call(page, 'GET', announcement);
      const before = await saved();
      const draft = unique('書きかけ');
      const deadline = '2031-12-25T18:30';

      await page.goto(about);
      await open.click();
      await expect(page).toHaveURL(announcement);
      const initial = await message.inputValue();
      const initialEnd = await end.inputValue();
      await message.fill(draft);
      await end.fill(deadline);

      page.once('dialog', (dialog) => dialog.dismiss());
      await leave.click();
      await expect(page).toHaveURL(announcement);
      await expect(message).toHaveValue(draft);
      await page.goBack();
      await expect(page).toHaveURL(about);
      await open.click();
      await expect(page).toHaveURL(announcement);
      await expect(message).toHaveValue(draft);
      await expect(end).toHaveValue(deadline);
      expect(await saved()).toEqual(before);

      page.once('dialog', (dialog) => dialog.accept());
      await leave.click();
      await expect(page).toHaveURL(about);
      await open.click();
      await expect(message).toHaveValue(initial);
      await expect(end).toHaveValue(initialEnd);
      expect(await saved()).toEqual(before);
    });
  });
}
