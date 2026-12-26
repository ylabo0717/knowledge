import type { EventOutbox } from '@knowledge/core';
import { getMeter } from '@knowledge/metrics';

/** まだ配っていないイベントの数を、計測を送るたびに数える */
export function observeOutbox(outbox: Pick<EventOutbox, 'status'>): void {
  getMeter()
    .createObservableGauge('knowledge.outbox.events', {
      description: 'まだ配っていないイベントの数（state: 待ち・再試行待ち・隔離）',
    })
    .addCallback(async (result) => {
      const { pending, retrying, quarantined } = await outbox.status(0);
      result.observe(pending - retrying, { state: 'pending' });
      result.observe(retrying, { state: 'retrying' });
      result.observe(quarantined, { state: 'quarantined' });
    });
}
