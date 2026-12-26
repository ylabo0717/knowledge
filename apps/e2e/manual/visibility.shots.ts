import { shots } from './shots.ts';

shots('visibility', async ({ page, t, sample, publish, shoot }) => {
  const main = page.getByRole('main');
  const { title, lead } = sample.article;
  await page.goto('/notes/new');
  await page.getByRole('textbox', { name: t.Editor.title }).fill(title);
  await page.waitForURL(/\/edit$/);
  await page.getByRole('button', { name: t.Publish.openAction.settings }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: t.Publish.audience.restricted }).check();
  const picker = dialog.getByRole('combobox', { name: t.Readers.add });
  await picker.fill(sample.writer.name);
  await dialog.getByRole('option').first().click();
  const confirm = dialog.getByRole('button', { name: t.Publish.confirm.restricted });
  await shoot('settings', dialog, [
    dialog.getByText(t.Publish.audience.restricted),
    picker,
    confirm,
  ]);

  await page.setViewportSize({ width: 900, height: 620 });
  const id = await publish({ title, markdown: lead });
  await page.goto(`/notes/${id}`);
  const choices = main.getByRole('radiogroup', { name: t.Visibility.title });
  await choices.waitFor();
  await shoot('change', page.locator('body'), [choices]);
});
