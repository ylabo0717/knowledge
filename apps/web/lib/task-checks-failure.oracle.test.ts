import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  createTaskChecks,
  TaskChanged,
  type TaskChecksState,
  type TaskDraft,
  TaskRefused,
  TaskUnsure,
} from './task-checks';

/**
 * 1 回押したときに起きること。before は押す前にほかで 1 行足されたか、write は保存の要求の行方、
 * between は確かめる前にほかで 1 行足されたか、check は確かめる読み込みが届くか
 */
interface Press {
  before: boolean;
  write: '返る' | '断られる' | '保存して応答なし' | '届かない';
  between: boolean;
  check: boolean;
}
const flags = [false, true];
const presses: Press[] = flags.flatMap((before) =>
  (['返る', '断られる', '保存して応答なし', '届かない'] as const).flatMap((write): Press[] =>
    // 応答があれば、確かめない
    write === '返る' || write === '断られる'
      ? [{ before, write, between: false, check: true }]
      : flags.flatMap((between) => flags.map((check) => ({ before, write, between, check }))),
  ),
);
const histories = presses.flatMap((first) => [
  [first],
  ...presses.map((second) => [first, second]),
]);

type Told = 'なし' | '変わった' | '断られた' | '通信' | '分からない' | '分からず行も変わった';
const toldBy = (failure: unknown): Told => {
  if (failure === null) return 'なし';
  if (failure instanceof TaskChanged) return '変わった';
  if (failure instanceof TaskRefused) return '断られた';
  if (failure instanceof TaskUnsure)
    return failure.rewritten ? '分からず行も変わった' : '分からない';
  return '通信';
};

async function play(history: readonly Press[]): Promise<Told[]> {
  let server: TaskDraft = { version: 1, markdown: '- [ ] 掃除\n- [ ] 施錠' };
  const addLine = () => {
    server = { version: server.version + 1, markdown: `先頭の行\n${server.markdown}` };
  };
  let press: Press | undefined;
  let unreadable = false;
  let state: TaskChecksState = { done: new Set(), version: 1, sending: false, failure: null };
  let calls = 0;
  /** 同じ要求を送り続ける誤りで検査が止まらないよう、2 回押すだけでは届かない回数から先は答えない */
  const answer = async () => {
    calls++;
    if (calls > 50) await new Promise(() => {});
  };
  const checks = createTaskChecks({
    version: 1,
    lines: [1, 2],
    store: {
      read: async () => {
        await answer();
        if (unreadable) throw new TypeError('通信断');
        return server;
      },
      write: async ({ version, markdown }) => {
        await answer();
        if (press?.write === '断られる') throw new TaskRefused();
        if (press?.write !== '届かない') {
          if (version !== server.version) throw new TaskChanged();
          server = { version: version + 1, markdown };
        }
        if (press?.write === '返る') return server;
        if (press?.between) addLine();
        unreadable = press?.check === false;
        throw new TypeError('通信断');
      },
    },
    onChange: (next) => {
      state = next;
    },
  });
  const told: Told[] = [];
  for (const [i, each] of history.entries()) {
    press = each;
    unreadable = false;
    if (each.before) addLine();
    checks.set(i + 1, true);
    for (let turn = 0; state.sending && turn < 100; turn++) await Promise.resolve();
    told.push(toldBy(state.failure));
  }
  return told;
}

oracleProperty({
  id: 'task-checks-failure',
  owns: ['lib/task-checks.ts#createTaskChecks'],
  law: {
    statement:
      '「ほかで変わったので完了にしていない」と伝えるのは、保存の要求がどれも残っていないと分かるときだけ。応答が届かず、読んでも送ったものと見分けられなければ、できたか分からないと伝える。断られたら、読んで確かめずに断られたと伝える。',
    authority: 'PR #603 のレビューと、CLAUDE.md の「書き込みの原則」の 2',
    limits:
      '2 つのタスクを、保存が終わるのを待って 1 つずつ押す。続けて押す順番は task-checks で調べる。',
  },
  histories,
  label: (history) =>
    history
      .map(
        ({ before, write, between, check }) =>
          `${before ? '行が増えて' : ''}${write}${between ? '・間に行が増える' : ''}${check ? '' : '・確かめられない'}`,
      )
      .join(' → '),
  model: (history) => {
    /** 一覧の行番号が、いまの下書きに合うか。合わなければ、読み直すまで何も書けない */
    let shifted = false;
    /** 保存したか分からない要求が残っているか */
    let pending = false;
    /** 手元の下書きが古い（書くときに断られる）か、読み直しが要るか */
    let fresh = false;
    return history.map(({ before, write, between, check }): Told => {
      shifted ||= before;
      if (!fresh && shifted) return pending ? '分からず行も変わった' : '変わった';
      if (!fresh) pending = false;
      fresh = false;
      if (write === '断られる') return '断られた';
      if (shifted && write !== '届かない') {
        return '変わった';
      }
      if (write === '返る') {
        fresh = true;
        return 'なし';
      }
      pending = true;
      if (between) shifted = true;
      if (!check) return '分からない';
      if (shifted) return '分からず行も変わった';
      pending = false;
      fresh = true;
      return write === '届かない' ? '通信' : 'なし';
    });
  },
  driver: async (history, observe) => {
    try {
      observe('知らせ', await play(history));
    } catch (error) {
      observe('知らせ', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('知らせ', '分かることだけを伝える', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '保存できていたのに、完了にしていないと伝える',
      history: { enumerated: '保存して応答なし・間に行が増える' },
      law: '分かることだけを伝える',
      corrupt: () => [{ checkpoint: '知らせ', value: ['変わった'] }],
    },
  ],
});
