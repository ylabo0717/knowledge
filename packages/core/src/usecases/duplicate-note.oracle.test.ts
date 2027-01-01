import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteDraft, Viewer } from '../domain/note.js';
import { copiesAgentEdits } from '../domain/revision.js';
import type { NoteCreation, NoteCreationResult } from '../ports/index.js';
import { duplicateNote } from './notes.js';

const person = (id: string) => ({ id, handle: id, displayName: id, disabled: false });
const viewers = {
  持ち主: 'u-owner',
  共同編集者: 'u-editor',
  読める人: 'u-reader',
  ほかの人: 'u-other',
} as const;
const [EDITED, UNRECORDED, REMOVED] = [1, 2, 3].map(
  (n) => `00000000-0000-4000-8000-00000000000${n}`,
) as [string, string, string];
/** もとのノートに書き入れた人の記録。UNRECORDED は記録がなく、REMOVED はもう本文にない */
const recorded = [
  { attachmentId: EDITED, writerId: 'u-editor' },
  { attachmentId: EDITED, writerId: 'u-owner' },
  { attachmentId: REMOVED, writerId: 'u-editor' },
];
const contents = {
  空: {},
  題だけ: { title: '議事録' },
  本文だけ: { body: '決まったこと' },
  画像: { body: [EDITED, UNRECORDED].map((id) => `![図](/files/${id}/a.png)`).join('\n') },
  全部: { title: '議事録', tags: ['定例'], emoji: '📝', aiGenerated: true, body: '決まったこと' },
} as const;
/** 公開していない AI の編集があるか */
const agentEdits = [false, true];
/** 共同編集者が編集中か。「まだ」は、編集を引き継いだだけで何も書いていない */
const editings = ['いない', 'まだ', '書いた'] as const;
const keep = <K extends string>(o: Record<K, unknown>) => Object.keys(o) as K[];

const histories = keep(viewers).flatMap((viewer) =>
  (['session', 'admin'] as const).flatMap((role) =>
    (['public', 'restricted', 'private'] as const).flatMap((visibility) =>
      (['公開した', '未公開', 'ゴミ箱', 'ない'] as const).flatMap((state) =>
        keep(contents).flatMap((content) =>
          // 同じ key で先に作ったノート。同じ複製・ゴミ箱に移した複製・ほかの要求で作ったもの
          (['ない', '複製', 'ゴミ箱の複製', 'ほかの要求'] as const).flatMap((earlier) =>
            agentEdits.flatMap((agent) =>
              // 編集中の共同編集者は、複製を作るときだけ使う
              (earlier === 'ない' ? editings : editings.slice(0, 1)).map((editing) => ({
                viewer,
                role,
                visibility,
                state,
                content,
                earlier,
                agent,
                editing,
              })),
            ),
          ),
        ),
      ),
    ),
  ),
);
type History = (typeof histories)[number];

const filled = (content: History['content']) => ({
  title: '',
  tags: [] as readonly string[],
  emoji: null,
  aiGenerated: false,
  body: '',
  ...contents[content],
});
const shared = ({ visibility }: History) => visibility !== 'private';

const sourceOf = (history: History) =>
  ({
    id: 'n-source',
    ownerId: 'u-owner',
    visibility: history.visibility,
    readers: history.visibility === 'restricted' ? [person('u-reader')] : [],
    coEditors: shared(history) ? [person('u-editor')] : [],
    deletedAt: history.state === 'ゴミ箱' ? new Date(0) : null,
    publishedRevision: history.state === '公開した' ? 2 : null,
    ...filled(history.content),
    hasUnpublishedAgentEdits: history.agent,
    relations: [{ target: 'n-9' }],
    editing:
      history.editing === 'いない'
        ? null
        : {
            editor: person('u-editor'),
            lastEditedAt: history.editing === '書いた' ? new Date(0) : null,
          },
    version: 7,
    pinned: true,
  }) as unknown as NoteDraft;

async function duplicate(history: History) {
  const made: NoteCreation[] = [];
  const earlier = { id: 'n-earlier' } as NoteDraft;
  const deps = {
    notes: {
      findDraft: async () => (history.state === 'ない' ? null : sourceOf(history)),
      listWriters: async (id: string) => (id === 'n-source' ? ['u-owner', 'u-former'] : []),
      listAttachmentWriters: async (id: string) => (id === 'n-source' ? recorded : []),
      create: async (creation: NoteCreation): Promise<NoteCreationResult> => {
        if (history.earlier !== 'ない') {
          return {
            kind: 'exists',
            fingerprint: history.earlier === 'ほかの要求' ? 'other' : 'same',
            draft: earlier,
            trashed: history.earlier === 'ゴミ箱の複製',
          };
        }
        made.push(creation);
        return { kind: 'created', draft: { id: creation.id } as NoteDraft };
      },
    },
    ids: { newId: () => 'n-new' },
    clock: { now: () => new Date(0) },
  } as unknown as Parameters<typeof duplicateNote>[0];
  const viewer: Viewer = {
    kind: 'session',
    userId: viewers[history.viewer],
    role: history.role === 'admin' ? 'admin' : 'member',
  };
  const result = await duplicateNote(deps, viewer, 'n-source', {
    key: 'k',
    fingerprint: 'same',
  });
  return {
    答え: 'draft' in result ? { kind: result.kind, id: result.draft.id } : result,
    作ったもの: made.map(({ at, history: first, events, ...creation }) => ({
      ...creation,
      at: at.getTime(),
      history: first.kind,
      agentRevision: first.kind === 'revision' ? first.revision.agentRevision : null,
      copied: first.kind === 'revision' && copiesAgentEdits(first.revision),
      author: first.kind === 'revision' ? first.revision.authorType : null,
      events: events.map(({ type }) => type),
    })),
  };
}

const answerOf = (history: History) => {
  const { viewer, state, visibility, earlier } = history;
  if (state === 'ない' || state === 'ゴミ箱') return { kind: 'not_found' };
  if (viewer !== '持ち主') {
    const readable =
      (viewer === '共同編集者' && shared(history)) ||
      (state === '公開した' &&
        (visibility === 'public' || (visibility === 'restricted' && viewer === '読める人')));
    return { kind: readable ? 'forbidden' : 'not_found' };
  }
  if (earlier === 'ほかの要求') return { kind: 'key_reused' };
  if (earlier === 'ゴミ箱の複製') return { kind: 'trashed', id: 'n-earlier' };
  return { kind: 'created', id: earlier === '複製' ? 'n-earlier' : 'n-new' };
};

oracleProperty({
  id: 'duplicate-note',
  owns: ['src/usecases/notes.ts#duplicateNote', 'src/domain/revision.ts#copiesAgentEdits'],
  law: {
    statement:
      '複製できるのは、ゴミ箱にない自分のノートだけ。下書きの内容・公開範囲・読める人と、本文に書いた人、ファイルを書き入れた人をそのまま引き継いだ、関係のない新しい下書きを 1 つだけ作る。公開していない AI の編集があるときだけ、その印を持つ版も作る。送り直しでは作らず、先に作った複製を返す。',
    authority: 'issue #548 の完了条件',
    limits:
      'もとを消しても画像が残るかと、読める人の保存は adapters の共通テスト、key の照合は API のテストで確かめる。',
  },
  histories,
  label: ({ viewer, role, visibility, state, content, earlier, agent, editing }) =>
    `${viewer}（${role}）・${visibility}・${state}・${content}・先に作ったもの${earlier}${agent ? '・AI の編集あり' : ''}・編集中の共同編集者${editing}`,
  model: (history) => {
    const answer = answerOf(history);
    return {
      答え: answer,
      作ったもの:
        answer.kind === 'created' && history.earlier === 'ない'
          ? [
              {
                id: 'n-new',
                ownerId: 'u-owner',
                authorType: 'human',
                ...filled(history.content),
                relations: [],
                visibility: history.visibility,
                at: 0,
                history: history.agent
                  ? 'revision'
                  : history.content === '空'
                    ? 'empty'
                    : 'session',
                agentRevision: history.agent ? 1 : null,
                copied: history.agent,
                author: history.agent ? 'human' : null,
                events: history.agent ? ['note.revision_created'] : [],
                idempotency: { key: 'k', fingerprint: 'same' },
                readerIds: history.visibility === 'restricted' ? ['u-reader'] : [],
                attachmentWriters:
                  history.content === '画像'
                    ? [
                        { attachmentId: EDITED, writerId: 'u-editor' },
                        { attachmentId: EDITED, writerId: 'u-owner' },
                        { attachmentId: UNRECORDED, writerId: 'u-owner' },
                      ]
                    : [],
                // 外した共同編集者が書いた分も、書いている途中の人の分も残る。編集を引き継いだだけの人は入れない
                inheritedWriterIds: [
                  'u-owner',
                  'u-former',
                  ...(history.editing === '書いた' ? ['u-editor'] : []),
                ],
              },
            ]
          : [],
    };
  },
  driver: async (history, observe) => {
    try {
      observe('複製', await duplicate(history));
    } catch (error) {
      observe('複製', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('複製', '自分のノートだけを、内容を変えずに 1 つ複製する', trace[0]?.value, expected) ??
    pass,
  calibrations: [
    {
      name: '送り直しで 2 つ目を作る',
      history: {
        enumerated:
          '持ち主（session）・public・公開した・全部・先に作ったもの複製・編集中の共同編集者いない',
      },
      law: '自分のノートだけを、内容を変えずに 1 つ複製する',
      corrupt: () => [
        { checkpoint: '複製', value: { 答え: { kind: 'created', id: 'n-new' }, 作ったもの: [] } },
      ],
    },
  ],
});
