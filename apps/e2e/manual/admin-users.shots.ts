import ja from '../../web/messages/ja.json' with { type: 'json' };
import { call, published } from '../tests/awkward-data.ts';
import { requestCode } from '../tests/people.ts';
import { newcomer } from './samples.ts';
import { sessionFile } from './setup.ts';
import { shots } from './shots.ts';

shots(
  'admin-users',
  async ({ browser, page, main, t, sample, confirm, shoot }) => {
    /** ログインの設定の、初めての人の扱いを変える */
    const requireApproval = async (required: boolean) => {
      const base = await call<{ emailDomains: string[] }>(page, 'GET', '/admin/settings/login');
      await call(page, 'PATCH', '/admin/settings/login', {
        data: { base, emailDomains: base.emailDomains, requireApproval: required },
      });
    };
    const { member } = sample;

    await confirm();
    await requireApproval(true);
    try {
      // 承認されるまでログインできず、ログインの画面に残る
      const waiting = await (await browser.newContext()).newPage();
      await waiting.goto('/login');
      await (await requestCode(waiting, newcomer.address))();
      await waiting.getByText(ja.LoginForm.awaitingApproval).waitFor();
      await waiting.context().close();
      await page.goto('/admin?filter=pending');
      const row = main.getByRole('row').filter({ hasText: newcomer.address });
      const users = main.getByRole('region', { name: t.Admin.users });
      await shoot('pending', users, [
        users.getByRole('link', { name: t.Admin.filter.pending, exact: true }),
        row.getByRole('button', { name: t.ApproveUser.approve }),
        row.getByRole('button', { name: t.DisableUser.reject.change }),
      ]);

      await page.goto(`/admin?q=${encodeURIComponent(member.address)}`);
      const found = main.getByRole('row').filter({ hasText: member.address });
      await shoot('list', users, [
        users.getByRole('search'),
        found.getByRole('button', { name: t.ChangeRole.promote.change }),
        found.getByRole('button', { name: t.DisableUser.disable.change }),
        found.getByRole('button', { name: t.RevokeAccess.change }),
      ]);
    } finally {
      await requireApproval(false);
    }

    // 引き継ぐボタンは、無効にした人の行にだけ出る
    const leaving = await (
      await browser.newContext({ storageState: sessionFile(member.address) })
    ).newPage();
    const { id } = await call<{ id: string }>(leaving, 'GET', '/me');
    const notes = [];
    for (const note of sample.notes.slice(0, 2)) notes.push(await published(leaving, note));
    await call(page, 'POST', `/admin/users/${id}/disable`, { data: {} });
    try {
      await page.goto(`/admin?q=${encodeURIComponent(member.address)}`);
      await main.getByText(t.TransferNotes.open, { exact: true }).click();
      const dialog = page.getByRole('dialog');
      const items = dialog.getByRole('group', { name: t.TransferNotes.items });
      await items.getByRole('checkbox', { name: sample.notes[0]?.title }).check();
      await shoot('transfer', dialog, [
        items,
        dialog.getByPlaceholder(t.TransferNotes.placeholder),
      ]);
    } finally {
      await call(page, 'POST', `/admin/users/${id}/enable`, { data: {} });
      // 無効にするとログアウトするので、ログインし直して、ほかの写真に写り込まないようノートを片付ける
      await leaving.goto('/login');
      await (await requestCode(leaving, member.address))();
      await leaving.waitForURL((url) => url.pathname !== '/login');
      for (const note of notes) await call(leaving, 'DELETE', `/notes/${note}`);
      await leaving.context().close();
    }
  },
  'admin',
);
