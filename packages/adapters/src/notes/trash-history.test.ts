import {
  addCoEditor,
  createNote,
  getDraft,
  getNote,
  listTrash,
  publishNote,
  removeCoEditor,
  restoreNote,
  trashNote,
  trashScope,
  updateNote,
} from '@knowledge/core';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { MemoryAttachmentRepository } from '../attachments/memory.js';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { MemoryUserRepository } from '../users/memory.js';
import { MemoryNoteRepository } from './memory.js';

const actions = [
  '確認',
  '移動',
  '復元',
  '別画面で移動',
  '別画面で復元',
  '同文保存',
  '追記',
  '共同編集者を追加',
  '共同編集者を解除',
  '時間を進める',
] as const;
type Action = (typeof actions)[number];
const examples: Action[][] = [
  ['別画面で移動', '別画面で復元', '移動', '確認', '移動'],
  ['移動', '確認', '復元', '別画面で移動', '復元', '確認', '復元'],
  ['同文保存', '移動', '確認', '移動', '移動', '別画面で復元', '移動'],
  ['共同編集者を追加', '移動', '確認', '共同編集者を解除', '移動'],
  ['追記', '確認', '時間を進める', '同文保存', '移動'],
];

async function checkHistory(history: Action[]) {
  const users = new MemoryUserRepository();
  const viewer = (handle: string) =>
    ({
      kind: 'session',
      role: 'member',
      userId: users.insert({ handle, displayName: handle }),
    }) as const;
  const owner = viewer('owner'),
    reader = viewer('reader');
  let now = new Date('2026-12-01T00:00:00Z');
  const deps = {
    users,
    notes: new MemoryNoteRepository(users),
    ids: uuidV7Ids,
    clock: { now: () => now },
    attachments: new MemoryAttachmentRepository([], users.storageCleanups, users),
    secrets: { scan: async () => ({ findings: [], complete: true }) },
    markdown: {
      render: async (body: string) => ({
        html: body,
        excerpt: body,
        links: [],
        headings: [],
        linkContexts: new Map(),
        mentions: [],
      }),
    },
  };
  const created = await createNote(
    deps,
    owner,
    { title: '資料', body: '初稿', tags: [], emoji: null, visibility: 'public' },
    null,
  );
  if (created.kind !== 'created') throw new Error(created.kind);
  const { id } = created.draft;
  const published = await publishNote(deps, owner, id, 0, {
    visibility: 'public',
    publishedRevision: null,
    readers: [],
  });
  if (published.kind !== 'published') throw new Error(published.kind);
  // 最初の画面は確認したときの応答を保持し、別画面は操作の直前に読み直す。
  let seen = published.draft;
  let seenTrash: number | undefined;
  const draft = () => getDraft(deps, owner, id);
  const trash = async () => (await listTrash(deps, owner))[0]?.note.trashGeneration;
  // モデルはAPIの確認値を使わず、受理した操作だけから状態を進める。
  let body = '初稿',
    saves = 0,
    moves = 0,
    editor = false,
    hidden = false;
  const snapshot = () => ({ saves, moves, editor });
  let checked = snapshot(),
    checkedTrash: number | undefined;
  for (const action of history) {
    switch (action) {
      case '確認':
        if (hidden) {
          checkedTrash = moves;
          seenTrash = await trash();
        } else {
          checked = snapshot();
          const current = await draft();
          if (!current) throw new Error(action);
          seen = current;
        }
        break;
      case '別画面で移動':
      case '移動': {
        const other = action === '別画面で移動';
        const source = other ? await draft() : seen;
        if (!source) break;
        const valid =
          other ||
          (checked.moves === moves && checked.saves === saves && checked.editor === editor);
        const result = await trashNote(
          deps,
          owner,
          id,
          source,
          (scope) => scope === trashScope(source),
        );
        expect(result.kind).toBe(hidden ? 'not_found' : valid ? 'trashed' : 'conflict');
        if (!hidden && valid) {
          hidden = true;
          moves++;
        }
        break;
      }
      case '復元':
      case '別画面で復元': {
        const other = action === '別画面で復元';
        const source = other ? await trash() : seenTrash;
        if (source === undefined) break;
        const valid = other || checkedTrash === moves;
        expect((await restoreNote(deps, owner, id, source)).kind).toBe(
          valid ? 'restored' : 'trash_changed',
        );
        if (valid) hidden = false;
        break;
      }
      case '同文保存':
      case '追記': {
        if (hidden) break;
        if (action === '追記') body += '追記';
        expect((await updateNote(deps, owner, id, saves, { body })).kind).toBe('updated');
        saves++;
        break;
      }
      case '共同編集者を追加':
      case '共同編集者を解除': {
        if (hidden) break;
        editor = action === '共同編集者を追加';
        const change = editor ? addCoEditor : removeCoEditor;
        expect((await change(deps, owner, id, 'reader')).kind).toBe('updated');
        break;
      }
      case '時間を進める':
        now = new Date(now.getTime() + 1);
        break;
    }
    const current = await draft();
    expect(current?.body).toBe(hidden ? undefined : body);
    expect(current?.version).toBe(hidden ? undefined : saves);
    expect(current?.trashGeneration).toBe(hidden ? undefined : moves);
    expect(await trash()).toBe(hidden ? moves : undefined);
    expect((await getNote(deps, reader, id))?.body).toBe(hidden ? undefined : '初稿');
    expect((await getDraft(deps, reader, id))?.body).toBe(!hidden && editor ? body : undefined);
  }
}
it('同じ時刻や同じ本文でも、確認と再送のたびに下書き・読者・共同編集者・ゴミ箱の状態が一致する', async () => {
  const extended = process.env.EXTENDED_SESSION_TEST === '1';
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom(...actions), {
        minLength: 1,
        maxLength: extended ? 96 : 24,
        size: 'max',
      }),
      checkHistory,
    ),
    {
      seed: Number(process.env.TRASH_HISTORY_SEED ?? 20261231),
      numRuns: extended ? 300 : 80,
      examples: examples.map((history) => [history]),
    },
  );
});
