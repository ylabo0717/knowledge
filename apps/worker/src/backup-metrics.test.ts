import { recordMetrics } from '@knowledge/metrics/testing';
import { expect, it } from 'vitest';
import { observeBackup } from './backup-metrics.js';

it.each([
  { name: '最後に取れた日時を秒で出す', last: new Date('2026-12-26T03:00:00Z'), value: 1798254000 },
  { name: '1 度も取れていなければ 0 を出す', last: null, value: 0 },
])('$name', async ({ last, value }) => {
  const recorded = recordMetrics();
  observeBackup({ lastCompletedAt: async () => last });

  expect(await recorded.read('knowledge.backup.last_completed')).toEqual([
    { attributes: {}, value },
  ]);
  await recorded.stop();
});
