import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  createTaskChecks,
  TaskChanged,
  type TaskChecksState,
  type TaskDraft,
  TaskRefused,
} from './task-checks';

/** 一覧を読んだときの本文。同じ文のタスク、引用、番号付き、文の中の [ ]、CRLF を混ぜる */
const body = '- [ ] 掃除\r\n本文 [ ]\n- [ ] 掃除\n> 1. [ ] 表 [ ] を書く\n';
const lines = [1, 3, 4];
const shown = (done: readonly number[]) =>
  [
    `- [${done.includes(1) ? 'x' : ' '}] 掃除\r\n本文 [ ]\n`,
    `- [${done.includes(3) ? 'x' : ' '}] 掃除\n`,
    `> 1. [${done.includes(4) ? 'x' : ' '}] 表 [ ] を書く\n`,
  ].join('');

/** 1 手。押すか、送っているものが終わるのを待つか、ほかの画面が 1 行足すか、次の送信の応答だけをなくすか、次の送信を届かなくするか、次の読み込みを失敗させるか、次の送信の応答と、それを確かめる読み込みを失敗させるか、次の送信の応答をなくし、確かめる前にほかの画面が 1 行足すか、次の送信を断らせるか */
type Step =
  | number
  | '待つ'
  | 'ほかで行を足す'
  | '応答だけ届かない'
  | '届かない'
  | '読めない'
  | '応答も確認も届かない'
  | '応答が届かず行が増える'
  | '断られる';
const steps: Step[] = [
  1,
  3,
  4,
  '待つ',
  'ほかで行を足す',
  '応答だけ届かない',
  '届かない',
  '読めない',
  '応答も確認も届かない',
  '応答が届かず行が増える',
  '断られる',
];
const sequences = (length: number, from: readonly Step[] = steps): Step[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1, from).flatMap((rest) => from.map((s) => [...rest, s]));
/** ほかの手順と同じ動きになるものを省く。押さなければ何も送らず、送っているものがないときに待っても何も起きない */
const distinct = (history: readonly Step[]) =>
  history.some((step) => typeof step === 'number') &&
  history.at(-1) !== '待つ' &&
  !history.some((step, i) => step === '待つ' && (i === 0 || history[i - 1] === '待つ'));
/** 4 手は、形の違う 2 行（1 と 4）だけを押す。同じ文の行（3）との取り違えは、3 手までで調べる */
const twoLines = steps.filter(
  (step) => step !== 3 && step !== '応答が届かず行が増える' && step !== '断られる',
);
/** 完了にして保存したタスクを、戻せたか分からなくなるところまで進めた手順。4 手では、そのあとの操作まで届かない */
const undoing: Step[] = [1, '待つ', '応答も確認も届かない', 1, '待つ'];
const histories = [
  ...[1, 2, 3].flatMap((length) => sequences(length)).filter(distinct),
  ...sequences(4, twoLines).filter(distinct),
  ...[1, 2].flatMap((length) => sequences(length)).map((rest) => [...undoing, ...rest]),
];

/** 終わったあとの、保存された本文と、画面に出ているチェック。押した人に見えるものと、本当の状態 */
interface Seen {
  markdown: string;
  checked: number[];
  /** 最後に押したものが失敗を出している */
  failed: boolean;
  /** その失敗を、ほかの人の変更のせいだと伝えている */
  blamed: boolean;
  /** 保存した本文で、チェックの変わった行。変わった順に並べる */
  flipped: number[];
  /** 本文を読み直した回数 */
  reads: number;
}

/** 本文のタスクのチェックを、上から順に並べたもの */
const boxes = (markdown: string) => markdown.match(/(?<=^(?:-|> 1\.) \[)./gm) ?? [];

async function play(history: readonly Step[]) {
  let server: TaskDraft = { version: 7, markdown: body };
  let others = 0;
  let lose: '応答' | '要求' | '応答と確認' | '応答と行' | '断る' | null = null;
  let unreadable = false;
  let calls = 0;
  let reads = 0;
  const flipped: number[] = [];
  /** 同じ要求を送り続ける誤りで検査が止まらないよう、4 手では届かない回数から先は答えない */
  const answer = async () => {
    calls++;
    if (calls > 50) await new Promise(() => {});
  };
  let state: TaskChecksState = { done: new Set(), version: 7, sending: false, failure: null };
  /** ほかの画面が足した行を除いた本文 */
  const own = () => server.markdown.slice('先頭の行\n'.length * others);
  const addLine = () => {
    others++;
    server = { version: server.version + 1, markdown: `先頭の行\n${server.markdown}` };
  };
  const checks = createTaskChecks({
    version: 7,
    lines,
    store: {
      read: async () => {
        reads++;
        await answer();
        if (!unreadable) return { ...server };
        unreadable = false;
        throw new TypeError('通信断');
      },
      write: async ({ version, markdown }) => {
        await answer();
        const lost = lose;
        lose = null;
        if (lost === '要求') throw new TypeError('通信断');
        if (lost === '断る') throw new TaskRefused();
        if (version !== server.version) throw new TaskChanged();
        const before = boxes(server.markdown);
        flipped.push(...lines.filter((_, i) => boxes(markdown)[i] !== before[i]));
        server = { version: version + 1, markdown };
        if (lost === '応答と確認') unreadable = true;
        if (lost === '応答と行') addLine();
        if (lost !== null) throw new TypeError('通信断');
        return { ...server };
      },
    },
    onChange: (next) => {
      state = next;
    },
  });
  const settle = async () => {
    // 偽の保存先はタイマーを使わないので、マイクロタスクを進めれば終わる。終わらない誤りで検査が止まらないよう、回数に上限を付ける
    for (let i = 0; state.sending && i < 1000; i++) await Promise.resolve();
  };
  for (const step of history) {
    if (typeof step === 'number') checks.set(step, !state.done.has(step));
    else if (step === '待つ') await settle();
    else if (step === 'ほかで行を足す') {
      addLine();
    } else if (step === '読めない') unreadable = true;
    else if (step === '応答も確認も届かない') lose = '応答と確認';
    else if (step === '応答が届かず行が増える') lose = '応答と行';
    else if (step === '断られる') lose = '断る';
    else lose = step === '届かない' ? '要求' : '応答';
  }
  await settle();
  return {
    markdown: own(),
    checked: [...state.done].sort(),
    failed: state.failure !== null,
    blamed: state.failure instanceof TaskChanged,
    flipped,
    reads,
  } satisfies Seen;
}

/** 応答だけが届かないときは、読んで確かめれば保存できたと分かるので、邪魔に数えない */
const undisturbed = (history: readonly Step[]) =>
  history.every(
    (step) => typeof step === 'number' || step === '待つ' || step === '応答だけ届かない',
  );

/**
 * 1 つずつ、保存が終わるのを待って押すときに、本文を読む回数。初めの 1 度と、応答だけが届かなかった保存を確かめる分と、断られたあとに押した分。
 * ほかの手順では決めないので null
 */
function owedReads(history: readonly Step[]): number | null {
  const isFault = (step: Step) => step === '応答だけ届かない' || step === '断られる';
  const rest = history.filter((step) => !isFault(step));
  if (!rest.every((step, i) => (i % 2 === 0 ? typeof step === 'number' : step === '待つ')))
    return null;
  // 押してすぐ（送っている間）に応答をなくすと、どの保存に当たるかがここでは分からない
  if (history.some((step, i) => isFault(step) && typeof history[i - 1] === 'number')) return null;
  let fault: Step | null = null;
  let unread = true;
  let reads = 0;
  for (const step of history) {
    if (isFault(step)) fault = step;
    if (typeof step !== 'number') continue;
    if (unread) reads++;
    unread = fault === '断られる';
    if (fault === '応答だけ届かない') reads++;
    fault = null;
  }
  return reads;
}

oracleProperty({
  id: 'task-checks',
  owns: ['lib/task-checks.ts#createTaskChecks'],
  law: {
    statement:
      '保存した本文は、押したことのあるタスクのチェックのほかは、一覧を読んだときのまま変わらない。押した回数より多くは、チェックを変えない。最後に押したものが失敗を出していなければ、画面のチェックは保存した本文と同じ。ほかの変更も、届かない通信もなければ、最後に押したとおりになる。1 つずつ保存を待って押すだけなら、本文は初めの 1 度と、応答だけが届かなかった保存を確かめるときと、断られたあとに押したときにしか読まない。ほかの変更がなければ、失敗を「ほかで変わった」とは伝えない。',
    authority: 'issue #543 の T07 と、CLAUDE.md の「書き込みの原則」の 2',
    limits:
      '押す・待つ・ほかの画面の変更・通信の失敗を 3 手まで、形の違う 2 行では 4 手まで並べる。完了を戻せたか分からないところからは、そのあとの 2 手までを並べる。行番号の決め方は openTasksOf の検査に任せる。',
  },
  histories,
  label: (history) => history.join('・'),
  model: (history) => {
    const pressed = new Set(history.filter((step) => typeof step === 'number'));
    const last = [...pressed].filter(
      (line) => history.filter((step) => step === line).length % 2 === 1,
    );
    return {
      allowed: lines.reduce<number[][]>(
        (sets, line) => (pressed.has(line) ? sets.flatMap((s) => [s, [...s, line]]) : sets),
        [[]],
      ),
      exact: undisturbed(history) ? last.sort() : null,
      presses: lines.map((line) => history.filter((step) => step === line).length),
      reads: owedReads(history),
      blameless: !history.includes('ほかで行を足す'),
    };
  },
  driver: async (history, observe) => {
    try {
      observe('終わり', await play(history));
    } catch (error) {
      observe('終わり', String(error));
    }
  },
  check: (_, trace, { allowed, exact, presses, reads, blameless }) => {
    const seen = trace[0]?.value as Seen;
    const saved = allowed.find((done) => shown(done) === seen.markdown);
    if (saved === undefined)
      return differs('終わり', 'ほかの行を変えない', seen, '押した行だけの変更') ?? pass;
    const { flipped, reads: read, ...end } = seen;
    const extra = lines.filter(
      (line, i) => flipped.filter((each) => each === line).length > (presses[i] ?? 0),
    );
    return (
      differs('終わり', '押していない変更を保存しない', extra, []) ||
      (exact &&
        differs('終わり', '押したとおりに保存する', end, {
          markdown: shown(exact),
          checked: exact,
          failed: false,
          blamed: false,
        })) ||
      (reads !== null && differs('終わり', '保存できた本文を読み直さない', read, reads)) ||
      (blameless && differs('終わり', 'ほかの人のせいにしない', seen.blamed, false)) ||
      (!seen.failed && differs('終わり', '画面と保存が同じ', seen.checked, [...saved].sort())) ||
      pass
    );
  },
  calibrations: [
    {
      name: '届かなかっただけの失敗を、ほかの人の変更のせいにする',
      history: { enumerated: '届かない・1' },
      law: 'ほかの人のせいにしない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as Seen), blamed: true } })),
    },
    {
      name: '保存するたびに読み直す',
      history: { enumerated: '1・待つ・4' },
      law: '保存できた本文を読み直さない',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { ...(o.value as Seen), reads: 2 } })),
    },
    {
      name: '確かめられた保存を、次に押したときに戻す',
      history: { enumerated: '応答も確認も届かない・1・待つ・4' },
      law: '押していない変更を保存しない',
      corrupt: () => [
        {
          checkpoint: '終わり',
          value: {
            markdown: shown([4]),
            checked: [4],
            failed: false,
            blamed: false,
            flipped: [1, 1, 4],
            reads: 1,
          },
        },
      ],
    },
    {
      name: '行がずれて、ほかのタスクを完了にする',
      history: { enumerated: 'ほかで行を足す・1' },
      law: 'ほかの行を変えない',
      corrupt: () => [
        {
          checkpoint: '終わり',
          value: {
            markdown: shown([3]),
            checked: [1],
            failed: false,
            blamed: false,
            flipped: [],
            reads: 1,
          },
        },
      ],
    },
    {
      name: '続けて押した 2 件目を送らない',
      history: { enumerated: '1・3' },
      law: '押したとおりに保存する',
      corrupt: () => [
        {
          checkpoint: '終わり',
          value: {
            markdown: shown([1]),
            checked: [1, 3],
            failed: false,
            blamed: false,
            flipped: [],
            reads: 1,
          },
        },
      ],
    },
    {
      name: '届かなかったのに、完了のまま見せる',
      history: { enumerated: '届かない・1' },
      law: '画面と保存が同じ',
      corrupt: () => [
        {
          checkpoint: '終わり',
          value: {
            markdown: shown([]),
            checked: [1],
            failed: false,
            blamed: false,
            flipped: [],
            reads: 1,
          },
        },
      ],
    },
  ],
});
