import { shots } from './shots.ts';

shots(
  'admin-setup',
  async ({ page, main, t, shoot }) => {
    // 設定の欄がすべて入る高さにする
    await page.setViewportSize({ width: 900, height: 1500 });
    const field = (name: string) => main.getByRole('textbox', { name, exact: true });

    await page.goto('/admin/settings/mail');
    const host = field(t.MailSettingsForm.host);
    await host.fill('mail.example.com');
    await field(t.MailSettingsForm.port).fill('587');
    const save = main.getByRole('button', { name: t.SettingsFrame.save });
    await shoot('mail', main, [
      host,
      field(t.MailSettingsForm.fromAddress),
      main.getByRole('button', { name: t.MailSettingsForm.test, exact: true }),
      save,
    ]);

    await page.goto('/admin/settings/login');
    const domains = field(t.LoginSettingsForm.domains);
    await shoot('login', main, [
      domains,
      main.getByRole('combobox', { name: t.LoginSettingsForm.approval }),
      save,
    ]);

    await page.setViewportSize({ width: 900, height: 620 });
    await page.goto('/admin/settings');
    const zone = main.getByRole('combobox', { name: t.GlobalSettingsForm.timeZone, exact: true });
    await zone.fill('New_York');
    const choice = page.getByRole('option', { name: /America\/New_York/ });
    await shoot('time-zone', main, [zone, choice]);
  },
  'admin',
);
