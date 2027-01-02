import { trashDraft } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('edit-and-delete', async ({ page, main, t, sample, publish, shoot }) => {
  const { title, lead, added } = sample.article;
  const id = await publish({ title, markdown: lead });
  await page.setViewportSize({ width: 900, height: 740 });
  await page.goto(`/notes/${id}`);
  await shoot('read', page.locator('body'), [
    // 本文の下にも同じ名前のリンクがある
    main.getByRole('link', { name: t.Note.edit }).first(),
    main.getByRole('link', { name: t.Note.history }),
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
  await shoot('changes', dialog, [dialog.getByText(added), confirm]);
  await confirm.click();
  await page.getByRole('link', { name: t.Publish.read.published }).waitFor();

  await page.goto(`/notes/${id}/revisions/1`);
  const restore = main.getByRole('button', { name: t.RestoreRevision.restore });
  await shoot('restore', page.locator('body'), [restore]);

  await trashDraft(page, id);
  await page.goto('/trash');
  const row = main.getByRole('listitem').filter({ hasText: title });
  await shoot('trash', page.locator('body'), [
    row.getByRole('button', { name: t.TrashList.restore }),
    row.getByRole('button', { name: t.TrashList.delete }),
  ]);
});
