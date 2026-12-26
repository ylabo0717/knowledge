import { MailDeliveryError } from '@knowledge/core';
import { recordMetrics } from '@knowledge/metrics/testing';
import { expect, it } from 'vitest';
import { mailFailureCounter } from './mail-metrics.js';

it('送れなかったメールを、わけごとに数える', async () => {
  const recorded = recordMetrics();
  const count = mailFailureCounter();
  const failure = (reason: 'unreachable' | 'refused') => ({
    error: new MailDeliveryError(reason, null, null),
  });
  count([failure('unreachable'), failure('refused')]);
  count([failure('unreachable'), { error: new Error('想定していない失敗') }]);
  count([]);

  expect(await recorded.read('knowledge.mail.failures')).toEqual([
    { attributes: { reason: 'unreachable' }, value: 2 },
    { attributes: { reason: 'refused' }, value: 1 },
    { attributes: { reason: 'other' }, value: 1 },
  ]);
  await recorded.stop();
});
