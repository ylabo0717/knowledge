import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { createSeenComments } from './seen-comments';

/** しばらくは、いま見えているものが見え続けたこと。届く・届かないは、送っている要求の結果 */
const STEPS = [
  'A が見える',
  'B が見える',
  'A と B が見える',
  'A が隠れる',
  'しばらく',
  '届く',
  '届かない',
] as const;
type Step = (typeof STEPS)[number];
const SHOWN: Partial<Record<Step, string[]>> = {
  'A が見える': ['A'],
  'B が見える': ['B'],
  'A と B が見える': ['A', 'B'],
};

const histories: Step[][] = [[]];
for (const history of histories) {
  if (history.length < 5) for (const step of STEPS) histories.push([...history, step]);
}

const LAW = '見え続けたコメントだけを、1 回ずつ既読にする';
oracleProperty({
  id: 'seen-comments',
  owns: ['lib/seen-comments.ts#createSeenComments'],
  law: {
    statement:
      'しばらく見え続けたコメントだけを既読にする。途中で隠れたものと、まだ見え始めたばかりのものは送らない。要求は同時に 1 つで、届いたものは送り直さず、届かなかったものは次に何かを見たときに送る。',
    authority: 'issue #541 の完了条件',
    limits:
      'コメント 2 件と、終わりに見せる 1 件。5 手まで。100 件を超える分けかたは seen-comments.test.ts、見えたかの測り方は comments.test.tsx で確かめる。',
  },
  histories,
  label: (history) => history.join(' → ') || '何もしない',
  /** 既読になるもの。最後に C を見せ、すべて届いたあとの姿 */
  model: (history) => {
    const visible = new Set<string>();
    const seen = new Set<string>(['C']);
    for (const step of history) {
      for (const id of SHOWN[step] ?? []) visible.add(id);
      if (step === 'A が隠れる') visible.delete('A');
      if (step === 'しばらく') for (const id of visible) seen.add(id);
    }
    return { read: [...seen].toSorted(), wrong: [] as string[] };
  },
  driver: async (history, observe) => {
    const read = new Set<string>();
    const wrong: string[] = [];
    let timers: (() => void)[] = [];
    let answer: ((arrived: boolean) => void) | null = null;
    const comments = createSeenComments(
      (ids) => {
        if (answer) wrong.push('同時に 2 つ送った');
        for (const id of ids) if (read.has(id)) wrong.push(`${id} を送り直した`);
        return new Promise((resolve) => {
          answer = (arrived) => {
            answer = null;
            if (arrived) for (const id of ids) read.add(id);
            resolve(arrived);
          };
        });
      },
      (onReached) => {
        timers.push(onReached);
        return () => {
          timers = timers.filter((timer) => timer !== onReached);
        };
      },
    );
    const settle = async (arrived: boolean) => {
      answer?.(arrived);
      // 続けて次を送るまで待つ
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    const wait = () => {
      for (const reached of timers.splice(0)) reached();
    };
    try {
      for (const step of history) {
        const shown = SHOWN[step];
        if (shown) comments.show(shown);
        if (step === 'A が隠れる') comments.hide('A');
        if (step === 'しばらく') wait();
        if (step === '届く' || step === '届かない') await settle(step === '届く');
      }
      // まだ数えているものを除いてから C を見せ、残りがすべて届くのを待つ
      for (const id of ['A', 'B']) comments.hide(id);
      if (timers.length > 0) wrong.push('隠れたあとも数えている');
      comments.show(['C']);
      wait();
      while (answer) await settle(true);
      observe('終わり', { read: [...read].toSorted(), wrong });
    } catch (error) {
      observe('終わり', String(error));
    }
  },
  check: (_, trace, want) => differs('終わり', LAW, trace[0]?.value, want) ?? pass,
  calibrations: [
    {
      name: '見え始めただけで既読にする',
      history: { enumerated: 'A が見える' },
      law: LAW,
      corrupt: () => [{ checkpoint: '終わり', value: { read: ['A', 'C'], wrong: [] } }],
    },
  ],
});
