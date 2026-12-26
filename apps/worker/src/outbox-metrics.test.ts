import { recordMetrics } from '@knowledge/metrics/testing';
import { expect, it } from 'vitest';
import { observeOutbox } from './outbox-metrics.js';

it('配っていないイベントの数を、状態ごとに重ならないよう分ける', async () => {
  const recorded = recordMetrics();
  observeOutbox({
    status: async () => ({
      pending: 5,
      retrying: 2,
      quarantined: 1,
      oldestPendingAt: null,
      failed: [],
    }),
  });

  expect(await recorded.read('knowledge.outbox.events')).toEqual([
    { attributes: { state: 'pending' }, value: 3 },
    { attributes: { state: 'retrying' }, value: 2 },
    { attributes: { state: 'quarantined' }, value: 1 },
  ]);
  await recorded.stop();
});
