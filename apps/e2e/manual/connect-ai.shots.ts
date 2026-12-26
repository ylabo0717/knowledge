import { call } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('connect-ai', async ({ page, main, t, sample, shoot }) => {
  await page.setViewportSize({ width: 900, height: 1300 });
  await page.goto('/settings/tokens');
  const form = main.getByRole('region', { name: t.IssueToken.title });
  const name = form.getByRole('textbox', { name: t.IssueToken.name });
  await name.fill(sample.token);
  const submit = form.getByRole('button', { name: t.IssueToken.submit });
  await shoot('issue', form, [
    name,
    form.getByRole('radiogroup', { name: t.IssueToken.permission }),
    submit,
  ]);

  await submit.click();
  try {
    const secret = await form.getByRole('status').locator('code').textContent();
    // 本物のトークンの値は、写真に残さない
    await main.evaluate((element, value) => {
      const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const text = texts.currentNode;
        text.nodeValue =
          text.nodeValue?.replaceAll(value, 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx') ?? '';
      }
    }, secret ?? '');
    const guide = main.getByRole('region', { name: t.McpGuide.title });
    await shoot('setup', guide, [
      guide.getByRole('button', { name: t.McpGuide.copyPlugin }),
      guide.getByRole('button', { name: t.McpGuide.copyUrl }),
    ]);
  } finally {
    const { tokens } = await call<{ tokens: { id: string }[] }>(page, 'GET', '/me/tokens');
    for (const { id } of tokens) await call(page, 'DELETE', `/me/tokens/${id}`);
  }
});
