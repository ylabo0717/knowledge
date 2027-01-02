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

/** 前の持ち主が、公開したあとにすること。「書いて消す」は、編集を始めたが内容は変わらない場面、「区切る」は、書いたまま 1 日置いて版になる場面 */
const ACTIONS = ['人が書く', '人が書いて消す', 'AI が書く', '公開', '区切る'] as const;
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
/** 見せていない版ができたあとに、人の版を公開したところ。続けてトークンが書くと、移る版は、トークンの前の版より下にだけある */
const MOVED_BELOW = ['AI が書く', '人が書く', '公開'] as const;
const histories: History[] = HEIRS.flatMap((heir) =>
  [
    ...sequences(LONGEST),
    ...sequences(LONGEST - 1)
      .filter(({ length }) => length > LONGEST - MOVED_BELOW.length)
      .map((rest) => [...MOVED_BELOW, ...rest]),
  ].map((actions) => ({ heir, actions })),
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
    } else if (action === '人が書いて消す') {
      const body = (await getDraft(all, owner, id))?.body ?? '';
      await edit(owner, `${body}。`);
      await edit(owner, body);
    } else {
      written += 1;
      await edit(action === '人が書く' ? owner : agent, text(written));
    }
  }
  const before = { owner: await readable(owner, id), next: await readable(next, id) };
  const numbers = async () =>
    (await notes.listRevisions(id, 'all')).map((revision) => revision.number);
  const numbersBefore = await numbers();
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
  const remaining = await numbers();
  const moving = numbersBefore.filter((number) => !remaining.includes(number));
  // トークンの書き込みを戻せるかを決める値。引き継ぐ前後の番号を 1 つずつ比べて確かめる
  const misjudged = (await notes.listTokenWrites(next.userId, 't', null)).filter(
    ({ beforeMoved, revisionBefore, latestRevision }) =>
      beforeMoved !==
      moving.some((number) => number > (revisionBefore ?? 0) && number < latestRevision),
  );
  if (heir === '共同編集者') {
    now = new Date(now.getTime() + 86_400_000);
    await closeIdleSessions(all);
  }
  await edit(next, '続き');
  await release(next);
  return {
    leaked: after.filter((body) => !before.next.includes(body)),
    hidden: before.next.filter((body) => !after.includes(body)),
    lost: before.owner.filter((body) => ![...after, ...kept].includes(body)),
    starts,
    misjudged: misjudged.map(({ revisionBefore }) => revisionBefore),
    continued: (await getNote(all, admin, id))?.body ?? (await getNote(all, next, id))?.body,
  };
}

/** 引き継いだあとに見えるものの、正しい値から 1 か所だけが間違っているもの */
const wrong = (name: string, mistake: object) => ({
  name,
  history: { enumerated: '全員に公開・人が書く' },
  law: '未公開の文は渡らず、消えもしない',
  corrupt: () => [
    {
      checkpoint: '引き継いだあと',
      value: {
        ...{ leaked: [], hidden: [], lost: [], starts: text(0), misjudged: [], continued: '続き' },
        ...mistake,
      },
    },
  ],
});

oracleProperty({
  id: 'transfer-unpublished',
  owns: [
    'src/notes/memory.ts#MemoryNoteRepository.transferNotes',
    'src/notes/memory.ts#MemoryNoteRepository.leaveUnpublished',
    'src/notes/memory.ts#MemoryNoteRepository.listTokenWrites',
  ],
  law: {
    statement:
      '無効の人のノートを引き継いだ人に、それまで読めなかった文は見えず、それまで読めた文は引き継いだあとも読める。前の持ち主が読めた文はどれも消えず、引き継いだ人か前の持ち主が読める。引き継いだ人は続きを書いて公開でき、もとから共同編集者だった人（前の持ち主の書きかけが閉じるまで待つ）のほかは、すぐに書ける。トークンの書き込みの前の版からいちばん新しい版までのどれかが移っていれば、そして移っているときだけ、移ったと答える。',
    authority:
      '依頼者の決定（2027-01-02）。「引き継ぐと、元の持ち主が公開していない下書きまで新しい持ち主に見える」という点検の指摘に、「ノートの引き継ぎのところは直して」。引き継いだ人がノートを直せることは、引き継ぎを作ったときからの目的（transferUserNotes の説明「直せる人がいないままにしないため」）',
    limits:
      '書き手は持ち主とそのトークンだけ、本文だけを見る。タグ・添付・共同編集者・修正提案・レビューと PostgreSQL の実装は、共通テスト（contract.ts）で確かめる。',
  },
  histories,
  label: ({ heir, actions }) => `${heir}・${actions.join('→') || 'なし'}`,
  model: ({ heir, actions }) => {
    let [written, released] = [0, 0];
    for (const action of actions) {
      if (action === '公開') released = written;
      else if (action === '人が書く' || action === 'AI が書く') written += 1;
    }
    return {
      leaked: [],
      hidden: [],
      lost: [],
      starts: text(heir === '共同編集者' ? written : released),
      misjudged: [],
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
    wrong('書きかけの文が見える', { leaked: [text(1)], starts: text(1) }),
    wrong('前から読めた文が読めなくなる', { hidden: [text(0)] }),
    wrong('前の持ち主の書きかけが消える', { lost: [text(1)] }),
    wrong('トークンの前の版より下の版が移っただけで、戻せないと答える', { misjudged: [3] }),
    wrong('書きかけの閉じるのを待たされて、続きを公開できない', { continued: text(0) }),
  ],
});
