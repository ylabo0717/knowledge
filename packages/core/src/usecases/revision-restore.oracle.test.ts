import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteForUpdate, NoteRepository, NoteUpdate } from '../ports/index.js';
import { restoreRevision } from './notes.js';

const at = new Date('2026-12-31T00:00:00Z');
type NoteContent = Pick<
  NoteUpdate,
  'title' | 'tags' | 'emoji' | 'aiGenerated' | 'body' | 'relations'
>;
/** 戻す版の内容 */
const target = {
  title: '原稿',
  tags: ['下書き'],
  emoji: '📘',
  aiGenerated: true,
  body: '初版',
  relations: [
    {
      id: 'r-1',
      kind: 'supplements',
      condition: null,
      source: { heading: null, evidence: '初版' },
      target: { noteId: 'm', revision: 1, heading: null, evidence: '本編' },
    },
  ],
} satisfies NoteContent;

oracleProperty({
  id: 'revision-restore-confirmed',
  owns: ['src/usecases/notes.ts#restoreRevision', 'src/usecases/notes.ts#overwriteDraft'],
  law: {
    statement:
      '確認した後の保存を古い版で上書きしない。同じ内容に戻っても再確認する。確認し直せば、その版の内容をすべて復元できる。',
    authority: 'Issue #484',
    limits:
      '同時刻の保存を0〜2回挟み、同じ本文と違う本文を調べる。編集権限と版の内訳はAPIと実DBで検査する。',
  },
  histories: [0, 1, 2].flatMap((saves) =>
    [false, true].flatMap((same) => [false, true].map((reviewed) => ({ saves, same, reviewed }))),
  ),
  label: ({ saves, same, reviewed }) => [saves, same, reviewed].join('/'),
  model: ({ saves, same, reviewed }) =>
    saves > 0 && !reviewed
      ? ['conflict', false, saves + 1]
      : same
        ? ['unchanged', false]
        : ['restored', target],
  driver: async ({ saves, same, reviewed }, observe) => {
    const version = 1 + saves;
    const current = {
      ...(same
        ? target
        : {
            title: '',
            tags: [],
            emoji: null,
            aiGenerated: false,
            body: '書きかけ',
            relations: [],
          }),
      version,
      ownerId: 'owner',
      visibility: 'public',
      readers: [],
      coEditors: [],
      deletedAt: null,
      sessionGeneration: 1,
      trashGeneration: 0,
      session: null,
      latestRevision: {
        id: 'r',
        number: 1,
        body: target.body,
        authorType: 'human',
        agentRevision: null,
      },
      publishedRevision: null,
      sharedRevision: null,
      lastFeedAt: null,
    } satisfies NoteForUpdate;
    let written: false | NoteContent = false;
    const notes = {
      findRevision: async () => ({
        ...target,
        number: 1,
        author: { id: 'owner', handle: 'owner', displayName: '作者', disabled: false },
        authorType: 'human',
        trigger: 'idle',
        charsAdded: 2,
        charsRemoved: 0,
        createdAt: at,
        startedAt: at,
        endedAt: at,
        agentRevision: null,
      }),
      update: async (_id, decide) => {
        const decision = decide(current);
        if (decision.kind === 'write') {
          const { title, tags, emoji, aiGenerated, body, relations } = decision.update;
          written = { title, tags, emoji, aiGenerated, body, relations };
        }
        return {
          decision,
          draft: {
            ...current,
            id: 'n',
            createdByType: 'human',
            editing: null,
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
    } satisfies Pick<NoteRepository, 'findRevision' | 'update'>;
    try {
      const result = await restoreRevision(
        { notes, clock: { now: () => at }, ids: { newId: () => 'new' } },
        { kind: 'session', role: 'member', userId: 'owner' },
        'n',
        1,
        reviewed ? version : 1,
      );
      observe(
        '復元',
        result.kind === 'conflict'
          ? [result.kind, written, result.current?.version]
          : [result.kind, written],
      );
    } catch (e) {
      observe('復元', String(e));
    }
  },
  check: (_, trace, expected) =>
    differs('復元', '結果と書き込み', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '別の画面で保存した後に復元する',
      history: { enumerated: '1/false/false' },
      law: '結果と書き込み',
      corrupt: () => [{ checkpoint: '復元', value: ['restored', target] }],
    },
  ],
});
