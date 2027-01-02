import { shots } from './shots.ts';

shots('note-marks', async ({ page, main, t, sample, publish, shoot }) => {
  await page.setViewportSize({ width: 900, height: 860 });
  const { title, lead } = sample.article;
  const id = await publish({ title, markdown: lead, tags: [] });
  await page.goto(`/notes/${id}/edit`);
  const outdated = main.getByRole('button', { name: t.OutdatedButton.mark });
  await shoot('editor', main, [
    main.getByRole('button', { name: t.EmojiPicker.open }),
    main.getByRole('switch', { name: t.Editor.aiGenerated }),
    main.getByRole('button', { name: t.PickNote.pick }),
    outdated,
  ]);

  await outdated.click();
  await outdated.and(page.locator('[aria-pressed="true"]')).waitFor();
  await page.goto(`/notes/${id}`);
  const successor = page.getByRole('combobox', { name: t.Successor.label });
  await successor.waitFor();
  await shoot('outdated', main.getByRole('note').filter({ has: successor }), [successor]);
});
