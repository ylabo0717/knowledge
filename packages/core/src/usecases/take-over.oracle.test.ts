import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteForUpdate, NoteRepository } from '../ports/index.js';
import { takeOverEditing } from './notes.js';

const at = new Date('2026-12-31T00:00:00Z');
oracleProperty({
  id: 'take-over-confirmed',
  owns: ['src/usecases/notes.ts#takeOverEditing'],
  law: {
    statement:
      '確認した編集を引き継ぐ。交代を挟んだら同じ人に戻っても編集を止めない。確認し直した場合は引き継げる。',
    authority: 'Issue #484',
    limits: '同時刻に0〜2回交代する。権限はAPI、世代の採番とロックは保存先の検査で調べる。',
  },
  histories: [0, 1, 2].flatMap((turns) =>
    [false, true].flatMap((reviewed) =>
      [false, true].map((written) => ({ turns, reviewed, written })),
    ),
  ),
  label: ({ turns, reviewed, written }) => [turns, reviewed, written].join('/'),
  model: ({ turns, reviewed, written }) =>
    turns > 0 && !reviewed
      ? ['conflict', null, null, turns]
      : ['taken_over', 'owner', written ? 'interrupted' : null, turns + 1],
  driver: async ({ turns, reviewed, written }, observe) => {
    const editor = {
      id: turns === 1 ? 'c' : 'b',
      handle: 'user',
      displayName: '利用者',
      disabled: false,
    };
    const current = {
      ownerId: 'owner',
      visibility: 'public',
      readers: [],
      coEditors: [editor],
      deletedAt: null,
      trashGeneration: 0,
      sessionGeneration: turns,
      version: 1,
      title: '議事録',
      tags: [],
      emoji: null,
      aiGenerated: false,
      relations: [],
      body: '追記',
      session: { editorId: editor.id, startedAt: at, lastEditedAt: written ? at : null },
      latestRevision: null,
      publishedRevision: null,
      sharedRevision: null,
      lastFeedAt: null,
    } satisfies NoteForUpdate;
    let next: string | null = null;
    let trigger: string | null = null;
    const notes = {
      closeSession: async (_id, decide) => {
        const decision = decide(current);
        // 保存先が書き込みを止めるのは null のときだけ。閉じるだけの判断とも区別する。
        next = decision === null ? null : (decision.next?.editorId ?? 'closed');
        trigger = decision?.revision?.trigger ?? null;
        const generation = decision?.next ? turns + 1 : turns;
        return {
          decision,
          draft: {
            ...current,
            id: 'n',
            createdByType: 'human',
            editing: {
              editor: next ? { ...editor, id: next } : editor,
              generation,
              startedAt: at,
              lastEditedAt: null,
            },
            hasUnpublishedChanges: true,
            hasUnpublishedAgentEdits: false,
            relationsChanged: false,
            pinned: false,
            acceptsComments: true,
            status: 'normal',
            lastEditedByType: 'human',
            updatedAt: at,
          },
        };
      },
    } satisfies Pick<NoteRepository, 'closeSession'>;
    try {
      const result = await takeOverEditing(
        { notes, clock: { now: () => at }, ids: { newId: () => 'revision' } },
        { kind: 'session', role: 'member', userId: 'owner' },
        'n',
        reviewed ? turns : 0,
      );
      const returned =
        result.kind === 'conflict'
          ? result.current
          : result.kind === 'taken_over'
            ? result.draft
            : null;
      observe('交代', [result.kind, next, trigger, returned?.editing?.generation]);
    } catch (e) {
      observe('交代', String(e));
    }
  },
  check: (_, trace, expected) =>
    differs('交代', '引き継ぎと履歴', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '以前の操作で別の人の編集を止める',
      history: { enumerated: '1/false/true' },
      law: '引き継ぎと履歴',
      corrupt: () => [{ checkpoint: '交代', value: ['taken_over', 'owner', 'interrupted', 2] }],
    },
  ],
});
