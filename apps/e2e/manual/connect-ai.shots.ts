import { call } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('connect-ai', async ({ page, main, t, sample, confirm, shoot }) => {
  await confirm();
  await page.setViewportSize({ width: 900, height: 2100 });
  await page.goto('/settings/tokens');
  const form = main.getByRole('region', { name: t.IssueToken.title });
  const name = form.getByRole('textbox', { name: t.IssueToken.name });
  await name.fill(sample.token);
  const submit = form.getByRole('button', { name: t.IssueToken.submit });
  await shoot('issue', form, [
    name,
    form.getByRole('radiogroup', { name: t.IssueToken.permission }),
    form.getByRole('combobox', { name: t.IssueToken.expiration }),
    submit,
  ]);

  const secret = 'x'.repeat(32);
  // 本物のトークンの値を写真に残さないよう、画面に届く前に差し替える
  await page.route('**/me/tokens', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), secret } });
  });
  await submit.click();
  const guide = main.getByRole('region', { name: t.McpGuide.title });
  await guide.getByText(secret).first().waitFor();
  await shoot('setup', guide, [
    guide.getByRole('button', { name: t.McpGuide.copyPlugin }),
    guide.getByRole('button', { name: t.McpGuide.copyConfigure }),
    guide.getByRole('button', { name: t.McpGuide.copyConfig }),
  ]);

  const { heading, markdown, token, edits } = sample.review;
  const { id } = await call<{ id: string }>(page, 'POST', '/notes', {
    data: { title: sample.article.title, markdown: `## ${heading}\n\n${markdown}` },
  });
  const ai = await call<{ secret: string }>(page, 'POST', '/me/tokens', {
    data: { name: token, scopes: ['notes:suggest'], expiresInDays: 30 },
  });
  for (const edit of edits) {
    await call(page, 'POST', `/notes/${id}/edit-suggestions`, {
      headers: { authorization: `Bearer ${ai.secret}`, 'If-Match': '"0"' },
      data: edit,
    });
  }
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto(`/notes/${id}/edit`);
  await page
    .getByRole('button', { name: t.Suggestions.text.open.replace('{count}', String(edits.length)) })
    .click();
  const dialog = page.getByRole('dialog', { name: t.Suggestions.text.title });
  const row = dialog.getByRole('listitem').first();
  const action = (name: string) => row.getByRole('button', { name: new RegExp(`^${name}`) });
  await shoot('suggestions', dialog, [
    row.getByRole('paragraph').first(),
    action(t.Suggestions.text.apply),
    action(t.Suggestions.decline),
    action(t.Suggestions.handle),
  ]);
});
