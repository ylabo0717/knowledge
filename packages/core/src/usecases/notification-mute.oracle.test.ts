import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Viewer } from '../domain/note.js';
import { wantsPublished } from '../domain/notification.js';
import { tagOf } from '../domain/tag.js';
import { isMuted, listFollows, mutedOf, muteNote, mutesNote } from './follows.js';
import { memorySettingGroup } from './memory-setting-group.js';
import { memorySiteSettings } from './memory-site-settings.js';
import {
  countUnseenNotifications,
  listNotifications,
  type NotificationListDeps,
} from './notification-list.js';
import { type SendNotificationDeps, sendNotifications } from './notifications.js';

const at = new Date('2026-12-22T00:00:00Z');
const author = (id: string) => ({ id, handle: id, displayName: id, disabled: false });
const note = { id: 'n-1', owner: author('user-1'), tags: ['設計', 'C++'] };
const groups = ['なし', '別の対象', '一致', '先頭で一致', '末尾で一致'] as const;
type Group = (typeof groups)[number];
const histories: { person: Group; tag: Group; article: Group; own: boolean }[] = [];
for (const person of groups) {
  for (const tag of groups) {
    for (const article of groups) {
      for (const own of [true, false]) histories.push({ person, tag, article, own });
    }
  }
}

// 先頭の項目だけを見る誤りや、ID の前方一致も検出する。
function entries(group: Group, other: string, matching: string) {
  return {
    なし: [],
    別の対象: [other],
    一致: [matching],
    先頭で一致: [matching, other],
    末尾で一致: [other, matching],
  }[group];
}

oracleProperty({
  id: 'notification-mute',
  owns: ['src/usecases/follows.ts#mutedOf', 'src/usecases/follows.ts#isMuted'],
  law: {
    statement:
      '他人のノートは書いた人、タグ、ノートのいずれかをミュートすると新着から除く。自分のノートはこの判定では隠さない。',
    authority:
      'follows.ts の isMuted のコメントと follow-news.test.ts のタグの表記とノートのミュートの例',
    limits:
      '新着のミュート判定だけ。本人への直接通知は own-note-mute で確かめる。ミュートを登録できるかは含めない。',
  },
  histories,
  label: ({ person, tag, article, own }) =>
    `${own ? '本人' : '他人'}・人${person}・タグ${tag}・ノート${article}`,
  model: ({ person, tag, article, own }) =>
    !own && [person, tag, article].some((group) => group !== 'なし' && group !== '別の対象'),
  driver: ({ person, tag, article, own }, observe) => {
    let result: unknown;
    try {
      const muted = mutedOf({
        authors: [],
        tags: [],
        mutedAuthors: entries(person, 'user-10', 'user-1').map((id) => ({
          author: author(id),
          at,
        })),
        mutedTags: entries(tag, 'C#', 'c++').map((name) => ({ ...tagOf(name), at })),
        mutedNotes: entries(article, 'n-10', 'n-1').map((noteId) => ({ noteId, at })),
      });
      result = isMuted(note, { userId: own ? 'user-1' : 'user-2' }, muted);
    } catch (error) {
      result = { threw: String(error) };
    }
    observe('ミュート', result);
  },
  check: (_, trace, expected) =>
    differs('ミュート', '新着から除く', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '表記が違うタグのミュートを見落とす',
      history: { enumerated: '他人・人なし・タグ一致・ノートなし' },
      law: '新着から除く',
      corrupt: () => [{ checkpoint: 'ミュート', value: false }],
    },
  ],
});

const choices = ['all', 'following', 'off'] as const;
oracleProperty({
  id: 'published-mail',
  owns: ['src/domain/notification.ts#wantsPublished'],
  law: {
    statement:
      '新着メールではミュートを優先し、フォロー中だけを選んだ人にはフォローに当たるときだけ送る',
    authority: 'notifications.test.ts の「初めて公開したノートの知らせ」',
    limits: '初めて公開したノートのメールの受け取り設定。宛先や本文の決定は含めない。',
  },
  histories: choices.flatMap((choice) =>
    [false, true].flatMap((follows) => [false, true].map((mutes) => ({ choice, follows, mutes }))),
  ),
  label: ({ choice, follows, mutes }) => `${choice}・フォロー${follows}・ミュート${mutes}`,
  model: ({ choice, follows, mutes }) => {
    if (mutes) return false;
    return { all: true, following: follows, off: false }[choice];
  },
  driver: ({ choice, follows, mutes }, observe) => {
    let result: unknown;
    try {
      result = wantsPublished(choice, { follows, mutes });
    } catch (error) {
      result = { threw: String(error) };
    }
    observe('受け取り', result);
  },
  check: (_, trace, expected) =>
    differs('受け取り', '新着メール', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'フォローがあればミュート中も送る',
      history: { enumerated: 'following・フォローtrue・ミュートtrue' },
      law: '新着メール',
      corrupt: () => [{ checkpoint: '受け取り', value: true }],
    },
  ],
});

/* ---------- ミュートしたノートの持ち主が替わる ---------- */

const ME = '自分';
const OTHER = 'ほかの人';
const me: Viewer = { kind: 'session', userId: ME, role: 'member' };
const STEPS = ['ミュートする', 'ミュートをやめる', '引き継ぐ', '手放す'] as const;
type Step = (typeof STEPS)[number];
const DEPTH = 4;
/** DEPTH 手までの、すべての並び */
const transfers: Step[][] = [[]];
for (let i = 0; i < transfers.length; i++) {
  const steps = transfers[i] ?? [];
  if (steps.length < DEPTH) transfers.push(...STEPS.map((step) => [...steps, step]));
}

/** 並びのとおりに動かしたあと、どちらのノートにも付いたコメントの通知が、どこに出るか */
async function play(steps: readonly Step[], otherMuted: boolean) {
  const owners = new Map([
    ['n-1', OTHER],
    // ずっとほかの人のノート。otherMuted なら、はじめからミュートしている
    ['n-2', OTHER],
  ]);
  const rows = new Map(otherMuted ? [['n-2', at]] : []);
  const summaryOf = (id: string) => ({
    id,
    title: id,
    visibility: 'public',
    readerIds: [],
    coEditorIds: [],
    deletedAt: null,
    owner: author(owners.get(id) ?? ''),
    tags: [],
  });
  const arrived = [...owners.keys()].map((noteId) => ({
    id: `通知 ${noteId}`,
    kind: 'comment',
    noteId,
    commentId: `c-${noteId}`,
    recipientId: ME,
    actorId: OTHER,
    linkedNoteIds: null,
    suggestionId: null,
    createdAt: at,
    read: false,
  }));
  // 引き継ぐ前に作られ、まだ送っていない、新しいノートのメール
  const queued = [
    ...arrived,
    ...arrived.map((n) => ({ ...n, id: `公開 ${n.noteId}`, kind: 'published' })),
  ];
  const waiting = queued.map(({ id }) => id);
  const mails: string[] = [];
  const commentOf = (id: string) => ({
    id,
    noteId: id.slice('c-'.length),
    author: author(OTHER),
    authorType: 'human',
    body: '読みました',
    quote: null,
    mentionedUserIds: [],
    deletedAt: null,
  });
  const deps = {
    follows: {
      add: async (_: string, { noteId }: { noteId: string }) => void rows.set(noteId, at),
      remove: async (_: string, { noteId }: { noteId: string }) => void rows.delete(noteId),
      mutesNote: async (_: string, noteId: string) => rows.has(noteId),
      list: async () => ({
        tags: [],
        mutedTags: [],
        authors: [],
        mutedAuthors: [],
        mutedNotes: [...rows].map(([noteId, when]) => ({ noteId, at: when })),
      }),
    },
    notes: {
      findById: async (id: string) => summaryOf(id),
      findSummaries: async (ids: string[]) =>
        ids.filter((id) => owners.has(id)).map((id) => summaryOf(id)),
      findLinkPreviews: async (ids: string[]) =>
        ids.map((id) => ({ note: summaryOf(id), excerpt: '書き出し' })),
      findOwnedIds: async (ids: string[], ownerId: string) => {
        if (ids.length === 0) throw new Error('ミュートがないのに、持ち主を引いた');
        return ids.filter((id) => owners.get(id) === ownerId);
      },
      countTags: async () => [],
    },
    comments: {
      findById: async (id: string) => commentOf(id),
      findHeads: async (ids: string[]) => ids.map(commentOf),
    },
    suggestions: { findStatuses: async () => [] },
    users: {
      findById: async (id: string) => ({
        ...author(id),
        email: `${id}@example.com`,
        locale: 'ja',
        notificationMails: { comment: true, published: 'all' },
      }),
    },
    feed: { list: async () => ({ items: [], next: null }) },
    siteSettings: memorySiteSettings(),
    settingGroups: memorySettingGroup('mailTemplates', null).settingGroups,
    notifications: {
      list: async (_: string, { mutedNoteIds }: { mutedNoteIds: string[] }) => ({
        items: arrived.filter(({ noteId }) => !mutedNoteIds.includes(noteId)),
        next: null,
      }),
      expirePending: async () => 0,
      listPending: async () => waiting.map((id) => ({ id })),
      findPending: async (id: string) => queued.find((n) => n.id === id) ?? null,
      finish: async ([id]: string[], outcome: string) => {
        waiting.splice(waiting.indexOf(id ?? ''), 1);
        if (outcome === 'sent') mails.push(id ?? '');
      },
    },
    mailer: { send: async () => {} },
    clock: { now: () => at },
    webOrigin: 'https://knowledge.example.com',
  } as unknown as NotificationListDeps & SendNotificationDeps;
  for (const step of steps) {
    if (step === '引き継ぐ') owners.set('n-1', ME);
    else if (step === '手放す') owners.set('n-1', OTHER);
    else await muteNote(deps, me, 'n-1', step === 'ミュートする');
  }
  const { items } = await listNotifications(deps, me, { limit: 20 });
  const count = await countUnseenNotifications(deps, me);
  await sendNotifications(deps);
  return {
    一覧: items.map(({ id }) => id),
    件数: [count.unseen, count.unread],
    メール: mails,
    ミュート中: {
      'n-1': await mutesNote(deps, ME, 'n-1'),
      'n-2': await mutesNote(deps, ME, 'n-2'),
    },
    ミュートの一覧: (await listFollows(deps, me)).mutedNotes.map(
      ({ note, at: when }) => `${note.id} ${when?.toISOString()}`,
    ),
  };
}

oracleProperty({
  id: 'own-note-mute',
  owns: [
    'src/usecases/follows.ts#notOwn',
    'src/usecases/follows.ts#mutedNotesOf',
    'src/usecases/follows.ts#mutesNote',
    'src/usecases/follows.ts#muteNote',
    'src/usecases/follows.ts#listFollows',
    'src/usecases/notification-list.ts#listNotifications',
    'src/usecases/notification-list.ts#countUnseenNotifications',
    'src/usecases/notifications.ts#sendNotifications',
  ],
  law: {
    statement:
      '自分のノートについての通知は、いつミュートしたかによらず、そのノートのミュートでは除かれない（一覧・件数・メール）。ただし、引き継ぐ前に作られた「新しいノート」のメールは、自分のノートになっていれば送らない。ミュートしているとも見せない。持ち主でなくなれば、やめていないミュートがまた効く。',
    authority: 'issue #697 の完了条件と、CANNOT_MUTE（自分のノートはミュートできない）',
    limits: `ノート 2 件と、コメントの通知。ミュートと持ち主の交代を ${DEPTH} 手まで。ページの区切りの前に除くことは、接続口の共通テストで確かめる。`,
  },
  histories: [true, false].flatMap((otherMuted) =>
    transfers.map((steps) => ({ steps, otherMuted })),
  ),
  label: ({ steps, otherMuted }) =>
    (steps.join('→') || '何もしない') + (otherMuted ? '' : '（ほかのミュートなし）'),
  model: ({ steps, otherMuted }) => {
    let owned = false;
    let muted = false;
    for (const step of steps) {
      if (step === '引き継ぐ') owned = true;
      else if (step === '手放す') owned = false;
      else if (step === 'ミュートをやめる') muted = false;
      else if (!owned) muted = true;
    }
    const hidden = muted && !owned;
    const mutes = [...(hidden ? ['n-1'] : []), ...(otherMuted ? ['n-2'] : [])];
    const shown = ['n-1', 'n-2'].filter((id) => !mutes.includes(id)).map((id) => `通知 ${id}`);
    return {
      一覧: shown,
      件数: [shown.length, shown.length],
      メール: [
        ...shown,
        ...shown
          .filter((id) => !(owned && id.endsWith('n-1')))
          .map((id) => id.replace('通知', '公開')),
      ],
      ミュート中: { 'n-1': hidden, 'n-2': otherMuted },
      ミュートの一覧: mutes.map((id) => `${id} ${at.toISOString()}`),
    };
  },
  driver: async ({ steps, otherMuted }, observe) => {
    const seen = await play(steps, otherMuted).catch((error: unknown) => ({
      threw: String(error),
    }));
    observe(
      '引き継いだあと',
      'threw' in seen ? seen : { ...seen, ミュートの一覧: seen.ミュートの一覧.toSorted() },
    );
  },
  check: (_, trace, expected) =>
    differs('引き継いだあと', '自分のノートの通知', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読者のときのミュートで、引き継いだノートの通知を除く',
      history: { enumerated: 'ミュートする→引き継ぐ' },
      law: '自分のノートの通知',
      corrupt: (trace) =>
        trace.map((seen) => ({
          ...seen,
          value: { ...(seen.value as object), 一覧: [], 件数: [0, 0], メール: [] },
        })),
    },
  ],
});
