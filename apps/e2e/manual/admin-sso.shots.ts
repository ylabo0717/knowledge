import { shots } from './shots.ts';

shots(
  'admin-sso',
  async ({ page, main, t, shoot }) => {
    // 設定の欄がすべて入る高さにする
    await page.setViewportSize({ width: 900, height: 1500 });
    await page.goto('/admin/settings/sso');
    const field = (name: string) => main.getByRole('textbox', { name, exact: true });
    await field(t.SsoSettingsForm.issuer).fill('https://idp.example.com');
    await field(t.SsoSettingsForm.clientId).fill('knowledge');
    await shoot('form', main, [
      main.getByRole('button', { name: t.SsoSettingsForm.copyRedirectUri }),
      field(t.SsoSettingsForm.issuer),
      field(t.SsoSettingsForm.clientId),
      main.getByRole('button', { name: t.SsoSettingsForm.check, exact: true }),
      main.getByRole('button', { name: t.SettingsFrame.save }),
    ]);
  },
  'admin',
);
