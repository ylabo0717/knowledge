import { shots } from './shots.ts';

shots('admin-setup', async ({ page, t, becomeAdmin, shoot }) => {
  await becomeAdmin();
  // 設定の欄がすべて入る高さにする
  await page.setViewportSize({ width: 900, height: 1500 });
  const main = page.getByRole('main');
  const field = (name: string) => main.getByRole('textbox', { name, exact: true });

  await page.goto('/admin/settings/mail');
  const host = field(t.MailSettingsForm.host);
  await host.fill('mail.example.com');
  await field(t.MailSettingsForm.port).fill('587');
  const save = main.getByRole('button', { name: t.SettingsFrame.save });
  await shoot('mail', main, [
    host,
    field(t.MailSettingsForm.fromAddress),
    main.getByRole('button', { name: t.MailSettingsForm.test }),
    save,
  ]);

  await page.goto('/admin/settings/login');
  const domains = field(t.LoginSettingsForm.domains);
  await domains.waitFor();
  await shoot('login', main, [
    domains,
    main.getByRole('combobox', { name: t.LoginSettingsForm.approval }),
    save,
  ]);
});
