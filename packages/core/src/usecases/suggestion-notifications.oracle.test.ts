import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Viewer } from '../domain/note.js';
import type { Suggestion, SuggestionStatus } from '../domain/suggestion.js';
import { listNotifications, type NotificationListDeps } from './notification-list.js';
import { type NotifyDeps, notifySuggestion } from './notifications.js';

const OWNER = '持ち主';
const READER = '読者';
const at = new Date('2027-01-01T00:00:00Z');
const session = (userId: string): Viewer => ({ kind: 'session', userId, role: 'member' });
const person = (id: string) => ({ id, handle: id, displayName: id, disabled: false });

/** 提案に起きること。「配信」は、たまったイベントをジョブ処理が配る。同じイベントが 2 回届くこともある */
const decisions = {
  反映: 'applied',
  見送り: 'declined',
  対応済み: 'handled',
  取り下げ: 'withdrawn',
} as const satisfies Record<string, SuggestionStatus>;
type Decision = keyof typeof decisions;
const runs = (Object.keys(decisions) as Decision[]).flatMap((decision) => [
  [decision, '配信'] as const,
  ['配信', decision] as const,
  ['配信', decision, '配信'] as const,
  ['配信', '配信', decision, '配信', '配信'] as const,
]);
const sequences: readonly (readonly (Decision | '配信')[])[] = [
  [],
  ['配信'],
  ['配信', '配信'],
  ...runs,
];
/** 一覧を開く前に変わること。「先に持ち主が変わる」だけは、提案が決まる前に起きる */
const changes = [
  'なし',
  '読者が読めなくなる',
  '持ち主が変わる',
  '先に持ち主が変わる',
  'ゴミ箱',
] as const;
/** だれが出した提案か。書き手の AI の提案は、トークンの持ち主が書き手になる */
const senders = ['読者', '書き手の AI'] as const;

const histories = senders.flatMap((sender) =>
  changes.flatMap((change) => sequences.map((sequence) => ({ sender, change, sequence }))),
);
type History = (typeof histories)[number];

async function play({ sender, change, sequence }: History) {
  let status: SuggestionStatus = 'open';
  const current = () =>
    ({
      id: 's-1',
      noteId: 'n-1',
      origin:
        sender === '読者'
          ? { kind: 'reader', userId: READER, displayName: READER, revision: 1 }
          : { kind: 'token', userId: OWNER, tokenId: 't-1', tokenName: 'AI', baseVersion: 1 },
      status,
      closedBy: status === 'open' ? null : status === 'withdrawn' ? READER : '共同編集者',
    }) as unknown as Suggestion;
  let ownerId = OWNER;
  let trashed = false;
  let readable = [OWNER, READER];
  type Added = Parameters<NotifyDeps['notifications']['add']>[0];
  const rows: (Added[number] & { read: boolean })[] = [];
  const deps = {
    notes: {
      findDraftHead: async () => ({
        id: 'n-1',
        title: '手順',
        ownerId,
        coEditors: [],
        deletedAt: trashed ? at : null,
      }),
      findSummaries: async (_: string[], userId: string) =>
        !trashed && readable.includes(userId)
          ? [{ id: 'n-1', title: '手順', owner: person(ownerId) }]
          : [],
    },
    suggestions: { find: async () => current(), findStatuses: async () => [current()] },
    comments: { findHeads: async () => [] },
    users: { findById: async (id: string) => person(id) },
    follows: {
      list: async () => ({
        tags: [],
        mutedTags: [],
        authors: [],
        mutedAuthors: [],
        mutedNotes: [],
      }),
    },
    feed: { list: async () => ({ items: [], next: null }) },
    notifications: {
      add: async (added: Added) => {
        // 接続口の約束のとおり、同じ鍵の通知は 1 つだけ残す
        for (const n of added) {
          if (!rows.some(({ key }) => key === n.key)) rows.push({ ...n, read: false });
        }
      },
      markKeyRead: async (key: string) => {
        for (const row of rows) if (row.key === key) row.read = true;
      },
      list: async (userId: string) => ({
        items: rows
          .filter(({ recipientId }) => recipientId === userId)
          .map((n) => ({ ...n, createdAt: n.at })),
        next: null,
      }),
    },
    ids: { newId: () => `i-${rows.length + 1}` },
    clock: { now: () => at },
  } as unknown as NotificationListDeps & Parameters<typeof notifySuggestion>[0];

  for (const step of sequence) {
    if (step === '配信') await notifySuggestion(deps, 'n-1', 's-1');
    else {
      if (change === '先に持ち主が変わる') ownerId = '新しい持ち主';
      status = decisions[step];
    }
  }
  if (change === '読者が読めなくなる') readable = [OWNER];
  if (change === '持ち主が変わる' || change === '先に持ち主が変わる') ownerId = '新しい持ち主';
  if (change === 'ゴミ箱') trashed = true;
  const shown = async (userId: string) => {
    const { items } = await listNotifications(deps, session(userId), { limit: 20 });
    return items.map((item) => {
      if (item.kind === 'suggested') return `${item.actor.id}から届いた`;
      // だれが決めたかが応答に混ざっていれば、項目の名前で分かる
      if (item.kind === 'suggestion_decided') {
        return `${item.outcome}（${Object.keys(item).toSorted().join()}）`;
      }
      return item.kind;
    });
  };
  return {
    [OWNER]: await shown(OWNER),
    [READER]: await shown(READER),
    // 一覧に出ないまま未読で残る行は、ベルの数を数えるたびに読み直される
    持ち主の未読の行: rows.filter((n) => n.recipientId === OWNER && !n.read).length,
  };
}

const DECIDED_FIELDS = 'at,id,kind,note,outcome,read';

oracleProperty({
  id: 'suggestion-notifications',
  owns: [
    'src/usecases/notifications.ts#notifySuggestion',
    'src/usecases/notification-list.ts#present',
    'src/domain/notification.ts#suggestionKey',
  ],
  law: {
    statement:
      '読者の修正提案は、まだ決まっていない間だけ、届いたことをノートの持ち主に 1 件で見せる。書き手が決めたことは、送った人に結果だけを 1 件で見せ、だれが決めたかは見せない。取り下げた提案と、書き手の AI の提案は、だれにも知らせない。読めないノートと、もう自分のものでないノートに届いた知らせは見せない。閉じた提案が届いた通知は、未読のまま残さない。',
    authority: 'packages/contract の GET /notifications の説明',
    limits:
      '同じ鍵の通知を 1 つだけ残すことは、接続口の共通テストが確かめる。ここでは約束のとおりに動く偽物を使う',
  },
  histories,
  label: ({ sender, change, sequence }) =>
    `${sender}・${change}・${sequence.join('→') || '配る前'}`,
  model: ({ sender, change, sequence }) => {
    const place = sequence.findIndex((step) => step !== '配信');
    const decision = sequence[place];
    // 届いた知らせは、閉じたあとの配信で既読になる
    const arrived =
      sender === '読者' &&
      sequence[0] === '配信' &&
      (place === -1 || place === sequence.length - 1);
    const nobody = { [OWNER]: [], [READER]: [], 持ち主の未読の行: arrived ? 1 : 0 };
    if (sender !== '読者' || change === 'ゴミ箱') return nobody;
    if (decision === undefined || decision === '配信') {
      const told =
        sequence.length > 0 && change !== '持ち主が変わる' && change !== '先に持ち主が変わる';
      return { ...nobody, [OWNER]: told ? [`${READER}から届いた`] : [] };
    }
    const told = sequence.length > place + 1 && decision !== '取り下げ';
    return {
      ...nobody,
      [READER]:
        told && change !== '読者が読めなくなる'
          ? [`${decisions[decision]}（${DECIDED_FIELDS}）`]
          : [],
    };
  },
  driver: async (history, observe) => observe('一覧', await play(history).catch(String)),
  check: (_, trace, expected) =>
    differs('一覧', '知らせる相手と内容', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '決まったあとも、届いた知らせを残す',
      history: { enumerated: '読者・なし・配信→反映' },
      law: '知らせる相手と内容',
      corrupt: () => [
        {
          checkpoint: '一覧',
          value: { [OWNER]: [`${READER}から届いた`], [READER]: [], 持ち主の未読の行: 1 },
        },
      ],
    },
  ],
});
