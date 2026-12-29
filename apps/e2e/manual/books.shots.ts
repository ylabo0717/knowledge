import { expect } from '@playwright/test';
import { call } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('books', async ({ page, main, t, sample, notes, shoot }) => {
  const [first, second] = sample.notes;
  // 候補は検索で探すので、索引に入るまで待つ
  for (const note of [first, second]) {
    await expect(async () => {
      const q = new URLSearchParams({ q: note?.title ?? '' });
      const { results } = await call<{ results: unknown[] }>(page, 'GET', `/search?${q}`);
      expect(results).not.toHaveLength(0);
    }).toPass();
  }
  await page.setViewportSize({ width: 900, height: 1100 });
  await page.goto('/books/new');
  const title = main.getByRole('textbox', { name: t.BookForm.name });
  await title.fill(sample.book);
  const add = main.getByRole('combobox', { name: t.BookForm.add });
  for (const note of [second, first]) {
    await add.fill(note?.title ?? '');
    await page.getByRole('option', { name: note?.title }).click();
  }
  await shoot('new', main, [
    title,
    add,
    main.getByRole('radiogroup', { name: t.BookForm.visibility }),
    main.getByRole('button', { name: t.BookForm.save }),
  ]);

  const { id, version } = await call<{ id: string; version: number }>(page, 'POST', '/books', {
    data: { title: sample.book, noteIds: notes.slice(0, 2) },
  });
  try {
    await page.setViewportSize({ width: 900, height: 620 });
    await page.goto(`/notes/${notes[2]}`);
    await main.getByRole('button', { name: t.AddToBook.open }).click();
    const dialog = page.getByRole('dialog');
    await shoot('add', dialog, [
      dialog.getByRole('button', { name: t.AddToBook.put.replace('{title}', sample.book) }),
      dialog.getByRole('link', { name: t.AddToBook.create }),
    ]);
  } finally {
    await call(page, 'DELETE', `/books/${id}`, { headers: { 'If-Match': String(version) } });
  }
});
