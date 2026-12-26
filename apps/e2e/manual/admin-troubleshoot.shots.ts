import { expect } from '@playwright/test';
import { PgBoss } from 'pg-boss';
import { shots } from './shots.ts';

/** 失敗した処理は画面の操作では作れないので、隔離したイベントの行を DB に置いて撮り、撮ったら消す */
async function withFailedEvent(noteId: string | undefined, take: () => Promise<void>) {
  const boss = new PgBoss({
    connectionString: process.env.DATABASE_URL ?? '',
    supervise: false,
    schedule: false,
  });
  await boss.start();
  const db = boss.getDb();
  const id = crypto.randomUUID();
  try {
    await db.executeSql(
      `insert into outbox_events (id, type, payload, order_key, attempts, last_error, quarantined_at)
       values ($1, 'note.published', $2, $3, 10, 'TypeError', now())`,
      [id, JSON.stringify({ noteId }), id],
    );
    await take();
  } finally {
    await db.executeSql('delete from outbox_events where id = $1', [id]);
    await boss.stop();
  }
}

shots(
  'admin-troubleshoot',
  async ({ page, main, t, notes, shoot }) => {
    await withFailedEvent(notes[0], async () => {
      await page.setViewportSize({ width: 1100, height: 760 });
      await page.goto('/admin/deliveries');
      const events = main.getByRole('region', { name: t.Deliveries.events.title });
      const count = (name: string) => events.locator('dl > div').filter({ hasText: name });
      // ノートを公開したばかりの未配信が片付くまで待つ
      await expect(async () => {
        await page.reload();
        await expect(count(t.Deliveries.events.pending).first().locator('dd')).toHaveText('0', {
          timeout: 1_000,
        });
      }).toPass();
      await shoot('status', events.locator('dl'), [
        count(t.Deliveries.events.pending).first(),
        count(t.Deliveries.events.retrying),
        count(t.Deliveries.events.quarantined),
      ]);
      const table = events.getByRole('table');
      await shoot('failed', table, [
        table.getByRole('cell', { name: 'TypeError' }),
        table.getByRole('button', { name: t.RetryDelivery.retry }),
      ]);
    });
  },
  'admin',
);
