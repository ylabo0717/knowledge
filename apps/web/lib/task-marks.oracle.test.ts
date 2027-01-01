import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { createTaskMarks, type TaskMarksState, taskKeys } from './task-marks';

const texts = ['掃除', '戸締まり', ''] as const;
const sequences = <T>(length: number, from: readonly T[]): T[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1, from).flatMap((rest) => from.map((s) => [...rest, s]));

oracleProperty({
  id: 'task-marks-keys',
  owns: ['lib/task-marks.ts#taskKeys'],
  law: {
    statement:
      '項目の印は、文と、同じ文の中で何番目かだけで決まる。ほかの文の項目が増えても、減っても、並べ替えられても変わらない。印は重ならず、API が受け取れる形になる。',
    authority: 'issue #544（更新で文が変わった項目のチェックだけを外す）',
    limits: '3 種類の文を、4 項目まで並べる。文の指紋が別の文と偶然同じになる場合は調べない。',
  },
  histories: [0, 1, 2, 3, 4].flatMap((length) => sequences(length, texts)),
  label: (list) => `項目 ${list.map((text) => text || '空').join('・') || 'なし'}`,
  model: (list) => list.map((text, i) => [text, list.slice(0, i).filter((t) => t === text).length]),
  driver: (list, observe) => {
    const alone = new Map(texts.map((text) => [text, taskKeys([text, text, text, text])]));
    observe(
      '印',
      taskKeys(list).map((key) =>
        /^[0-9a-z:#]{1,64}$/.test(key)
          ? ([...alone].flatMap(([text, keys]) =>
              keys.includes(key) ? [[text, keys.indexOf(key)]] : [],
            )[0] ?? String(key))
          : `形が違う ${key}`,
      ),
    );
  },
  check: (_, trace, expected) =>
    differs('印', '文と何番目かだけで決まる', trace[0]?.value, expected) || pass,
  calibrations: [
    {
      name: '並びの番号だけで決める',
      history: { enumerated: '項目 掃除・戸締まり' },
      law: '文と何番目かだけで決まる',
      corrupt: () => [
        {
          checkpoint: '印',
          value: [
            ['掃除', 0],
            ['掃除', 1],
          ],
        },
      ],
    },
  ],
});

/** 1 手。a・b は押す。通信の失敗は、次の送信（最後のものは、それを確かめる読み込みも）に起こす */
type Step =
  | 'a'
  | 'b'
  | '待つ'
  | 'ほかの端末で付ける'
  | '応答だけ届かない'
  | '届かない'
  | '応答も確認も届かない';
const steps: Step[] = [
  'a',
  'b',
  '待つ',
  'ほかの端末で付ける',
  '応答だけ届かない',
  '届かない',
  '応答も確認も届かない',
];
const isPress = (step: Step | undefined) => step === 'a' || step === 'b';
const histories = [1, 2, 3, 4]
  .flatMap((length) => sequences(length, steps))
  .filter((history) => history.some(isPress) && history.at(-1) !== '待つ');

interface Seen {
  server: string[];
  shown: string[];
  failed: boolean;
  /** 最後に待ってから押したものを、押したとおりに保存した */
  kept: boolean;
  /** 同時に送っていた数の最大 */
  together: number;
}

async function play(history: readonly Step[]): Promise<Seen> {
  // b は初めから付いている
  let server = new Set(['b']);
  let lose: Step | null = null;
  let unreadable = false;
  let open = 0;
  let together = 0;
  let calls = 0;
  const call = async <T>(answer: () => T): Promise<T> => {
    // 同じ要求を送り続ける誤りで検査が止まらないようにする
    if (++calls > 50) return new Promise(() => {});
    together = Math.max(together, ++open);
    await Promise.resolve();
    await Promise.resolve();
    open--;
    return answer();
  };
  let state: TaskMarksState = { keys: null, failed: null };
  const marks = createTaskMarks(
    {
      read: () =>
        call(() => {
          if (unreadable) {
            unreadable = false;
            throw new TypeError('通信断');
          }
          return { keys: [...server] };
        }),
      change: ({ add, remove }) =>
        call(() => {
          const lost = lose;
          lose = null;
          if (lost === '届かない') throw new TypeError('通信断');
          server = new Set([...server].filter((key) => !remove.includes(key)).concat(add));
          if (lost === '応答も確認も届かない') unreadable = true;
          if (lost !== null) throw new TypeError('通信断');
          return { keys: [...server] };
        }),
    },
    (next) => {
      state = next;
    },
  );
  const settle = async () => {
    // 偽の保存先はタイマーを使わないので、マイクロタスクを進めれば終わる
    for (let i = 0; i < 200; i++) await Promise.resolve();
  };
  await marks.load();
  const wanted = new Map<string, boolean>();
  for (const step of history) {
    if (step === 'a' || step === 'b') {
      const on = !state.keys?.has(step);
      wanted.set(step, on);
      marks.set([step], on);
    } else if (step === '待つ') {
      await settle();
      wanted.clear();
    } else if (step === 'ほかの端末で付ける') server.add('c');
    else lose = step;
  }
  await settle();
  return {
    server: [...server].sort(),
    shown: [...(state.keys ?? [])].sort(),
    failed: state.failed !== null,
    kept: [...wanted].every(([key, on]) => server.has(key) === on),
    together,
  };
}

oracleProperty({
  id: 'task-marks',
  owns: ['lib/task-marks.ts#createTaskMarks'],
  law: {
    statement:
      '送るのは同時に 1 つだけ。届かない通信がなければ（応答だけが届かないのは含む）、押したとおりに保存し、失敗を出さない。失敗を出していなければ、最後に押したものは保存されている。押していない印は変えない。',
    authority: 'issue #544 と、CLAUDE.md の「書き込みの原則」の 2',
    limits: '2 つの項目を押す順番、待つ、ほかの端末の変更、通信の失敗を 4 手まで並べる。',
  },
  histories,
  label: (history) => history.join('・'),
  model: (history) => {
    const odd = (key: Step) => history.filter((step) => step === key).length % 2 === 1;
    return {
      others: history.includes('ほかの端末で付ける'),
      exact: history.some((step) => step === '届かない' || step === '応答も確認も届かない')
        ? null
        : [...(odd('a') ? ['a'] : []), ...(odd('b') ? [] : ['b'])],
      untouched: (['a', 'b'] as const).filter((key) => !history.includes(key)),
    };
  },
  driver: async (history, observe) => {
    try {
      observe('終わり', await play(history));
    } catch (error) {
      observe('終わり', String(error));
    }
  },
  check: (_, trace, { others, exact, untouched }) => {
    const seen = trace[0]?.value as Seen;
    if (typeof seen !== 'object') return differs('終わり', '動く', seen, '結果') || pass;
    const own = (keys: readonly string[]) => keys.filter((key) => key !== 'c');
    return (
      differs('終わり', '1 つずつ送る', seen.together, 1) ||
      differs('終わり', 'ほかの端末の印を残す', seen.server.includes('c'), others) ||
      differs(
        '終わり',
        '押していない印を変えない',
        untouched.map((key) => seen.server.includes(key)),
        untouched.map((key) => key === 'b'),
      ) ||
      (exact &&
        differs(
          '終わり',
          '押したとおりに保存する',
          [own(seen.server), own(seen.shown), seen.failed],
          [exact, exact, false],
        )) ||
      (!seen.failed &&
        differs(
          '終わり',
          '失敗を隠さない',
          [seen.kept, own(seen.shown)],
          [true, own(seen.server)],
        )) ||
      pass
    );
  },
  calibrations: [
    {
      name: '保存できなかったのに、失敗を出さない',
      history: { enumerated: '届かない・a・b' },
      law: '失敗を隠さない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as Seen), failed: false, kept: false } })),
    },
    {
      name: '並べて送る',
      history: { enumerated: 'a・b' },
      law: '1 つずつ送る',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as Seen), together: 2 } })),
    },
    {
      name: 'ほかの端末の印を消す',
      history: { enumerated: 'ほかの端末で付ける・a' },
      law: 'ほかの端末の印を残す',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as Seen), server: ['a', 'b'] } })),
    },
  ],
});
