import { call } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('connect-ai', async ({ page, main, t, sample, confirm, shoot }) => {
  await confirm();
  await page.setViewportSize({ width: 900, height: 1300 });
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
  try {
    const guide = main.getByRole('region', { name: t.McpGuide.title });
    await guide.getByText(secret).first().waitFor();
    await shoot('setup', guide, [
      guide.getByRole('button', { name: t.McpGuide.copyPlugin }),
      guide.getByRole('button', { name: t.McpGuide.copyConfigure }),
      guide.getByRole('button', { name: t.McpGuide.copyConfig }),
    ]);
  } finally {
    const { tokens } = await call<{ tokens: { id: string }[] }>(page, 'GET', '/me/tokens');
    for (const { id } of tokens) await call(page, 'DELETE', `/me/tokens/${id}`);
  }
});
