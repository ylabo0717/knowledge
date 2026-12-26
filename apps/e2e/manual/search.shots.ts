import { expect } from '@playwright/test';
import { shots } from './shots.ts';

shots('search', async ({ page, main, t, sample, shoot }) => {
  const [, , target] = sample.notes;
  await page.goto(
    `/search?${new URLSearchParams({ q: sample.word, match: 'hybrid', target: 'withAttachments' })}`,
  );
  const result = main.getByRole('link', { name: target?.title });
  // 公開してから検索に出るまで、少しかかる
  await expect(async () => {
    await page.reload();
    await expect(result).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await main.getByText(t.Search.editSearch, { exact: false }).click();
  // あとから出るボタンが、下を押し下げてから測る
  await main.getByRole('button', { name: t.SavedSearches.save }).waitFor();
  await page.setViewportSize({ width: 900, height: 1040 });
  await shoot('results', page.locator('body'), [
    main.getByRole('radiogroup', { name: t.SearchForm.match }),
    main.getByRole('combobox', { name: t.FilterFields.authorLabel }),
    main.getByText(t.Search.targetAndPeriod),
    result,
  ]);

  await page.setViewportSize({ width: 900, height: 760 });
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: t.HeaderSearch.search }).click();
  const dialog = page.getByRole('dialog');
  const input = dialog.getByRole('combobox', { name: t.HeaderSearch.inputLabel });
  await input.fill(sample.word);
  const all = dialog.getByRole('option').first();
  const candidate = dialog.getByRole('option').filter({ hasText: target?.title }).first();
  await shoot('dialog', dialog, [input, all, candidate]);
});
