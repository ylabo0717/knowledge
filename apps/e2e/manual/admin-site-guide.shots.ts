import { shots } from './shots.ts';

shots(
  'admin-site-guide',
  async ({ page, main, t, locale, shoot }) => {
    await page.setViewportSize({ width: 900, height: 1550 });
    await page.goto('/admin/settings/about');
    const text = main.getByRole('textbox', { name: t.SiteGuideForm.body[locale] });
    // ひな形をすべて写すと縦に長すぎるので、3 つ目の見出しの節までにする。保存はしない
    const template = await main.locator(`input[name=${locale}]`).inputValue();
    await text.fill(template.split('\n\n## ').slice(0, 4).join('\n\n## '));
    await shoot('form', main, [
      main.getByRole('tablist', { name: t.SiteGuideForm.language }),
      text,
      main.getByRole('button', { name: t.SettingsFrame.save }),
    ]);
  },
  'admin',
);
