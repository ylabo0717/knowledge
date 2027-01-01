import { expect, it } from 'vitest';
import type { OperationRequest } from '../domain/operation-request.js';
import { approveOperationRequest, cancelOperationRequest } from './operation-requests.js';

const now = new Date('2026-12-31T10:00:00+09:00');
const viewer = { kind: 'session', userId: 'u-1', role: 'member' } as const;

/** 読めるのは 1 回だけの保存先。書いたあとに読み直すと、掃除のあとと同じで見つからない */
function sweptAfterRead() {
  const request: OperationRequest = {
    id: 'r-1',
    userId: 'u-1',
    token: { id: 't-1', name: 'CI', revokedAt: null },
    operation: 'me.tokens.create',
    input: {},
    createdAt: now,
    expiresAt: new Date('2026-12-31T10:30:00+09:00'),
    saved: { state: 'pending' },
  };
  let reads = 0;
  return {
    clock: { now: () => now },
    operationRequests: {
      create: async () => request,
      find: async () => (reads++ === 0 ? request : null),
      listWaiting: async () => [],
      cancel: async (): Promise<OperationRequest> => ({
        ...request,
        saved: { state: 'cancelled' },
      }),
      start: async (): Promise<{ started: true; request: OperationRequest }> => ({
        started: true,
        request: { ...request, saved: { state: 'running' } },
      }),
      finish: async () => {},
      deleteCreatedBefore: async () => 1,
    },
  };
}

it('実行が長引いて依頼が掃除されても、したことを返す', async () => {
  const outcome = { state: 'succeeded', result: { id: 't-2' } } as const;
  const done = await approveOperationRequest(sweptAfterRead(), viewer, 'r-1', 'v1', {
    current: async () => 'v1',
    run: async () => outcome,
  });
  expect(done).toMatchObject({ state: 'succeeded', request: { saved: outcome } });
});

it('取り消しは、確定した依頼を返し、あとから読み直さない', async () => {
  const done = await cancelOperationRequest(sweptAfterRead(), viewer, 'r-1');
  expect(done).toMatchObject({ state: 'cancelled' });
});
