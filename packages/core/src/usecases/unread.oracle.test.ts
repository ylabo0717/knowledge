import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteIdsQuery } from '../ports/index.js';
import { countUnread, markAllRead, type UnreadDeps, undoReadAll } from './unread.js';

/** 利用者 me が使い始めた時刻 */
const STARTED = 10;
const viewer = { kind: 'session', userId: 'me', role: 'member' } as const;

/** 初めからあるノート。time は最後に公開したか、読める人を増やした時刻。hidden は、まだ me が読めないもの */
const first: { id: string; owner: string; time: number; ai: boolean; hidden?: boolean }[] = [
  { id: '前から', owner: 'you', time: STARTED - 1, ai: false },
  { id: '同時', owner: 'you', time: STARTED, ai: false },
  { id: 'あと', owner: 'you', time: STARTED + 1, ai: false },
  { id: 'AI', owner: 'you', time: STARTED + 1, ai: true },
  { id: '自分', owner: 'me', time: STARTED + 1, ai: false },
  { id: 'ミュート', owner: 'muted', time: STARTED + 1, ai: false },
  { id: '限定', owner: 'you', time: STARTED - 1, ai: false, hidden: true },
];

/**
 * 画面とほかの人がすること。「まとめて」は、いちばんあとに開いた一覧で「すべて既読にする」を押すことで、
 * 「届かない」は、そのとき応答だけが届かず、同じ ID で送り直すこと。まとめて既読にするか戻したあと、画面は一覧を開き直す
 */
const steps = [
  '開く',
  'まとめて',
  '届かない',
  '戻す',
  '「あと」を読む',
  '新しく公開',
  '「前から」を更新',
  '「限定」を見せる',
] as const;
type Step = (typeof steps)[number];

const runs = (length: number): Step[][] =>
  length === 0
    ? [[]]
    : [
        ...runs(length - 1),
        ...runs(length - 1)
          .filter((run) => run.length === length - 1)
          .flatMap((run) => steps.map((step) => [...run, step])),
      ];

interface History {
  hideAi: boolean;
  run: Step[];
}
const histories = [false, true].flatMap((hideAi) =>
  runs(4).map((run): History => ({ hideAi, run })),
);

/** SQL の代わりに、接続口の決まりのとおりに答える保存先 */
function store() {
  const notes = first.map((note) => ({ ...note }));
  const reads = new Map<string, string | null>();
  const listIds = async (q: NoteIdsQuery) =>
    notes
      .filter(
        ({ id, owner, time, ai, hidden }) =>
          !hidden &&
          q.unread !== undefined &&
          owner !== q.readableBy &&
          !q.unread.readNoteIds.includes(id) &&
          time >= q.unread.since.getTime() &&
          !q.muted?.authorIds.includes(owner) &&
          !(q.excludeAiGenerated && ai) &&
          (q.sharedUntil === undefined || time <= q.sharedUntil.getTime()),
      )
      .toSorted((a, b) => b.time - a.time)
      .slice(0, q.limit)
      .map(({ id }) => id);
  const deps = {
    notes: { listIds },
    users: { startedAt: async () => new Date(STARTED) },
    follows: {
      list: async () => ({
        mutedTags: [],
        mutedAuthors: [{ author: { id: 'muted' } }],
        mutedNotes: [],
      }),
    } as unknown as UnreadDeps['follows'],
    views: {
      readNoteIds: async () => [...reads.keys()],
      markAllRead: async (_: string, ids: string[], batch: string) => {
        for (const id of ids) if (!reads.has(id)) reads.set(id, batch);
        return [...reads.values()].filter((kept) => kept === batch).length;
      },
      undoReadAll: async (_: string, batch: string) => {
        for (const [id, kept] of reads) if (kept === batch) reads.delete(id);
      },
    },
  } satisfies UnreadDeps;
  return { notes, reads, deps };
}

async function play({ hideAi, run }: History) {
  const { notes, reads, deps } = store();
  const scope = { excludeAiGenerated: hideAi };
  let now = STARTED + 1;
  let batch = 0;
  /** 一覧を開いた時刻。何も並んでいなければ、ボタンが出ない */
  let openedAt: number | undefined;
  const list = async () => {
    const counted = await countUnread(deps, viewer, scope);
    // 「未読」の一覧（GET /notes）と同じ絞り込み
    const unread = notes.filter(
      ({ id, owner, time, ai, hidden }) =>
        !hidden && owner === 'you' && !reads.has(id) && time >= STARTED && !(hideAi && ai),
    );
    openedAt = unread.length === 0 ? undefined : now;
    return { counted, unread: unread.map(({ id }) => id).toSorted() };
  };
  const marked: number[] = [];
  for (const step of run) {
    if (step === '開く') await list();
    if (step === '新しく公開') {
      now += 1;
      notes.push({ id: `新しい${now}`, owner: 'you', time: now, ai: false });
    }
    if (step === '「前から」を更新') {
      now += 1;
      for (const note of notes) if (note.id === '前から') note.time = now;
    }
    if (step === '「限定」を見せる') {
      now += 1;
      for (const note of notes)
        if (note.id === '限定') Object.assign(note, { time: now, hidden: false });
    }
    if (step === '「あと」を読む') reads.set('あと', null);
    if ((step === 'まとめて' || step === '届かない') && openedAt !== undefined) {
      batch += 1;
      const input = { ...scope, batchId: `${batch}`, openedAt: new Date(openedAt) };
      if (step === '届かない') await markAllRead(deps, viewer, input);
      marked.push(await markAllRead(deps, viewer, input));
      await list();
    }
    if (step === '戻す' && batch > 0) {
      await undoReadAll(deps, viewer, `${batch}`);
      await list();
    }
  }
  return { marked, ...(await list()) };
}

/** 約束だけから出す答え。時刻は比べず、一覧を開いたときに何が並んでいたかを覚えておく */
function expected({ hideAi, run }: History) {
  const unread = new Set(hideAi ? ['同時', 'あと'] : ['同時', 'あと', 'AI']);
  let opened = new Set<string>();
  /** 一覧に 1 件でも並んでいて、ボタンが出ているか */
  let button = false;
  const open = () => {
    opened = new Set(unread);
    button = opened.size > 0;
  };
  let batch: Set<string> | null = null;
  const settled = new Set<string>();
  /** 既読にしてあれば、更新しても見せ直しても未読に戻らない。開いたあとに変わったものは、まだ見ていない */
  const appear = (id: string) => {
    if (!batch?.has(id) && !settled.has(id)) unread.add(id);
    opened.delete(id);
  };
  const marked: number[] = [];
  let published = STARTED + 1;
  for (const step of run) {
    if (step === '開く') open();
    if (step === '新しく公開') {
      published += 1;
      unread.add(`新しい${published}`);
    }
    if (step === '「前から」を更新') {
      published += 1;
      appear('前から');
    }
    if (step === '「限定」を見せる') {
      published += 1;
      appear('限定');
    }
    if (step === '「あと」を読む') {
      unread.delete('あと');
      batch?.delete('あと');
    }
    if ((step === 'まとめて' || step === '届かない') && button) {
      for (const id of batch ?? []) settled.add(id);
      batch = new Set([...opened].filter((id) => unread.has(id)));
      for (const id of batch) unread.delete(id);
      marked.push(batch.size);
      open();
    }
    if (step === '戻す' && batch !== null) {
      for (const id of batch) unread.add(id);
      batch = new Set();
      open();
    }
  }
  return { marked, counted: unread.size, unread: [...unread].toSorted() };
}

const LAW = '開いたときに並んでいた分だけを片付け、戻せる';
oracleProperty({
  id: 'unread',
  owns: [
    'src/usecases/unread.ts#countUnread',
    'src/usecases/unread.ts#markAllRead',
    'src/usecases/unread.ts#undoReadAll',
    'src/usecases/unread.ts#unreadFilter',
  ],
  law: {
    statement:
      'どんな順番でも、使い始める前に公開したきりのノートは未読に入らず、使い始めたあとに読めるようになった古いノートは入る。まとめて既読にするのは、いちばんあとに一覧を開いたときに並んでいたノートだけで、そのあとに公開・更新されたか、読めるようになったものは未読のまま残る。戻すとその分だけが未読に戻り、そのあとに読んだものは既読のまま残る。数は一覧の中身と合う。',
    authority: 'issue #540 の完了条件',
    limits:
      '4 手まで。SQL の絞り込みは共通テスト、100 件を超える未読と、ミュートしたタグ・ノートは API のテストで確かめる。',
  },
  histories,
  label: ({ hideAi, run }) => `${hideAi ? 'AI を除く ' : ''}${run.join('→') || '何もしない'}`,
  model: expected,
  driver: async (history, observe) => {
    try {
      observe('結果', await play(history));
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, want) => differs('結果', LAW, trace[0]?.value, want) ?? pass,
  calibrations: [
    {
      name: '開いたあとに公開されたノートまで既読にする',
      history: { enumerated: '開く→新しく公開→まとめて' },
      law: LAW,
      corrupt: () => [{ checkpoint: '結果', value: { marked: [4], counted: 0, unread: [] } }],
    },
  ],
});
