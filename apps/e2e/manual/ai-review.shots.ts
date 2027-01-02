import { call } from '../tests/awkward-data.ts';
import { withReviewExtension } from '../tests/review-extension.ts';
import { shots } from './shots.ts';

shots('ai-review', async ({ page, main, t, sample, shoot }) => {
  await page.setViewportSize({ width: 900, height: 1200 });
  await page.goto('/settings/tokens');
  const setup = main.getByRole('region', { name: t.AiReviewSetup.title });
  await setup.scrollIntoViewIfNeeded();
  await shoot('setup', setup, [
    setup.getByRole('button', { name: t.AiReviewSetup.download }),
    setup.getByText('node install.mjs'),
  ]);

  const { heading, markdown, instruction } = sample.review;
  const { id } = await call<{ id: string }>(page, 'POST', '/notes', {
    data: { title: sample.article.title, markdown: `## ${heading}\n\n${markdown}` },
  });
  await withReviewExtension(page);
  await page.goto(`/notes/${id}/edit`);
  await page.getByRole('button', { name: t.Review.title }).click();
  const dialog = page.getByRole('dialog', { name: t.Review.title });
  await dialog.getByRole('checkbox', { name: t.Suggestions.category.beginner }).click();
  const note = dialog.getByRole('textbox', { name: t.Review.instruction });
  await note.fill(instruction);
  await shoot('request', dialog, [
    dialog.getByRole('group', { name: t.Review.focus }),
    note,
    dialog.getByRole('combobox', { name: t.Review.agent }),
    dialog.getByRole('button', { name: t.Review.send }),
  ]);
});
