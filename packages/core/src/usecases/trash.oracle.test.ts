import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteForUpdate, NoteRepository } from '../ports/index.js';
import { trashNote } from './notes.js';

const at = new Date('2026-11-26T01:00:00Z');
oracleProperty({
  id: 'trash-confirmed',
  owns: ['src/usecases/notes.ts#trashNote'],
  law: {
    statement:
      '確認した下書きと公開版が両方同じときだけゴミ箱へ移す。別の保存や公開をまたいだ操作は何も書かない。',
    authority: 'Issue #461',
    limits: '初版と未公開、保存と公開の割り込み。権限は通常の検査、行ロックは実DBで検査。',
  },
  histories: [null, 1].flatMap((publishedRevision) =>
    [false, true].flatMap((save) =>
      [false, true].map((publish) => ({ publishedRevision, save, publish })),
    ),
  ),
  label: ({ publishedRevision, save, publish }) => [publishedRevision, save, publish].join('/'),
  model: ({ save, publish }) => (save || publish ? ['conflict', false] : ['trashed', true]),
  driver: async ({ publishedRevision, save, publish }, observe) => {
    const number = publish ? (publishedRevision ?? 0) + 1 : publishedRevision;
    const current = {
      ownerId: 'owner',
      visibility: 'public',
      readers: [],
      coEditors: [],
      deletedAt: null,
      trashGeneration: 0,
      version: save ? 1 : 0,
      title: '原稿',
      tags: [],
      emoji: null,
      aiGenerated: false,
      body: '本文',
      session: null,
      latestRevision: null,
      sharedRevision: null,
      lastFeedAt: null,
      publishedRevision:
        number === null
          ? null
          : {
              id: 'r',
              number,
              title: '原稿',
              tags: [],
              emoji: null,
              aiGenerated: false,
              body: '本文',
              authorType: 'human',
            },
    } satisfies NoteForUpdate;
    let moved = false;
    const notes = {
      changeAccess: async (_id, decide) => {
        const decision = decide(current);
        moved = decision.kind === 'write' && decision.change.trash !== null;
        return { decision, draft: null };
      },
    } satisfies Pick<NoteRepository, 'changeAccess'>;
    try {
      const result = await trashNote(
        { notes: notes as NoteRepository, clock: { now: () => at } },
        { kind: 'session', role: 'member', userId: 'owner' },
        'note',
        { version: 0, publishedRevision },
      );
      observe('移動', [result.kind, moved]);
    } catch (e) {
      observe('移動', String(e));
    }
  },
  check: (_, trace, expected) => differs('移動', '結果と移動', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '下書きの番号だけを見て公開後の原稿を移す',
      history: { enumerated: '/false/true' },
      law: '結果と移動',
      corrupt: () => [{ checkpoint: '移動', value: ['trashed', true] }],
    },
  ],
});
