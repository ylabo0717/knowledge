import ja from '../../web/messages/ja.json' with { type: 'json' };
import { call } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('co-edit', async ({ page, writer, main, t, sample, publish, shoot }) => {
  const { title, lead, added } = sample.article;
  const id = await publish({ title, markdown: lead });
  await page.setViewportSize({ width: 900, height: 760 });
  await page.goto(`/notes/${id}`);
  await main.locator('summary').filter({ hasText: t.CoEditors.title }).click();
  const people = main.getByRole('region', { name: t.CoEditors.title });
  await shoot('add', page.locator('body'), [
    people.getByRole('combobox', { name: t.CoEditors.add }),
  ]);

  const { handle } = await call<{ handle: string }>(writer, 'GET', '/me');
  await call(page, 'PUT', `/notes/${id}/co-editors/${handle}`, { data: { publishedRevision: 1 } });
  await writer.goto(`/notes/${id}/edit`);
  const editor = writer.getByRole('main').locator('.cm-editor');
  await editor.click();
  await writer.keyboard.press('Control+End');
  await writer.keyboard.insertText(`\n\n${added}`);
  await writer.getByRole('status').filter({ hasText: ja.Editor.status.saved }).waitFor();
  await page.goto(`/notes/${id}/edit`);
  await shoot('turn', main, [main.getByRole('button', { name: t.Editor.beingEdited.takeOver })]);
});
