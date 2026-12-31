import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteForUpdate, NoteRepository } from '../ports/index.js';
import { trashNote, trashScope } from './notes.js';

const at = new Date('2026-11-26T01:00:00Z');
oracleProperty({
  id: 'trash-confirmed',
  owns: ['src/usecases/notes.ts#trashNote', 'src/usecases/notes.ts#trashScope'],
  law: {
    statement:
      '確認した下書き、公開版、ゴミ箱の世代、公開範囲、読者、共同編集者が変わっていなければ移す。',
    authority: 'Issue #461、#484',
    limits:
      '初版と未公開、保存と公開、復元、公開先の変更各1回。権限は通常の検査、行ロックは実DBで検査。',
  },
  histories: [null, 1].flatMap((publishedRevision) =>
    [false, true].flatMap((save) =>
      [false, true].flatMap((publish) =>
        ['同じ', '復元', '範囲', '読者', '共同編集者', '並べ替え', '改名', '無効化'].map(
          (change) => ({
            publishedRevision,
            save,
            publish,
            change,
          }),
        ),
      ),
    ),
  ),
  label: ({ publishedRevision, save, publish, change }) =>
    [publishedRevision, save, publish, ...(change === '同じ' ? [] : [change])].join('/'),
  model: ({ save, publish, change }) =>
    save || publish || !['同じ', '並べ替え', '改名'].includes(change)
      ? ['conflict', false]
      : ['trashed', true],
  driver: async ({ publishedRevision, save, publish, change }, observe) => {
    const person = (id: string) => ({ id, handle: id, displayName: '同じ名前', disabled: false });
    const before: Parameters<typeof trashScope>[0] = {
      trashGeneration: 1,
      visibility: 'restricted',
      readers: change === '範囲' ? [] : [person('a'), person('b')],
      coEditors: [person('c')],
    };
    const number = publish ? (publishedRevision ?? 0) + 1 : publishedRevision;
    const after = { ...before };
    switch (change) {
      case '範囲':
        after.visibility = 'public';
        break;
      case '読者':
        after.readers = [person('d'), person('b')];
        break;
      case '並べ替え':
        after.readers = before.readers.toReversed();
        break;
      case '改名':
        after.coEditors = [{ ...person('c'), displayName: '新しい名前' }];
        break;
      case '共同編集者':
        after.coEditors = [person('d')];
        break;
      case '無効化':
        after.coEditors = [{ ...person('c'), disabled: true }];
        break;
      case '復元':
        after.trashGeneration++;
        break;
    }
    const current = {
      ...after,
      ownerId: 'owner',
      deletedAt: null,
      sessionGeneration: 1,
      version: save ? 1 : 0,
      title: '原稿',
      tags: [],
      emoji: null,
      aiGenerated: false,
      relations: [],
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
              relations: [],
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
        (scope) => scope === trashScope(before),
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
