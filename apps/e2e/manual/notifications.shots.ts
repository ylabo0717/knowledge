import { expect } from '@playwright/test';
import { call } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('notifications', async ({ page, writer, main, t, sample, publish, shoot }) => {
  const { title, lead } = sample.article;
  const id = await publish({ title, markdown: lead });
  await call(writer, 'POST', `/notes/${id}/comments`, { data: { body: sample.comments.question } });
  await call(writer, 'PUT', `/notes/${id}/like`);
  // 通知にはジョブ処理があとから入れる
  await expect(async () => {
    const { items } = await call<{ items: unknown[] }>(page, 'GET', '/notifications');
    expect(items).toHaveLength(2);
  }).toPass();
  await page.setViewportSize({ width: 900, height: 560 });
  await page.goto('/');
  const bell = page.getByRole('banner').getByRole('button', { name: t.Notifications.title });
  await expect(bell).toHaveAccessibleName(/2/);
  await bell.click();
  const news = page.getByRole('dialog', { name: t.Notifications.title });
  await shoot('bell', page.locator('body'), [
    bell,
    news.getByRole('link', { name: title }).first(),
  ]);

  await page.setViewportSize({ width: 900, height: 1100 });
  await page.goto('/settings');
  const mails = main.getByRole('region', { name: t.MailSettings.title });
  await shoot('mail', mails, [
    mails.getByRole('combobox', { name: t.MailSettings.kind.published }),
    mails.getByRole('switch', { name: t.MailSettings.kind.comment, exact: true }),
  ]);
});
