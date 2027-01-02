import {
  createNote,
  deleteUnusedAttachments,
  getDraft,
  getNote,
  getRevision,
  listRevisions,
  listTrash,
  publishNote,
  purgeNote,
  readAttachment,
  restoreNote,
  restoreRevision,
  trashNote,
  trashScope,
  updateNote,
  uploadAttachment,
  type Viewer,
} from '@knowledge/core';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { MemoryAttachmentRepository } from '../attachments/memory.js';
import { MemoryCommentRepository } from '../comments/memory.js';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { MemoryPeerReviewRepository } from '../peer-reviews/memory.js';
import { MemorySettingGroupRepository } from '../setting-groups/memory.js';
import { MemoryObjectStorage } from '../storage/memory.js';
import { MemorySuggestionRepository } from '../suggestions/memory.js';
import { wholeFile } from '../testing/whole-file.js';
import { MemoryUserRepository } from '../users/memory.js';
import { MemoryNoteRepository } from './memory.js';

const actions = [
  '添付',
  '外す',
  '公開',
  '初版に戻す',
  'ゴミ箱',
  '戻す',
  '完全削除',
  '翌日の整理',
  '別のノートへ',
] as const;
type Action = (typeof actions)[number];

// 下書きと各版は添付の有無だけで表す。公開中の版を古い版で上書きしても、前の版は残る。
interface Model {
  generation: number;
  state: '通常' | 'ゴミ箱' | '削除済み';
  draft: boolean;
  version: number;
  editing: boolean;
  revisions: boolean[];
  published: number | null;
}

async function setup() {
  const users = new MemoryUserRepository();
  const viewer = (handle: string) =>
    ({
      kind: 'session',
      role: 'member',
      userId: users.insert({ handle, displayName: handle }),
    }) as const;
  const owner = viewer('owner');
  const reader = viewer('reader');
  let now = new Date('2026-11-01T00:00:00Z');
  const notesRepository = new MemoryNoteRepository(users);
  const deps = {
    users,
    ids: uuidV7Ids,
    clock: { now: () => now },
    notes: notesRepository,
    comments: new MemoryCommentRepository(users),
    settingGroups: new MemorySettingGroupRepository(users),
    peerReviews: new MemoryPeerReviewRepository(
      users,
      notesRepository,
      new MemorySuggestionRepository(users, notesRepository),
    ),
    attachments: new MemoryAttachmentRepository([], users.storageCleanups, users),
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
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
  const text = '手順';
  const bytes = new TextEncoder().encode(text);
  const upload = await uploadAttachment(
    deps,
    owner,
    { filename: 'a.txt', bytes },
    () => 'a'.repeat(64),
    { image: 100, file: 100, total: null },
  );
  if (upload.kind !== 'uploaded') throw new Error(upload.kind);
  const file = upload.attachment.id;
  await deps.attachments.saveContent(file, { status: 'read', text, pdf: null }, now);
  const body = (attached: boolean) => (attached ? `[手順](/files/${file}/a.txt)` : '添付なし');

  async function create(attached: boolean) {
    const result = await createNote(
      deps,
      owner,
      { title: '資料', body: body(attached), tags: [], emoji: null, visibility: 'public' },
      null,
    );
    if (result.kind !== 'created') throw new Error(result.kind);
    const model: Model = {
      generation: 0,
      state: '通常',
      draft: attached,
      version: 0,
      editing: true,
      revisions: [],
      published: null,
    };
    return { id: result.draft.id, model };
  }
  const notes = [await create(true), await create(false)] as const;
  const advanceDay = () => {
    now = new Date(now.getTime() + 86_400_000);
  };

  async function check(exists: boolean) {
    const trash = await listTrash(deps, owner);
    expect(trash.map(({ note }) => note.id).toSorted()).toEqual(
      notes
        .filter(({ model }) => model.state === 'ゴミ箱')
        .map(({ id }) => id)
        .toSorted(),
    );
    let shared = false;
    for (const { id, model } of notes) {
      const visible = model.state === '通常';
      const draft = await getDraft(deps, owner, id);
      const revisions = await listRevisions(deps, owner, id);
      const note = await getNote(deps, reader, id);
      if (visible) {
        expect(draft).toMatchObject({
          body: body(model.draft),
          version: model.version,
          publishedRevision: model.published,
        });
        expect(revisions?.revisions).toHaveLength(model.revisions.length);
        for (const [index, attached] of model.revisions.entries()) {
          const saved = await getRevision(deps, owner, id, index + 1, null);
          expect(saved?.revision.body).toBe(body(attached));
        }
      } else {
        expect(draft).toBeNull();
        expect(revisions).toBeNull();
      }
      if (visible && model.published !== null) {
        const attached = model.revisions[model.published - 1] === true;
        expect(note).toMatchObject({ body: body(attached), revision: model.published });
        shared ||= attached;
      } else expect(note).toBeNull();
    }
    const read = async (viewer: Viewer) => {
      const found = await readAttachment(deps, viewer, file);
      return found && wholeFile(found.body);
    };
    expect(await read(owner)).toEqual(exists ? bytes : null);
    expect(await read(reader)).toEqual(shared ? bytes : null);
  }
  return { deps, owner, notes, body, advanceDay, check };
}

async function checkHistory(history: Action[]) {
  const { deps, owner, notes, body, advanceDay, check } = await setup();
  let selected: 0 | 1 = 0;
  let unused = false;
  let exists = true;

  await check(exists);
  for (const action of history) {
    const { id, model: m } = notes[selected];
    const live = m.state === '通常';
    switch (action) {
      case '別のノートへ':
        selected = selected === 0 ? 1 : 0;
        break;
      case '添付':
      case '外す': {
        const attach = action === '添付';
        if (attach && !exists) break;
        const result = await updateNote(deps, owner, id, m.version, { body: body(attach) });
        expect(result.kind).toBe(live ? 'updated' : 'not_found');
        if (live) {
          m.draft = attach;
          if (attach) unused = false;
          m.version++;
          m.editing = true;
        }
        break;
      }
      case '公開': {
        const published = m.published === null ? null : m.revisions[m.published - 1];
        const result = await publishNote(deps, owner, id, m.version, {
          visibility: 'public',
          publishedRevision: m.published,
          readers: [],
        });
        expect(result.kind).toBe(
          !live ? 'not_found' : published === m.draft ? 'unchanged' : 'published',
        );
        if (live && published !== m.draft) {
          if (m.editing) m.revisions.push(m.draft);
          m.editing = false;
          m.published = m.revisions.length;
        }
        break;
      }
      case '初版に戻す': {
        const original = m.revisions[0];
        const result = await restoreRevision(deps, owner, id, 1, m.version);
        if (!live || original === undefined) expect(result.kind).toBe('not_found');
        else if (original === m.draft) expect(result.kind).toBe('unchanged');
        else {
          expect(result.kind).toBe('restored');
          if (m.editing) m.revisions.push(m.draft);
          m.revisions.push(original);
          m.draft = original;
          m.version++;
          m.editing = false;
        }
        break;
      }
      case 'ゴミ箱':
        expect(
          (
            await trashNote(
              deps,
              owner,
              id,
              { version: m.version, publishedRevision: m.published },
              (scope) =>
                scope ===
                trashScope({
                  trashGeneration: m.generation,
                  visibility: 'public',
                  readers: [],
                  coEditors: [],
                }),
            )
          ).kind,
        ).toBe(live ? 'trashed' : 'not_found');
        if (live) {
          m.generation++;
          m.state = 'ゴミ箱';
        }
        break;
      case '戻す':
        expect((await restoreNote(deps, owner, id, m.generation)).kind).toBe(
          m.state === '削除済み' ? 'not_found' : 'restored',
        );
        if (m.state === 'ゴミ箱') m.state = '通常';
        break;
      case '完全削除':
        expect(await purgeNote(deps, owner, id, m.generation)).toBe(m.state === 'ゴミ箱');
        if (m.state === 'ゴミ箱') m.state = '削除済み';
        break;
      case '翌日の整理': {
        advanceDay();
        // 整理の間に使われたら、未使用期間を数え直す。ゴミ箱も過去の版も使用中に数える。
        const used = notes.some(
          ({ model }) =>
            model.state !== '削除済み' && (model.draft || model.revisions.includes(true)),
        );
        const remove = exists && unused && !used;
        expect(await deleteUnusedAttachments(deps)).toBe(remove ? 1 : 0);
        if (remove) exists = false;
        unused = !used;
        break;
      }
    }

    await check(exists);
  }
}

const examples: Action[][] = [
  ['外す', '翌日の整理', '添付', '外す', '翌日の整理', '翌日の整理'],
  ['公開', '外す', '公開', 'ゴミ箱', '翌日の整理', '翌日の整理', '戻す', '初版に戻す', '公開'],
  [
    '別のノートへ',
    '添付',
    '公開',
    '別のノートへ',
    'ゴミ箱',
    '完全削除',
    '翌日の整理',
    '翌日の整理',
  ],
  [
    '外す',
    '翌日の整理',
    '別のノートへ',
    '添付',
    '翌日の整理',
    'ゴミ箱',
    '完全削除',
    '翌日の整理',
    '翌日の整理',
  ],
];

it('生成した操作列の各段階で、下書き・版・ゴミ箱に残る添付の保持と読者への公開を照合する', async () => {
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
      seed: Number(process.env.ATTACHMENT_HISTORY_SEED ?? 20261230),
      numRuns: extended ? 300 : 80,
      examples: examples.map((history) => [history]),
    },
  );
});
