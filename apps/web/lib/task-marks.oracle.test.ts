import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { createTaskMarks, type TaskItem, type TaskMarksState, taskKeys } from './task-marks';

const sequences = <T>(length: number, from: readonly T[]): T[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1, from).flatMap((rest) => from.map((s) => [...rest, s]));

const items: TaskItem[] = [
  { text: '確認', under: '準備' },
  { text: '確認', under: '片付け' },
  { text: '施錠', under: '準備' },
  { text: '', under: '片付け' },
];
/** 印が見分けるもの。文が 1 つだけなら文、ほかにもあれば、ある所と、同じものの何番目か・いくつあるか */
const identities = (list: readonly TaskItem[]) =>
  list.map(({ text, under }, i) => {
    if (list.filter((other) => other.text === text).length === 1) return text;
    const same = (other: TaskItem) => other.text === text && other.under === under;
    return [under, text, list.slice(0, i).filter(same).length, list.filter(same).length].join('/');
  });
/** 調べるすべての並びで出た印と、それが指すもの */
const lists = [0, 1, 2, 3, 4].flatMap((length) => sequences(length, items));

oracleProperty({
  id: 'task-marks-keys',
  owns: ['lib/task-marks.ts#taskKeys'],
  law: {
    statement:
      '文がノートに 1 つだけの項目の印は、文だけで決まり、ほかの項目が増減しても、節や順番が変わっても同じ。同じ文がほかにもある項目の印は、ある所と、同じ所の同じ文の数と、その何番目かで決まる。違うものを指す印は重ならず、API が受け取れる形になる。',
    authority:
      'issue #544（更新で文が変わった項目のチェックだけを外し、済ませていない項目には移さない）',
    limits:
      '同じ文で所の違うもの、別の文、空の文の 4 種類を、4 項目まで並べる。文の指紋が別の文と偶然同じになる場合は調べない。',
  },
  histories: lists,
  label: (list) =>
    `項目 ${list.map(({ text, under }) => `${under}の${text || '空'}`).join('・') || 'なし'}`,
  model: identities,
  driver: (list, observe) => {
    // 指すものごとに、それだけを並べた印と比べる
    const name = (key: string) => [
      ...new Set(
        items.flatMap(({ text, under }) => {
          const alone = taskKeys([{ text, under: 'どこか' }]);
          if (alone[0] === key) return [text];
          return [1, 2, 3, 4].flatMap((total) => {
            const same = Array.from({ length: total }, () => ({ text, under }));
            const at = taskKeys([...same, { text, under: 'ほか' }]).indexOf(key);
            return at >= 0 && at < total ? [[under, text, at, total].join('/')] : [];
          });
        }),
      ),
    ];
    try {
      observe(
        '印',
        taskKeys(list).map((key) =>
          /^[0-9a-z:#]{1,64}$/.test(key) ? name(key).join(' と ') : `形が違う ${key}`,
        ),
      );
    } catch (error) {
      observe('印', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('印', '指すものだけで決まる', trace[0]?.value, expected) || pass,
  calibrations: [
    {
      name: '同じ文の数が変わっても、何番目かだけで当てる',
      history: { enumerated: '項目 準備の確認・準備の確認' },
      law: '指すものだけで決まる',
      corrupt: () => [{ checkpoint: '印', value: ['確認', '準備/確認/1/2'] }],
    },
  ],
});

/** 1 手。a・b は押す。「待つ」は送ったものがすべて終わるまで、「1 つ返る」は送っている 1 つが終わるまで進める。通信の失敗は、次の送信（最後のものは、それを確かめる読み込みも）に起こす */
type Step =
  | 'a'
  | 'b'
  | '待つ'
  | '1 つ返る'
  | 'ほかの端末で付ける'
  | '応答だけ届かない'
  | '届かない'
  | '応答も確認も届かない';
const steps: Step[] = [
  'a',
  'b',
  '待つ',
  '1 つ返る',
  'ほかの端末で付ける',
  '応答だけ届かない',
  '届かない',
  '応答も確認も届かない',
];
const isPress = (step: Step | undefined) => step === 'a' || step === 'b';
const losses: Step[] = ['応答だけ届かない', '届かない', '応答も確認も届かない'];
const presses: Step[] = ['a', 'b'];
const histories = [1, 2, 3, 4]
  .flatMap((length) => sequences(length, steps))
  .filter((history) => history.some(isPress) && history.at(-1) !== '待つ')
  // 送信が失敗したあと、次を送っている間にもう一度押す（5 手要る）
  .concat(
    losses.flatMap((loss) =>
      presses.flatMap((first) =>
        presses.flatMap((second) =>
          presses.map((third): Step[] => [loss, first, second, '1 つ返る', third]),
        ),
      ),
    ),
  );

interface Seen {
  server: string[];
  shown: string[];
  failed: boolean;
  /** 最後に送り終えてから押したものを、押したとおりに保存した */
  kept: boolean;
  /** 最後に送り終えたあとに押したものがあり、そのあとの送信は、結果が分からないままにならなかった */
  clean: boolean;
  /** 最後に届いた応答にあった印 */
  told: string[];
  /** 同時に送っていた数の最大 */
  together: number;
}

async function play(history: readonly Step[]): Promise<Seen> {
  // b は初めから付いている
  let server = new Set(['b']);
  let lose: Step | null = null;
  let unreadable = false;
  let lost = false;
  let told: string[] = [];
  let together = 0;
  let calls = 0;
  let changes = 0;
  /** 送っている要求。呼ぶと応答が届く */
  const sent: (() => void)[] = [];
  const call = async <T>(answer: () => T): Promise<T> => {
    // 同じ要求を送り続ける誤りで検査が止まらないようにする
    if (++calls > 50) return new Promise(() => {});
    await new Promise<void>((resolve) => {
      sent.push(resolve);
      together = Math.max(together, sent.length);
    });
    return answer();
  };
  const answer = () => {
    told = [...server].sort();
    return { keys: [...server], revision: 1 };
  };
  let state: TaskMarksState = { keys: null, revision: null, failed: null };
  const marks = createTaskMarks(
    {
      read: () =>
        call(() => {
          if (unreadable) {
            unreadable = false;
            throw new TypeError('通信断');
          }
          return answer();
        }),
      change: ({ add, remove }) => {
        changes++;
        return call(() => {
          const how = lose;
          lose = null;
          lost ||= how === '届かない' || how === '応答も確認も届かない';
          if (how === '届かない') throw new TypeError('通信断');
          server = new Set([...server].filter((key) => !remove.includes(key)).concat(add));
          if (how === '応答も確認も届かない') unreadable = true;
          if (how !== null) throw new TypeError('通信断');
          return answer();
        });
      },
    },
    (next) => {
      state = next;
    },
  );
  const flush = async () => {
    // 偽の保存先はタイマーを使わないので、マイクロタスクを進めれば次の要求まで進む
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  /** 送っている変更を 1 つ終わらせる。失敗したあとに確かめる読み込みも、その続きに入れる */
  const settleOne = async () => {
    const before = changes;
    do {
      sent.shift()?.();
      await flush();
    } while (sent.length > 0 && changes === before);
  };
  const settle = async () => {
    while (sent.length > 0) await settleOne();
  };
  const loaded = marks.load();
  await settle();
  await loaded;
  const wanted = new Map<string, boolean>();
  for (const step of history) {
    if (step === 'a' || step === 'b') {
      const on = !state.keys?.has(step);
      wanted.set(step, on);
      marks.set([step], on);
    } else if (step === '待つ' || step === '1 つ返る') {
      await (step === '待つ' ? settle() : settleOne());
      // 送り終えたあとに押すと、そこまでの失敗は消える
      if (sent.length === 0) {
        wanted.clear();
        lost = false;
      }
    } else if (step === 'ほかの端末で付ける') server.add('c');
    else lose = step;
  }
  await settle();
  return {
    server: [...server].sort(),
    shown: [...(state.keys ?? [])].sort(),
    failed: state.failed !== null,
    clean: wanted.size > 0 && !lost,
    told,
    kept: [...wanted].every(([key, on]) => server.has(key) === on),
    together,
  };
}

oracleProperty({
  id: 'task-marks',
  owns: ['lib/task-marks.ts#createTaskMarks'],
  law: {
    statement:
      '送るのは同時に 1 つだけ。届かない通信がなければ（応答だけが届かないのは含む）、押したとおりに保存し、失敗を出さない。失敗を出していなければ、最後に押したものは保存されていて、届いた応答のとおりに見せる。前の失敗は、次に押したものが保存できたら消す。押していない印は変えない。',
    authority: 'issue #544 と、CLAUDE.md の「書き込みの原則」の 2',
    limits:
      '2 つの項目を押す順番、待つ、1 つだけ返る、ほかの端末の変更、通信の失敗を 4 手まで並べる。5 手は、失敗のあと次を送っている間に押す並びだけ。',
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
          [seen.kept, own(seen.shown), seen.shown],
          [true, own(seen.server), seen.told],
        )) ||
      (seen.clean && differs('終わり', '前の失敗を消す', seen.failed, false)) ||
      pass
    );
  },
  calibrations: [
    {
      name: '次を送っている間に押すと、前の失敗を消す',
      history: { enumerated: '届かない・a・b・1 つ返る・b' },
      law: '失敗を隠さない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as Seen), failed: false } })),
    },
    {
      name: '保存できなかったのに、失敗を出さない',
      history: { enumerated: '届かない・a・b' },
      law: '失敗を隠さない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as Seen), failed: false, kept: false } })),
    },
    {
      name: '保存できたのに、前の失敗を出し続ける',
      history: { enumerated: 'a・届かない・待つ・a' },
      law: '前の失敗を消す',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as Seen), failed: true } })),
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
