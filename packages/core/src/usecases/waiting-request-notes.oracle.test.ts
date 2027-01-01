import { oracleProperty, pass, violation } from '@tanstack/oracles';
import type { DraftHead } from '../domain/note.js';
import type { WaitingOperationRequest } from '../domain/operation-request.js';
import { listWaitingRequests } from './operation-requests.js';

const now = new Date('2026-12-26T00:00:00Z');
const operations = ['notes.publish', 'notes.exportZip', 'admin.notes.get', 'me.update'] as const;
const people = ['持ち主', '共同編集者', 'ほかの人', 'ノートがない'] as const;
/** 依頼 1 件。who と trashed が同じ依頼は、同じノートを対象にする */
interface Case {
  operation: (typeof operations)[number];
  target: boolean;
  who: (typeof people)[number];
  trashed: boolean;
}
const noteKinds = people.flatMap((who) => [true, false].map((trashed) => ({ who, trashed })));
const numberOf = ({ who, trashed }: Pick<Case, 'who' | 'trashed'>) =>
  noteKinds.findIndex((kind) => kind.who === who && kind.trashed === trashed) + 1;
const single: Case[] = operations.flatMap((operation) =>
  [true, false].flatMap((target) => noteKinds.map((kind) => ({ operation, target, ...kind }))),
);
const publish = single.filter(({ operation, target }) => operation === 'notes.publish' && target);
// 0 件、1 件の全通り、同じ操作の 2 件（同じノートを 2 回、違うノートを両方の順で）
const histories: Case[][] = [
  [],
  ...single.map((request) => [request]),
  ...publish.flatMap((first) => publish.map((second) => [first, second])),
];
const describeCase = ({ operation, target, who, trashed }: Case) =>
  `${operation}${target ? '・対象あり' : ''}・${who}${trashed ? '・ゴミ箱' : ''}`;
const noteOf = (kind: Pick<Case, 'who' | 'trashed'>) => ({
  number: numberOf(kind),
  title: `手順 ${numberOf(kind)}`,
});

oracleProperty({
  id: 'waiting-request-notes',
  owns: ['src/usecases/operation-requests.ts#listWaitingRequests'],
  law: {
    statement:
      '待っている依頼には、ノートの操作で、対象のノートが本人のものか共同編集しているもののときだけ、その番号とタイトルを付ける。ゴミ箱のノートは持ち主にだけ付ける。ほかの人のノートは、あることも知らせない。何件並んでも、それぞれの対象のノートを付ける',
    authority:
      'PR #622 のレビュー（同じ操作の依頼が並んでも見分けられる）と、下書きを読める人の決まり',
    limits:
      'どの操作の入力に対象の ID があるかは、API のテスト（operation-requests.test.ts）で操作ごとに確かめる',
  },
  histories,
  label: (requests) => requests.map(describeCase).join(' → ') || '依頼なし',
  model: (requests) =>
    requests.map((request, i) => ({
      id: `r-${i}`,
      note:
        request.operation.startsWith('notes.') &&
        request.target &&
        (request.who === '持ち主' || (request.who === '共同編集者' && !request.trashed))
          ? noteOf(request)
          : null,
    })),
  driver: async (requests, observe) => {
    const waiting: WaitingOperationRequest[] = requests.map((request, i) => ({
      id: `r-${i}`,
      operation: request.operation,
      token: { id: 't-1', name: 'CI', revokedAt: null },
      expiresAt: now,
      targetId: request.target ? `n-${numberOf(request)}` : null,
    }));
    const heads = new Map<string, DraftHead>(
      noteKinds
        .filter(({ who }) => who !== 'ノートがない')
        .map((kind) => [
          `n-${numberOf(kind)}`,
          {
            id: `n-${numberOf(kind)}`,
            ...noteOf(kind),
            ownerId: kind.who === '持ち主' ? 'u-1' : 'u-2',
            // ほかの人のノートにも、別の共同編集者がいる（いるだけでは見せない）
            coEditors: [
              {
                id: kind.who === '共同編集者' ? 'u-1' : 'u-3',
                handle: 'a',
                displayName: 'A',
                disabled: false,
              },
            ],
            deletedAt: kind.trashed ? now : null,
          },
        ]),
    );
    const deps = {
      operationRequests: { listWaiting: async () => waiting },
      clock: { now: () => now },
      notes: { findDraftHead: async (id: string) => heads.get(id) ?? null },
    } as unknown as Parameters<typeof listWaitingRequests>[0];
    // 管理者でも、ほかの人の下書きのことは知らせない
    const viewer = { kind: 'session', userId: 'u-1', role: 'admin' } as const;
    try {
      const listed = await listWaitingRequests(deps, viewer);
      observe(
        'ノート',
        listed.map(({ id, note }) => ({ id, note })),
      );
    } catch (error) {
      observe('ノート', { error: String(error) });
    }
  },
  check: (_, trace, expected) =>
    JSON.stringify(trace[0]?.value) === JSON.stringify(expected)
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
          value: [{ id: 'r-0', note: noteOf({ who: 'ほかの人', trashed: false }) }],
        })),
    },
    {
      name: '先頭の依頼のノートを、2 件目にも付ける',
      history: {
        enumerated: 'notes.publish・対象あり・持ち主 → notes.publish・対象あり・共同編集者',
      },
      law: '見せてよいノートだけを付ける',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: ['r-0', 'r-1'].map((id) => ({
            id,
            note: noteOf({ who: '持ち主', trashed: false }),
          })),
        })),
    },
  ],
});
