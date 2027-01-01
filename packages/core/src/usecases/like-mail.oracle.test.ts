import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { StoredComment } from '../domain/comment.js';
import type { Note, NoteOwner } from '../domain/note.js';
import type { PendingNotification, User } from '../ports/index.js';
import { memorySettingGroup } from './memory-setting-group.js';
import {
  LIKE_MAIL_WAIT_MS,
  notifyCommentLike,
  notifyLike,
  type SendNotificationDeps,
  sendNotifications,
} from './notifications.js';

/**
 * alice のノートとコメントに起こること。「回」と「送れない回」は、待つ時間の半分がたってからジョブ処理が動く。
 * 「送れない回」ではメールのサーバーが止まっている
 */
const steps = [
  'bob がノートに',
  'carol がノートに',
  'bob がコメントに',
  '読む',
  '回',
  '送れない回',
] as const;
type Step = (typeof steps)[number];

const DEPTH = 4;
const HALF = LIKE_MAIL_WAIT_MS / 2;
const grow = (histories: Step[][]) =>
  histories.flatMap((history) => steps.map((step) => [...history, step]));
const histories: Step[][] = [[]];
for (let depth = 0, last = histories; depth < DEPTH; depth++) {
  last = grow(last);
  histories.push(...last);
}
/** どの順番でも、最後に待つ時間より長くたって、残ったメールがすべて届くまで見る */
const settled = (history: Step[]): Step[] => [...history, '回', '回', '回'];

/** 届いたメール。run は何回目のジョブで届いたか */
type Sent = { run: number; target: 'ノート' | 'コメント'; count: number };
const likeOf = {
  'bob がノートに': { target: 'ノート', by: 'bob' },
  'carol がノートに': { target: 'ノート', by: 'carol' },
  'bob がコメントに': { target: 'コメント', by: 'bob' },
} as const;

/** 約束だけから出した、届くはずのメール。続けて付いたいいねは、残っているうちのいちばん古いものから待つ時間がたった回に届く */
function expected(history: Step[]): Sent[] {
  const told = new Set<Step>();
  const waiting = { ノート: [] as number[], コメント: [] as number[] };
  const sent: Sent[] = [];
  let now = 0;
  let run = 0;
  for (const step of settled(history)) {
    if (step === '読む') {
      waiting.ノート = [];
      waiting.コメント = [];
    } else if (step === '回' || step === '送れない回') {
      now += HALF;
      run++;
      if (step === '送れない回') continue;
      for (const target of ['ノート', 'コメント'] as const) {
        const [oldest] = waiting[target];
        if (oldest === undefined || now - oldest < LIKE_MAIL_WAIT_MS) continue;
        sent.push({ run, target, count: waiting[target].length });
        waiting[target] = [];
      }
    } else if (!told.has(step)) {
      told.add(step);
      waiting[likeOf[step].target].push(now);
    }
  }
  return sent;
}

const start = new Date('2027-01-01T00:00:00Z');
const person = (id: string): NoteOwner => ({ id, handle: id, displayName: id, disabled: false });
const note = {
  id: 'n-1',
  owner: person('alice'),
  published: true,
  title: '手順',
  visibility: 'public',
  readerIds: [],
  coEditorIds: [],
  deletedAt: null,
} as unknown as Note;
const comment = {
  id: 'c-1',
  noteId: 'n-1',
  author: person('alice'),
  body: '直しました',
  deletedAt: null,
} as unknown as StoredComment;

async function play(history: Step[]): Promise<Sent[]> {
  const rows: (PendingNotification & { key: string; done: boolean; postponed: number })[] = [];
  const pending = () => rows.filter((r) => !r.done);
  const sent: Sent[] = [];
  let now = start;
  let run = 0;
  let ids = 0;
  let down = false;
  let tries = 0;
  const deps = {
    notifications: {
      add: async (added: (PendingNotification & { key: string; at: Date })[]) => {
        for (const { at, ...n } of added) {
          if (rows.some((r) => r.key === n.key)) continue;
          rows.push({ ...n, createdAt: at, read: false, done: false, postponed: 0 });
        }
      },
      listPending: async (limit: number, likesUntil: Date) =>
        pending()
          .filter((r) => r.createdAt <= likesUntil)
          .toSorted((a, b) => a.postponed - b.postponed)
          .slice(0, limit),
      listPendingLikes: async (n: PendingNotification) =>
        pending()
          .filter((r) => !r.read && r.noteId === n.noteId && r.commentId === n.commentId)
          .map((r) => r.id),
      findPending: async (id: string) => pending().find((r) => r.id === id) ?? null,
      postpone: async (postponed: string[], at: Date) => {
        for (const row of rows) if (postponed.includes(row.id)) row.postponed = at.getTime();
      },
      expirePending: async () => 0,
      finish: async (finished: string[]) => {
        for (const row of rows) if (finished.includes(row.id)) row.done = true;
      },
    },
    notes: { findById: async () => note },
    comments: { findById: async () => comment },
    users: {
      findById: async (id: string) =>
        ({
          ...person(id),
          email: `${id}@example.com`,
          locale: 'ja',
          notificationMails: { like: true },
        }) as unknown as User,
    },
    follows: { mutesNote: async () => false },
    settingGroups: memorySettingGroup('mailTemplates', null).settingGroups,
    mailer: {
      send: async ({ subject }: { subject: string }) => {
        tries++;
        if (down) throw new Error('止まっている');
        const target = subject.includes('コメント') ? 'コメント' : 'ノート';
        sent.push({ run, target, count: Number(/ (\d+) 件/.exec(subject)?.[1] ?? 1) });
      },
    },
    ids: { newId: () => `nt-${++ids}` },
    clock: { now: () => now },
    webOrigin: 'https://knowledge.example.com',
  } as unknown as SendNotificationDeps & Parameters<typeof notifyLike>[0];
  for (const step of settled(history)) {
    if (step === '読む') {
      for (const row of rows) row.read = true;
    } else if (step === '回' || step === '送れない回') {
      now = new Date(now.getTime() + HALF);
      run++;
      down = step === '送れない回';
      tries = 0;
      await sendNotifications(deps);
      // ノートとコメントで 1 通ずつ。送れないときも、まとめた数だけ試さない
      if (tries > 2) throw new Error(`1 回に ${tries} 通を送ろうとした`);
    } else {
      const { target, by } = likeOf[step];
      await (target === 'ノート'
        ? notifyLike(deps, 'n-1', by)
        : notifyCommentLike(deps, 'c-1', by));
    }
  }
  return sent;
}

const inOrder = (sent: Sent[]) =>
  sent.map(({ run, target, count }) => `${run} 回目 ${target} ${count} 件`).toSorted();

oracleProperty({
  id: 'like-mail',
  owns: ['src/usecases/notifications.ts#sendNotifications'],
  law: {
    statement:
      '同じノートかコメントに続けて付いたいいねは、いちばん古いものから決めた時間がたった回に、件数を書いた 1 通で届く。読んだいいねは数えず、送れなければ次の回に 1 通で送り直す',
    authority: 'issue #553 の完了条件と、LIKE_MAIL_WAIT_MS のコメント',
    limits: `いいねのメールだけ。${steps.length} 種類の出来事を ${DEPTH} 手まで`,
  },
  histories,
  label: (history) => history.join(' → ') || '何も起こらない',
  model: (history) => inOrder(expected(history)),
  driver: async (history, observe) => {
    let mails: unknown;
    try {
      mails = inOrder(await play(history));
    } catch (error) {
      mails = { threw: String(error) };
    }
    observe('届いたメール', mails);
  },
  check: (_, trace, mails) =>
    differs('届いたメール', 'いいねのメール', trace[0]?.value, mails) ?? pass,
  calibrations: [
    {
      name: 'いいね 1 つにつき 1 通届く',
      history: { enumerated: 'bob がノートに → carol がノートに' },
      law: 'いいねのメール',
      corrupt: () => [
        { checkpoint: '届いたメール', value: ['2 回目 ノート 1 件', '2 回目 ノート 1 件'] },
      ],
    },
  ],
});
