import { call } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('edit-and-delete', async ({ page, t, sample, publish, shoot }) => {
  const main = page.getByRole('main');
  const { title, lead, added } = sample.article;
  const id = await publish({ title, markdown: lead });
  await page.setViewportSize({ width: 900, height: 620 });
  await page.goto(`/notes/${id}`);
  const trash = main.getByRole('button', { name: t.TrashButton.trash });
  await trash.waitFor();
  await shoot('read', page.locator('body'), [
    main.getByRole('link', { name: t.Note.edit }),
    main.getByRole('link', { name: t.Note.history }),
    trash,
  ]);

  await page.setViewportSize({ width: 900, height: 760 });
  await page.goto(`/notes/${id}/edit`);
  await main.locator('.cm-editor').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(`\n\n${added}`);
  const changes = page.getByRole('button', { name: t.Publish.openAction.changes });
  await changes.click();
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: t.Publish.confirm.public });
  await confirm.waitFor();
  await shoot('changes', dialog, [dialog.getByText(added), confirm]);
  await confirm.click();
  await page.getByRole('link', { name: t.Publish.read }).waitFor();

  await page.goto(`/notes/${id}/revisions/1`);
  const restore = main.getByRole('button', { name: t.RestoreRevision.restore });
  await restore.waitFor();
  await shoot('restore', page.locator('body'), [restore]);

  await call(page, 'DELETE', `/notes/${id}`);
  await page.goto('/trash');
  const row = main.getByRole('listitem').filter({ hasText: title });
  await row.waitFor();
  await shoot('trash', page.locator('body'), [
    row.getByRole('button', { name: t.TrashList.restore }),
    row.getByRole('button', { name: t.TrashList.delete }),
  ]);
});
