import { oracleProperty, pass, violation } from '@tanstack/oracles';
import type { DraftHead } from '../domain/note.js';
import type { WaitingOperationRequest } from '../domain/operation-request.js';
import { listWaitingRequests } from './operation-requests.js';

const now = new Date('2026-12-26T00:00:00Z');
const operations = ['notes.publish', 'notes.exportZip', 'admin.notes.get', 'me.update'] as const;
const people = ['持ち主', '共同編集者', 'ほかの人', 'ノートがない'] as const;
const cases = operations.flatMap((operation) =>
  [true, false].flatMap((target) =>
    people.flatMap((who) => [true, false].map((trashed) => ({ operation, target, who, trashed }))),
  ),
);

oracleProperty({
  id: 'waiting-request-notes',
  owns: ['src/usecases/operation-requests.ts#listWaitingRequests'],
  law: {
    statement:
      '待っている依頼には、ノートの操作で、対象のノートが本人のものか共同編集しているもののときだけ、その番号とタイトルを付ける。ゴミ箱のノートは持ち主にだけ付ける。ほかの人のノートは、あることも知らせない',
    authority:
      'PR #622 のレビュー（同じ操作の依頼が並んでも見分けられる）と、下書きを読める人の決まり',
    limits:
      'どの操作の入力に対象の ID があるかは、API のテスト（operation-requests.test.ts）で操作ごとに確かめる',
  },
  histories: cases,
  label: ({ operation, target, who, trashed }) =>
    `${operation}${target ? '・対象あり' : ''}・${who}${trashed ? '・ゴミ箱' : ''}`,
  model: ({ operation, target, who, trashed }) =>
    operation.startsWith('notes.') &&
    target &&
    (who === '持ち主' || (who === '共同編集者' && !trashed))
      ? { number: 7, title: '手順' }
      : null,
  driver: async ({ operation, target, who, trashed }, observe) => {
    const request: WaitingOperationRequest = {
      id: 'r-1',
      operation,
      token: { id: 't-1', name: 'CI', revokedAt: null },
      expiresAt: now,
      targetId: target ? 'n-1' : null,
    };
    const head: DraftHead = {
      id: 'n-1',
      number: 7,
      title: '手順',
      ownerId: who === '持ち主' ? 'u-1' : 'u-2',
      coEditors:
        who === '共同編集者' ? [{ id: 'u-1', handle: 'a', displayName: 'A', disabled: false }] : [],
      deletedAt: trashed ? now : null,
    };
    const deps = {
      operationRequests: { listWaiting: async () => [request] },
      clock: { now: () => now },
      notes: {
        findDraftHead: async (id: string) =>
          id === head.id && who !== 'ノートがない' ? head : null,
      },
    } as unknown as Parameters<typeof listWaitingRequests>[0];
    // 管理者でも、ほかの人の下書きのことは知らせない
    const viewer = { kind: 'session', userId: 'u-1', role: 'admin' } as const;
    try {
      const listed = await listWaitingRequests(deps, viewer);
      observe('ノート', {
        ids: listed.map(({ id }) => id),
        note: listed[0]?.note,
      });
    } catch (error) {
      observe('ノート', { error: String(error) });
    }
  },
  check: (_, trace, note) =>
    JSON.stringify(trace[0]?.value) === JSON.stringify({ ids: ['r-1'], note })
      ? pass
      : violation('ノート', JSON.stringify(trace[0]?.value), '見せてよいノートだけを付ける'),
  calibrations: [
    {
      name: 'ほかの人のノートのタイトルを見せる',
      history: { enumerated: 'notes.publish・対象あり・ほかの人' },
      law: '見せてよいノートだけを付ける',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ids: ['r-1'], note: { number: 7, title: '手順' } },
        })),
    },
  ],
});
