import { describe, expect, it } from 'vitest';
import type { NoteSummary } from '../domain/note.js';
import type {
  Mail,
  ReadNote,
  User,
  WeeklyMailOutcome,
  WeeklyMailRepository,
} from '../ports/index.js';
import { MAIL_RUN_LIMIT_MS } from './mail-run.js';
import { memorySettingGroup } from './memory-setting-group.js';
import { memorySiteSettings } from './memory-site-settings.js';
import { sendWeeklyMails } from './weekly-mails.js';

/** 2026-12-21 は月曜。先週は 12 月 14 日（月）から 20 日（日） */
const monday = new Date('2026-12-21T09:00:00+09:00');
const lastWeek = { from: '2026-12-14', to: '2026-12-20' };

const user = (id: string, over: Partial<User> = {}): User => ({
  id,
  handle: id,
  displayName: id,
  email: `${id}@mail.example.com`,
  role: 'member',
  disabled: false,
  pending: false,
  editorMode: null,
  locale: null,
  notificationMails: {
    published: 'all',
    shared: true,
    invited: true,
    comment: true,
    reply: true,
    mention: true,
    like: true,
    link: true,
    weekly: true,
  },
  avatarId: null,
  profileConfirmed: true,
  siteGuideSeen: true,
  introduction: { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null },
  pickedNoteIds: [],
  ...over,
});

/** 先週読まれたノート。viewers は読んだ人 */
interface Read {
  noteId: string;
  ownerId: string;
  title: string;
  viewers: string[];
  trashed?: boolean;
}

function setup(reads: Read[]) {
  const users = new Map(
    [...new Set(reads.map((r) => r.ownerId))].map((id) => [id, user(id)] as const),
  );
  const sent: Mail[] = [];
  const records = new Map<string, { week: string; outcome: WeeklyMailOutcome; at: Date }>();
  const weeklyMails: WeeklyMailRepository = {
    list: async (week) =>
      [...records]
        .filter(([, r]) => r.week === week)
        .map(([recipientId, { outcome, at }]) => ({ recipientId, outcome, at })),
    record: async (week, recipientId, outcome, at) => {
      records.set(recipientId, { week, outcome, at });
    },
  };
  const s = {
    now: monday,
    reads,
    users,
    sent,
    records,
    /** 受け取らない宛先 */
    refuse: (_mail: Mail) => false,
  };
  const inWeek = (period: { from: string; to: string }) =>
    period.from === lastWeek.from && period.to === lastWeek.to ? s.reads : [];
  const deps = {
    views: {
      listReadNotes: async (period: { from: string; to: string }): Promise<ReadNote[]> =>
        inWeek(period).map(({ noteId, ownerId, viewers }) => ({
          noteId,
          ownerId,
          readers: viewers.length,
        })),
      periodTotals: async (noteIds: string[], period: { from: string; to: string }) => {
        const reads = inWeek(period).filter((r) => noteIds.includes(r.noteId));
        return {
          readers: new Set(reads.flatMap((r) => r.viewers)).size,
          aiReferences: 0,
          readersByNote: new Map(reads.map((r) => [r.noteId, r.viewers.length])),
        };
      },
    },
    notes: {
      findSummaries: async (ids: string[]) =>
        s.reads
          .filter((r) => ids.includes(r.noteId) && !r.trashed)
          .map((r) => ({ id: r.noteId, title: r.title }) as NoteSummary),
    },
    users: { findById: async (id: string) => users.get(id) ?? null },
    weeklyMails,
    settingGroups: memorySettingGroup('mailTemplates', null).settingGroups,
    mailer: {
      send: async (mail: Mail) => {
        if (s.refuse(mail)) throw new Error('受け取らない');
        sent.push(mail);
      },
    },
    siteSettings: memorySiteSettings(),
    clock: { now: () => s.now },
    webOrigin: 'https://knowledge.example.com',
  };
  return { ...s, deps, state: s, send: () => sendWeeklyMails(deps) };
}

const read = (noteId: string, viewers: string[], over: Partial<Read> = {}): Read => ({
  noteId,
  ownerId: 'alice',
  title: noteId,
  viewers,
  ...over,
});

describe('sendWeeklyMails', () => {
  it('先週読まれた人数と、読まれたノートを人数の多い順に、書いた本人へ送る。同じ人がいくつ読んでも 1 人', async () => {
    const s = setup([
      read('n-1', ['bob'], { title: '障害対応のまとめ' }),
      read('n-2', ['bob', 'carol', 'dave'], { title: 'デプロイの手順' }),
    ]);
    expect(await s.send()).toEqual({ sent: 1, skipped: 0, failed: [] });
    expect(s.sent).toEqual([
      {
        to: 'alice@mail.example.com',
        subject: '[Knowledge] 先週、あなたのノートは 3 人に読まれました',
        text: `先週（12月14日〜12月20日）、あなたのノートは 3 人に読まれました。

「デプロイの手順」 3 人
https://knowledge.example.com/notes/n-2?via=mail

「障害対応のまとめ」 1 人
https://knowledge.example.com/notes/n-1?via=mail

マイページを開く: https://knowledge.example.com/me?via=mail

-- 
このメールは送信専用です。
メール通知が不要な方は、こちらで設定を変更できます: https://knowledge.example.com/settings?via=mail#notification-mails
`,
      },
    ]);
  });

  it('題に改行があっても 1 行にする', async () => {
    const s = setup([read('n-1', ['bob'], { title: ' 手順\n\n期限が切れます ' })]);
    await s.send();
    expect(s.sent[0]?.text).toContain('\n「手順 期限が切れます」 1 人\n');
  });

  it('管理画面で文面を変えていれば、その文面で送る', async () => {
    const s = setup([read('n-1', ['bob'])]);
    const { settingGroups } = memorySettingGroup('mailTemplates', {
      weekly: { ja: { subject: '読んだ人: {{readers}}', text: '{{url}}' } },
    });
    await sendWeeklyMails({ ...s.deps, settingGroups });
    expect(s.sent).toMatchObject([
      { subject: '読んだ人: 1 人', text: 'https://knowledge.example.com/me?via=mail\n' },
    ]);
  });

  it('英語を選んだ人には英語で送り、1 人なら単数で書く', async () => {
    const s = setup([read('n-1', ['bob'], { title: '' })]);
    s.users.set('alice', user('alice', { locale: 'en' }));
    await s.send();
    expect(s.sent[0]?.subject).toBe('[Knowledge] 1 person read your notes last week');
    expect(s.sent[0]?.text).toBe(`1 person read your notes last week (Dec 14 – Dec 20).

“Untitled”: 1 person
https://knowledge.example.com/notes/n-1?via=mail

Open My page: https://knowledge.example.com/me?via=mail

-- 
This address can't receive replies.
Don't want these emails? Change your settings here: https://knowledge.example.com/settings?via=mail#notification-mails
`);
  });

  it('ノートは 5 件まで並べ、残りは件数だけを書く。人数は残りも合わせて数える', async () => {
    const s = setup(['1', '2', '3', '4', '5', '6', '7'].map((n) => read(`n-${n}`, [`v-${n}`])));
    await s.send();
    expect(s.sent[0]?.subject).toBe('[Knowledge] 先週、あなたのノートは 7 人に読まれました');
    expect(s.sent[0]?.text.match(/\/notes\//g)).toHaveLength(5);
    expect(s.sent[0]?.text).toContain('\nほか 2 件\n');
  });

  it('同じ週に何度動かしても、1 人に 1 通だけ', async () => {
    const s = setup([read('n-1', ['bob'])]);
    await s.send();
    expect(await s.send()).toEqual({ sent: 0, skipped: 0, failed: [] });
    expect(s.sent).toHaveLength(1);
  });

  it('次の週は、また送る', async () => {
    const s = setup([read('n-1', ['bob'])]);
    s.records.set('alice', { week: '2026-12-07', outcome: 'sent', at: new Date(0) });
    expect((await s.send()).sent).toBe(1);
  });

  it.each([
    ['日曜の終わり', '2026-12-20T23:59:59+09:00'],
    ['月曜の 9 時より前', '2026-12-21T08:59:59+09:00'],
    ['火曜になったあと', '2026-12-22T00:00:00+09:00'],
  ])('%sには送らない', async (_name, at) => {
    const s = setup([read('n-1', ['bob'])]);
    s.state.now = new Date(at);
    expect(await s.send()).toEqual({ sent: 0, skipped: 0, failed: [] });
    expect(s.records.size).toBe(0);
  });

  it('時間帯を変えたら、その時間帯の月曜の 9 時から送る', async () => {
    const s = setup([read('n-1', ['bob'])]);
    const deps = { ...s.deps, siteSettings: memorySiteSettings('America/New_York') };
    // どちらもニューヨークの時計で 8 時 59 分と 9 時
    s.state.now = new Date('2026-12-21T08:59:59-05:00');
    expect((await sendWeeklyMails(deps)).sent).toBe(0);
    s.state.now = new Date('2026-12-21T09:00:00-05:00');
    expect((await sendWeeklyMails(deps)).sent).toBe(1);
    expect([...s.records.values()]).toHaveLength(1);
  });

  it('月曜の終わりまでは送る', async () => {
    const s = setup([read('n-1', ['bob'])]);
    s.state.now = new Date('2026-12-21T23:59:59+09:00');
    expect((await s.send()).sent).toBe(1);
  });

  it('メールを止めている人と、無効な人には送らない', async () => {
    const s = setup([
      read('n-1', ['bob'], { ownerId: 'off' }),
      read('n-2', ['bob'], { ownerId: 'left' }),
    ]);
    const { notificationMails } = user('off');
    s.users.set('off', user('off', { notificationMails: { ...notificationMails, weekly: false } }));
    s.users.set('left', user('left', { disabled: true }));
    expect(await s.send()).toEqual({ sent: 0, skipped: 2, failed: [] });
    expect(await s.send()).toEqual({ sent: 0, skipped: 0, failed: [] });
  });

  it('ゴミ箱に移したノートは数えず、ほかに読まれたノートがなければ送らない', async () => {
    const s = setup([
      read('n-1', ['bob', 'carol'], { trashed: true }),
      read('n-2', ['bob']),
      read('n-3', ['bob'], { ownerId: 'erin', trashed: true }),
    ]);
    expect(await s.send()).toEqual({ sent: 1, skipped: 1, failed: [] });
    expect(s.sent[0]?.subject).toBe('[Knowledge] 先週、あなたのノートは 1 人に読まれました');
    expect(s.sent[0]?.text).not.toContain('n-1');
  });

  it('送れなかった人には、次の回に送り直す', async () => {
    const s = setup([read('n-1', ['bob'])]);
    s.state.refuse = () => true;
    expect((await s.send()).failed.map((f) => f.recipientId)).toEqual(['alice']);
    s.state.refuse = () => false;
    expect(await s.send()).toEqual({ sent: 1, skipped: 0, failed: [] });
  });

  it('止めるよう頼まれたら、送っている人を記録し終えて、残りを次の回に送る', async () => {
    const s = setup([
      read('n-1', ['bob'], { ownerId: 'alice' }),
      read('n-2', ['bob'], { ownerId: 'carol' }),
    ]);
    const stopping = { aborted: false };
    s.state.refuse = () => {
      stopping.aborted = true;
      return false;
    };
    const first = await sendWeeklyMails({ ...s.deps, stopping });
    expect(first).toEqual({ sent: 1, skipped: 0, failed: [] });
    expect(await s.send()).toEqual({ sent: 1, skipped: 0, failed: [] });
    expect(s.sent.map((m) => m.to)).toEqual(['alice@mail.example.com', 'carol@mail.example.com']);
  });

  it('メールのサーバーが黙っていて 1 通ごとに待たされても、ジョブの時間の上限より前にやめ、残りを次の回に送る', async () => {
    const owners = Array.from({ length: 100 }, (_, i) => `u-${String(i).padStart(3, '0')}`);
    const s = setup(owners.map((ownerId) => read(`n-${ownerId}`, ['bob'], { ownerId })));
    s.state.refuse = () => {
      s.state.now = new Date(s.state.now.getTime() + 30_000);
      return true;
    };
    expect((await s.send()).failed).toHaveLength(MAIL_RUN_LIMIT_MS / 30_000);
    s.state.refuse = () => false;
    expect((await s.send()).sent).toBe(100);
  });

  it('1 回に送るのは 100 人まで。送れない宛先が 100 人いても、次の回はほかの人に先に送る', async () => {
    const owners = Array.from({ length: 101 }, (_, i) => `u-${String(i).padStart(3, '0')}`);
    const s = setup(owners.map((ownerId) => read(`n-${ownerId}`, ['bob'], { ownerId })));
    s.state.refuse = (mail) => mail.to !== 'u-100@mail.example.com';
    expect((await s.send()).failed).toHaveLength(100);
    const second = await s.send();
    expect(second.sent).toBe(1);
    expect(second.failed).toHaveLength(99);
  });
});
