import { shots } from './shots.ts';

shots(
  'admin-announcement',
  async ({ page, main, t, shoot }) => {
    await page.goto('/admin/settings/announcement');
    const message = main.getByRole('textbox', { name: t.AnnouncementForm.message });
    const save = main.getByRole('button', { name: t.SettingsFrame.save });
    const saved = main.getByRole('status').filter({ hasText: t.SettingsFrame.saved });
    await message.fill(t.AnnouncementForm.example);
    await shoot('form', main, [message, save]);
    await save.click();
    await saved.waitFor();
    try {
      await page.setViewportSize({ width: 900, height: 620 });
      await page.goto('/');
      await shoot('shown', page.locator('body'), [
        page.getByRole('region', { name: t.SiteAnnouncement.label }),
      ]);
    } finally {
      // ほかのページの写真に、お知らせを写さない
      await page.goto('/admin/settings/announcement');
      await message.fill('');
      await save.click();
      await saved.waitFor();
    }
  },
  'admin',
);
