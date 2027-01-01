import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteDraft, Viewer } from '../domain/note.js';
import type { NoteCreation, NoteCreationResult } from '../ports/index.js';
import { createNote } from './notes.js';

const person = (id: string) => ({ id, handle: id, displayName: id, disabled: false });
const viewers = { 持ち主: 'u-owner', 共同編集者: 'u-editor', 読める人: 'u-reader' } as const;
const [EDITED, REMOVED, ADDED] = [1, 2, 3].map(
  (n) => `00000000-0000-4000-8000-00000000000${n}`,
) as [string, string, string];
const image = (id: string) => `![図](/files/${id}/a.png)`;
/** EDITED はもとのノートで共同編集者が入れた画像、REMOVED は共同編集者が入れて外した画像を手元でいま入れたもの、ADDED は手元でいま入れた画像 */
const BODY = [EDITED, REMOVED, ADDED].map(image).join('\n');

const histories = (['持ち主', '共同編集者', '読める人'] as const).flatMap((viewer) =>
  (['session', 'token'] as const).flatMap((kind) =>
    (['渡さない', 'ある', 'ゴミ箱', 'ない'] as const).flatMap((source) =>
      (['いない', 'まだ', '書いた'] as const).map((editing) => ({ viewer, kind, source, editing })),
    ),
  ),
);
type History = (typeof histories)[number];

async function create({ viewer, kind, source, editing }: History) {
  const made: NoteCreation[] = [];
  const deps = {
    notes: {
      findDraft: async () =>
        source === 'ない'
          ? null
          : ({
              id: 'n-source',
              ownerId: 'u-owner',
              body: image(EDITED),
              visibility: 'public',
              readers: [],
              coEditors: [person('u-editor')],
              deletedAt: source === 'ゴミ箱' ? new Date(0) : null,
              publishedRevision: 1,
              editing:
                editing === 'いない'
                  ? null
                  : {
                      editor: person('u-now'),
                      lastEditedAt: editing === '書いた' ? new Date(0) : null,
                    },
            } as unknown as NoteDraft),
      listWriters: async (id: string) => (id === 'n-source' ? ['u-owner', 'u-former'] : []),
      listAttachmentWriters: async (id: string) =>
        id === 'n-source'
          ? [EDITED, REMOVED].map((attachmentId) => ({ attachmentId, writerId: 'u-editor' }))
          : [],
      create: async (creation: NoteCreation): Promise<NoteCreationResult> => {
        made.push(creation);
        return { kind: 'created', draft: { id: creation.id } as NoteDraft };
      },
    },
    ids: { newId: () => 'n-new' },
    clock: { now: () => new Date(0) },
  } as unknown as Parameters<typeof createNote>[0];
  const userId = viewers[viewer];
  const signedIn = (kind === 'session'
    ? { kind, userId, role: 'member' }
    : { kind, userId, tokenId: 't', scopes: [] }) as unknown as Viewer;
  await createNote(
    deps,
    signedIn,
    {
      title: '手順',
      tags: [],
      emoji: null,
      body: BODY,
      visibility: 'private',
      ...(source === '渡さない' ? {} : { sourceId: 'n-source' }),
    },
    null,
  );
  return made.map(({ id, ownerId, attachmentWriters, inheritedWriterIds }) => ({
    id,
    ownerId,
    attachmentWriters,
    inheritedWriterIds,
  }));
}

oracleProperty({
  id: 'create-note-source',
  owns: ['src/usecases/notes.ts#createNote'],
  law: {
    statement:
      'もとのノートを渡して作ると、もとの下書きに書いた人の記録を引き継ぐ。使うのは、作る人がもとの下書きを編集できるときだけで、できないときも本文は失わずに作り、渡された ID ではなく利用者でない決まった ID を書いた人にして、誰でも読めるノートにだけリンクさせる。ほかの人がファイルを書き入れた記録は、もとのノートの持ち主だけが引き継ぐ。共同編集者に引き継がせると、持ち主に断らずに、持ち主の画像を誰にでも見せられる。もとの下書きにいまないファイルは、作る人が書き入れたものとしても記録する。',
    authority: '別の下書きに残した内容も、公開したときに前と同じ範囲の人に見えるようにする',
    limits:
      '引き継いだ記録でリンクとファイルを絞ることは、adapters の共通テストと API のテストで確かめる。',
  },
  histories,
  label: ({ viewer, kind, source, editing }) =>
    `${viewer}（${kind}）・もとのノート${source}・編集中の人${editing}`,
  model: ({ viewer, source, editing }) => {
    const me = viewers[viewer];
    const inherits = source === 'ある' && viewer !== '読める人';
    return [
      {
        id: 'n-new',
        ownerId: me,
        attachmentWriters:
          inherits && viewer === '持ち主'
            ? [
                { attachmentId: EDITED, writerId: 'u-editor' },
                { attachmentId: REMOVED, writerId: 'u-editor' },
                { attachmentId: REMOVED, writerId: me },
                { attachmentId: ADDED, writerId: me },
              ]
            : [EDITED, REMOVED, ADDED].map((attachmentId) => ({ attachmentId, writerId: me })),
        inheritedWriterIds: inherits
          ? ['u-owner', 'u-former', ...(editing === '書いた' ? ['u-now'] : [])]
          : source === '渡さない'
            ? []
            : ['00000000-0000-0000-0000-000000000000'],
      },
    ];
  },
  driver: async (history, observe) => {
    try {
      observe('作ったもの', await create(history));
    } catch (error) {
      observe('作ったもの', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('作ったもの', '編集できるノートの書いた人を引き継ぐ', trace[0]?.value, expected) ??
    pass,
  calibrations: [
    {
      name: '書いた人を引き継がない',
      history: { enumerated: '持ち主（session）・もとのノートある・編集中の人いない' },
      law: '編集できるノートの書いた人を引き継ぐ',
      corrupt: () => [{ checkpoint: '作ったもの', value: [] }],
    },
  ],
});
