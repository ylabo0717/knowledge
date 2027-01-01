import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Note, Viewer, Visibility } from '../domain/note.js';
import type { NoteRepository } from '../ports/index.js';
import { listCommentMentionCandidates } from './mentions.js';

/** ノートとの関わり。管理者は、持ち主に見せてもらっていない */
const ROLES = ['持ち主', '読める人', '共同編集者', '管理者', 'ほかの人'] as const;
type Role = (typeof ROLES)[number];
const VISIBILITIES: Visibility[] = ['public', 'restricted', 'private'];

const histories = ROLES.flatMap((me) =>
  VISIBILITIES.flatMap((visibility) =>
    (['ある', 'ゴミ箱', 'ない'] as const).map((note) => ({ me, visibility, note })),
  ),
);
const LAW = '知らせが届く人だけを、読めるとする';

/** 持ち主が見せている人か */
const shownTo = (role: Role, visibility: Visibility) => {
  if (visibility === 'public' || role === '持ち主') return true;
  return visibility === 'restricted' && (role === '読める人' || role === '共同編集者');
};

oracleProperty({
  id: 'comment-mentions',
  owns: ['src/usecases/mentions.ts#listCommentMentionCandidates', 'src/domain/note.ts#readableBy'],
  law: {
    statement:
      'コメントで呼ぶ人の候補には、持ち主がそのノートを見せている人だけを読めると付ける。管理者でも、見せてもらっていなければ読めないとする。自分に見せていないノートと、ゴミ箱のノートでは、だれが読めるかを返さない',
    authority: 'issue #547 の完了条件「コメントの @ の候補で、ノートを読めない人が分かる」',
    limits: '人の探し方と並びは、adapters の共通テストで確かめる',
  },
  histories,
  label: ({ me, visibility, note }) => `${me}が ${visibility} の、${note}ノートで`,
  model: ({ me, visibility, note }) =>
    note !== 'ある' || !shownTo(me, visibility)
      ? 'ノートがない'
      : ROLES.filter((role) => role !== me).map(
          (role) => `${role}: ${shownTo(role, visibility) ? '読める' : '読めない'}`,
        ),
  driver: async ({ me, visibility, note }, observe) => {
    const stored = {
      id: 'n',
      owner: { id: '持ち主' },
      visibility,
      readerIds: visibility === 'restricted' ? ['読める人'] : [],
      coEditorIds: visibility === 'private' ? [] : ['共同編集者'],
      deletedAt: note === 'ゴミ箱' ? new Date(0) : null,
    } as unknown as Note;
    const deps = {
      notes: {
        findById: async () => (note === 'ない' ? null : stored),
      } as unknown as NoteRepository,
      users: {
        searchActive: async ({ excludeId, limit }: { excludeId: string; limit: number }) =>
          ROLES.filter((role) => role !== excludeId)
            .slice(0, limit)
            .map((id) => ({ id, handle: id, displayName: id, disabled: false, affiliation: '' })),
      },
    };
    const viewer: Viewer = {
      kind: 'session',
      userId: me,
      role: me === '管理者' ? 'admin' : 'member',
    };
    try {
      const found = await listCommentMentionCandidates(deps, viewer, 'n', { limit: 10 });
      observe(
        '候補',
        found === null
          ? 'ノートがない'
          : found.map(({ id, canRead }) => `${id}: ${canRead ? '読める' : '読めない'}`),
      );
    } catch (error) {
      observe('候補', String(error));
    }
  },
  check: (_, trace, expected) => differs('候補', LAW, trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '管理者を、いつも読めるとする',
      history: { enumerated: '持ち主が restricted の、あるノートで' },
      law: LAW,
      corrupt: () => [
        {
          checkpoint: '候補',
          value: ['読める人: 読める', '共同編集者: 読める', '管理者: 読める', 'ほかの人: 読めない'],
        },
      ],
    },
  ],
});
