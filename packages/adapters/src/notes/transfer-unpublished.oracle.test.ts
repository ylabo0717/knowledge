import {
  closeIdleSessions,
  createNote,
  getDraft,
  getNote,
  getRevision,
  listRevisions,
  publishNote,
  transferUserNotes,
  updateNote,
  type Viewer,
} from '@knowledge/core';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { MemoryUserRepository } from '../users/memory.js';
import { MemoryNoteRepository } from './memory.js';

/** 前の持ち主が、公開したあとにすること。「区切る」は、書いたまま 1 日置いて版になる場面 */
const ACTIONS = ['人が書く', 'AI が書く', '公開', '区切る'] as const;
/** 引き継ぐ人と、そのノートとの関係 */
const HEIRS = ['全員に公開', '指定した読者', '共同編集者'] as const;
const LONGEST = 4;

type Action = (typeof ACTIONS)[number];
interface History {
  heir: (typeof HEIRS)[number];
  actions: readonly Action[];
}

/** 長さ LONGEST までの、することの並びすべて */
const sequences = (longest: number): Action[][] =>
  longest === 0
    ? [[]]
    : [[], ...ACTIONS.flatMap((action) => sequences(longest - 1).map((rest) => [action, ...rest]))];
const histories: History[] = HEIRS.flatMap((heir) =>
  sequences(LONGEST).map((actions) => ({ heir, actions })),
);

/** 書くたびに違う文にする。0 番は最初に公開した文 */
const text = (n: number) => `文${n}`;

/** 書いてから引き継ぎ、引き継いだ人と前の持ち主に見えるものを返す */
async function transferred({ heir, actions }: History) {
  const users = new MemoryUserRepository();
  const notes = new MemoryNoteRepository(users);
  let now = new Date('2027-01-02T00:00:00Z');
  const deps = {
    ...{ users, notes, ids: uuidV7Ids, clock: { now: () => now } },
    attachments: { findUploaded: async () => [] },
    secrets: { scan: async () => ({ findings: [], complete: true }) },
    markdown: {
      render: async (html: string) => ({
        ...{ html, excerpt: html, links: [], headings: [], mentions: [] },
        linkContexts: new Map(),
      }),
    },
  } as unknown as Parameters<typeof publishNote>[0] & { users: MemoryUserRepository };
  const all = { ...deps, notes };
  const person = (handle: string, role: 'member' | 'admin' = 'member') =>
    ({ kind: 'session', userId: users.insert({ handle, role }), role }) as const;
  const [owner, next, admin] = [person('owner'), person('next'), person('admin', 'admin')];
  const agent: Viewer = { ...owner, kind: 'token', tokenId: 't', scopes: ['notes:write'] };

  const created = await createNote(
    all,
    owner,
    { title: '題', tags: [], emoji: null, body: text(0), visibility: 'public' },
    null,
  );
  if (created.kind !== 'created') throw new Error(created.kind);
  const { id } = created.draft;
  await notes.changeAccess(id, () => ({
    kind: 'write',
    change: {
      visibility: heir === '指定した読者' ? 'restricted' : 'public',
      readerIds: heir === '指定した読者' ? [next.userId] : [],
      coEditorIds: heir === '共同編集者' ? [next.userId] : [],
      ...{ at: now, trash: null, share: null, events: [] },
    },
  }));

  /** その人がノートから読める文。下書き・公開中の版・版の履歴のどこからでも */
  const readable = async (viewer: Viewer, noteId: string) => {
    const history = await listRevisions(all, viewer, noteId);
    const revisions = await Promise.all(
      (history?.revisions ?? []).map(({ number }) =>
        getRevision(all, viewer, noteId, number, null),
      ),
    );
    return [
      (await getDraft(all, viewer, noteId))?.body,
      (await getNote(all, viewer, noteId))?.body,
      ...revisions.map((found) => found?.revision.body),
    ].filter((body) => body !== undefined);
  };
  const edit = async (viewer: Viewer, body: string) => {
    const draft = await notes.findDraft(id);
    return updateNote(all, viewer, id, draft?.version ?? -1, { body });
  };
  const release = async (viewer: Viewer) => {
    const draft = await notes.findDraft(id);
    if (draft === null) throw new Error('ノートがない');
    const { visibility, publishedRevision } = draft;
    const readers = draft.readers.map(({ handle }) => handle);
    return publishNote(all, viewer, id, draft.version, {
      visibility,
      readers,
      publishedRevision,
    });
  };

  await release(owner);
  let written = 0;
  for (const action of actions) {
    now = new Date(now.getTime() + 1000);
    if (action === '公開') await release(owner);
    else if (action === '区切る') {
      now = new Date(now.getTime() + 86_400_000);
      await closeIdleSessions(all);
    } else {
      written += 1;
      await edit(action === '人が書く' ? owner : agent, text(written));
    }
  }
  const before = { owner: await readable(owner, id), next: await readable(next, id) };
  await users.setDisabled(owner.userId, true, {
    ...{
      actorId: admin.userId,
      action: 'user.disabled',
      targetId: owner.userId,
      at: now,
      detail: null,
    },
  });
  const moved = await transferUserNotes(all, admin, owner.userId, 'next');
  if (moved.kind !== 'transferred' || moved.count !== 1) throw new Error(JSON.stringify(moved));

  const after = await readable(next, id);
  const { drafts } = await notes.listDrafts({ userId: owner.userId, state: 'all', limit: 5 });
  const kept = (await Promise.all(drafts.map((draft) => readable(owner, draft.id)))).flat();
  const starts = (await getDraft(all, next, id))?.body;
  if (heir === '共同編集者') {
    now = new Date(now.getTime() + 86_400_000);
    await closeIdleSessions(all);
  }
  await edit(next, '続き');
  await release(next);
  return {
    leaked: after.filter((body) => !before.next.includes(body)),
    lost: before.owner.filter((body) => ![...after, ...kept].includes(body)),
    starts,
    continued: (await getNote(all, admin, id))?.body ?? (await getNote(all, next, id))?.body,
  };
}

oracleProperty({
  id: 'transfer-unpublished',
  owns: [
    'src/notes/memory.ts#MemoryNoteRepository.transferNotes',
    'src/notes/memory.ts#MemoryNoteRepository.leaveUnpublished',
  ],
  law: {
    statement:
      '無効の人のノートを引き継いだ人に、それまで読めなかった文は見えない。前の持ち主が読めた文はどれも消えず、引き継いだ人か前の持ち主が読める。引き継いだ人は続きを書いて公開でき、もとから共同編集者だった人（前の持ち主の書きかけが閉じるまで待つ）のほかは、すぐに書ける。',
    authority:
      '2027-01-02 の依頼「ノートの引き継ぎのところは直して」、transferUserNotes のコメント',
    limits:
      '書き手は持ち主とそのトークンだけ、本文だけを見る。タグ・添付・共同編集者・修正提案・レビューと PostgreSQL の実装は、共通テスト（contract.ts）で確かめる。',
  },
  histories,
  label: ({ heir, actions }) => `${heir}・${actions.join('→') || 'なし'}`,
  model: ({ heir, actions }) => {
    let [written, released] = [0, 0];
    for (const action of actions) {
      if (action === '公開') released = written;
      else if (action !== '区切る') written += 1;
    }
    return {
      leaked: [],
      lost: [],
      starts: text(heir === '共同編集者' ? written : released),
      continued: '続き',
    };
  },
  driver: async (history, observe) => {
    observe('引き継いだあと', await transferred(history).catch(String));
  },
  check: (_, trace, expected) =>
    differs('引き継いだあと', '未公開の文は渡らず、消えもしない', trace[0]?.value, expected) ??
    pass,
  calibrations: [
    {
      name: '書きかけの文が見える',
      history: { enumerated: '全員に公開・人が書く' },
      law: '未公開の文は渡らず、消えもしない',
      corrupt: () => [
        {
          checkpoint: '引き継いだあと',
          value: { leaked: [text(1)], lost: [], starts: text(1), continued: '続き' },
        },
      ],
    },
  ],
});
