import { shots } from './shots.ts';

shots('visibility', async ({ page, main, t, sample, publish, newNote, shoot }) => {
  const { title, lead } = sample.article;
  await newNote(title);
  await page.getByRole('button', { name: t.Publish.openAction.settings }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: t.Visibility.choice.restricted }).check();
  const picker = dialog.getByRole('combobox', { name: t.Readers.add });
  await picker.fill(sample.writer.name);
  await dialog.getByRole('option').first().click();
  const confirm = dialog.getByRole('button', { name: t.Publish.confirm.restricted });
  await shoot('settings', dialog, [
    dialog.locator('label').filter({ hasText: t.Publish.choiceGuide.restricted }),
    picker,
    confirm,
  ]);

  await page.setViewportSize({ width: 900, height: 820 });
  const id = await publish({ title, markdown: lead });
  await page.goto(`/notes/${id}/edit`);
  await main.getByRole('button', { name: t.Visibility.title }).click();
  const choices = dialog.getByRole('radiogroup', { name: t.Visibility.title });
  await choices.getByRole('radio', { name: t.Visibility.choice.private }).check();
  await shoot('change', dialog, [
    choices,
    dialog.getByRole('button', { name: t.Visibility.applyAction }),
  ]);
});
