import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { MemoryUserRepository } from '../users/memory.js';
import { MemoryCommentRepository } from './memory.js';

const edits = [[], ['A'], ['A', '初稿'], ['初稿']] as const;
const at = new Date('2026-11-28T01:00:00Z');
const instant = at.toISOString();
const expected = (result: 'changed' | 'edited' | 'deleted', body: string, version: number) => ({
  result,
  body,
  version,
  lists: 1 + version + Number(result === 'deleted'),
  createdAt: instant,
  newComment: true,
  distinct: true,
  repeat: result === 'deleted' ? 'deleted' : null,
  editedAt: version > 0 ? instant : null,
  deletedAt: result === 'deleted' ? instant : null,
});

const content = (body: string) => ({ body, html: `<p>${body}</p>`, mentionedUserIds: [], at });
async function posted(id: string, body: string) {
  const users = new MemoryUserRepository();
  const repo = new MemoryCommentRepository(users);
  const authorId = users.insert({ handle: 'alice', displayName: 'アリス' });
  await repo.add({
    id,
    noteId: 'note',
    authorId,
    authorType: 'human',
    parentId: null,
    quote: null,
    idempotency: null,
    ...content(body),
  });
  return repo;
}

oracleProperty({
  id: 'comment-version',
  owns: [
    'src/comments/memory.ts#MemoryCommentRepository.add',
    'src/comments/memory.ts#MemoryCommentRepository.edit',
    'src/comments/memory.ts#MemoryCommentRepository.softDelete',
    'src/comments/memory.ts#memoryCommentVersion',
    'src/comments/version.ts#commentVersion',
  ],
  law: {
    statement:
      '確認後に一度でも書き直されたコメントは、本文や編集日時が同じでも編集も削除もせず、再確認した版なら変更できる。',
    authority: 'Issue #484',
    limits:
      '公開範囲の確認に使う一覧の値も照合する。同一時刻の割り込みは2回まで。実DBの競合は共通テストで検査する。',
  },
  histories: edits.flatMap((changes) =>
    [false, true].flatMap((refresh) =>
      ['edit', 'delete'].map((action) => ({ changes, refresh, action })),
    ),
  ),
  label: ({ changes, refresh, action }) => [changes.join(','), refresh, action].join('/'),
  model: ({ changes, refresh, action }) => {
    if (!refresh && changes.length > 0)
      return expected('changed', changes.at(-1) ?? '初稿', changes.length);
    return action === 'edit'
      ? expected('edited', 'B', changes.length + 1)
      : expected('deleted', '', changes.length);
  },
  driver: async ({ changes, refresh, action }, observe) => {
    try {
      const id = 'comment';
      const repo = await posted(id, '初稿');
      const first = await repo.findById(id);
      const initial = await repo.versionOf('note');
      const comparisons = [
        initial,
        await (await posted('second', '初稿')).versionOf('note'),
        await (await posted(id, '別の内容')).versionOf('note'),
      ];
      const versions = new Set([initial]);
      for (const [baseVersion, body] of changes.entries()) {
        await repo.edit(id, { ...content(body), baseVersion });
        versions.add(await repo.versionOf('note'));
      }
      const baseVersion = refresh ? changes.length : 0;
      const result =
        action === 'edit'
          ? (await repo.edit(id, { ...content('B'), baseVersion }))?.kind
          : await repo.softDelete(id, at, baseVersion);
      const current = await repo.findById(id);
      versions.add(await repo.versionOf('note'));
      observe('確認', {
        result,
        body: current?.body,
        version: current?.version,
        lists: versions.size,
        newComment: first?.editedAt === null && first.deletedAt === null,
        distinct: new Set(comparisons).size === 3,
        repeat: result === 'deleted' ? await repo.softDelete(id, at, baseVersion) : null,
        createdAt: current?.createdAt?.toISOString(),
        editedAt: current?.editedAt?.toISOString() ?? null,
        deletedAt: current?.deletedAt?.toISOString() ?? null,
      });
    } catch (e) {
      observe('確認', String(e));
    }
  },
  check: (_, trace, expected) =>
    differs('確認', '操作の結果と残る本文と版', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '元の本文に戻っただけで削除を許す',
      history: { enumerated: 'A,初稿/false/delete' },
      law: '操作の結果と残る本文と版',
      corrupt: () => [
        {
          checkpoint: '確認',
          value: expected('deleted', '', 2),
        },
      ],
    },
  ],
});
