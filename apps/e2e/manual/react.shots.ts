import { call } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('react', async ({ page, writer, main, t, sample, notes, shoot }) => {
  const [, , id] = notes;
  const { question, welcome } = sample.comments;
  await page.setViewportSize({ width: 900, height: 1660 });
  await page.goto(`/notes/${id}`);
  const comments = main.getByRole('region', { name: t.Note.comments });
  await comments.getByRole('textbox', { name: t.Comments.label }).fill(question);
  await shoot('write', main, [
    main.getByRole('button', { name: t.Like.like }).last(),
    comments.getByRole('textbox', { name: t.Comments.label }),
    comments.getByRole('button', { name: t.Comments.submit }),
  ]);

  await call(writer, 'POST', `/notes/${id}/comments`, { data: { body: welcome } });
  await page.setViewportSize({ width: 900, height: 700 });
  await page.reload();
  await shoot('reply', comments, [comments.getByRole('button', { name: t.Comments.reply })]);

  // 選んだあとに画面が動くとボタンが消えるので、開き直して一番上から撮る（再読み込みは、前の位置まで送り直す）
  await page.setViewportSize({ width: 900, height: 820 });
  await page.goto(`/notes/${id}`);
  await main.locator('.note-body li').first().selectText();
  await shoot('quote', page.locator('body'), [
    // 英語では、コメントの欄の投稿のボタンと同じ名前になる
    page
      .getByRole('button', { name: t.QuoteButton.comment, exact: true })
      .and(page.locator('[aria-keyshortcuts]')),
  ]);

  await page.getByRole('button', { name: t.SuggestEdit.open, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: t.SuggestEdit.title });
  const replacement = dialog.getByRole('textbox', { name: t.SuggestEdit.replacement });
  const reason = dialog.getByRole('textbox', { name: t.SuggestEdit.reason });
  await replacement.fill(sample.edit.replacement);
  await reason.fill(sample.edit.reason);
  await shoot('suggest', dialog, [
    replacement,
    reason,
    dialog.getByRole('button', { name: t.SuggestEdit.send }),
  ]);
});
