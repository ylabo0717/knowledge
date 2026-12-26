import ja from '../../web/messages/ja.json' with { type: 'json' };
import { call } from '../tests/awkward-data.ts';
import { requestCode } from '../tests/people.ts';
import { open, shots } from './shots.ts';

shots('admin-users', async ({ page, t, sample, becomeAdmin, shoot }) => {
  await becomeAdmin();
  const main = page.getByRole('main');
  /** ログインの設定の、初めての人の扱いを変える */
  const requireApproval = async (required: boolean) => {
    const base = await call<{ emailDomains: string[] }>(page, 'GET', '/admin/settings/login');
    await call(page, 'PATCH', '/admin/settings/login', {
      data: { base, emailDomains: base.emailDomains, requireApproval: required },
    });
  };
  const browser = page.context().browser();
  if (!browser) throw new Error('ブラウザーがない');
  const { member, newcomer } = sample;
  const joined = await open(browser, member.address);
  await call(joined, 'PATCH', '/me', { data: { displayName: member.name } });

  await requireApproval(true);
  try {
    // 承認されるまでログインできず、ログインの画面に残る
    const waiting = await (await browser.newContext()).newPage();
    await waiting.goto('/login');
    await (await requestCode(waiting, newcomer.address))();
    await waiting.getByText(ja.LoginForm.awaitingApproval).waitFor();
    await page.goto('/admin?filter=pending');
    const row = main.getByRole('row').filter({ hasText: newcomer.address });
    await row.waitFor();
    const users = main.getByRole('region', { name: t.Admin.users });
    await users.evaluate((section) => section.scrollIntoView());
    await shoot('pending', users, [
      users.getByRole('link', { name: t.Admin.filter.pending, exact: true }),
      row.getByRole('button', { name: t.ApproveUser.approve }),
      row.getByRole('button', { name: t.DisableUser.reject.change }),
    ]);

    await page.goto(`/admin?q=${encodeURIComponent(member.address)}`);
    const found = main.getByRole('row').filter({ hasText: member.address });
    await found.waitFor();
    await users.evaluate((section) => section.scrollIntoView());
    await shoot('list', users, [
      users.getByRole('search'),
      found.getByRole('button', { name: t.ChangeRole.promote.change }),
      found.getByRole('button', { name: t.DisableUser.disable.change }),
    ]);
  } finally {
    await requireApproval(false);
  }
});
