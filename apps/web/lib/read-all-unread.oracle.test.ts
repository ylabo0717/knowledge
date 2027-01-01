import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { createReadAll, nothingSent, type ReadAllState, readAllActions } from './read-all-unread';

/** reread は、既読にしないまま一覧を読み直す（読んで戻る、タブに戻る）。readElsewhere は、ほかのタブで残りをすべて読む。lost は API では済んだのに応答だけが届かない。refused は API まで届かない。twice は答えを待つ間にもう一度押す */
const ACTIONS = [
  'arrive',
  'reread',
  'readElsewhere',
  'mark',
  'markLost',
  'markRefused',
  'markTwice',
  'undo',
  'undoLost',
  'undoRefused',
] as const;
type Action = (typeof ACTIONS)[number];
const STEPS = 4;

const histories: Action[][] = [];
const grow = (history: Action[]) => {
  if (history.length > 0) histories.push(history);
  if (history.length === STEPS) return;
  for (const action of ACTIONS) grow([...history, action]);
};
grow([]);

/** 押したごとに済んだか（済んだ操作のあとにだけ一覧を読み直す）、押せるボタン、画面に出るもの、そのとき本当に未読のノート */
interface Seen {
  done: boolean[];
  buttons: string[];
  shown: string;
  failed: string | null;
  unread: number[];
}

/** batchId を知らない、約束だけの手本。ノートは公開した順の番号で、一覧を開いた時刻はそのとき最後に公開されていた番号 */
function expected(history: readonly Action[]): Seen[] {
  const unread = new Set([1, 2]);
  let openedAt = 2;
  let listed = true;
  /** 答えが届いていない既読。届いたかが分からない間は、一覧が空でもボタンを残す */
  let waiting = false;
  let pending: number[] = [];
  let undoable: number[] = [];
  let shown = '';
  let failed: string | null = null;
  /** 既読にしたものがなければ、戻すものもない */
  const canUndo = () => shown.startsWith('done') && shown !== 'done 0';
  const reread = () => {
    openedAt = newest;
    listed = unread.size > 0;
  };
  let newest = 2;
  return history.map((action) => {
    let done: boolean[] = [];
    if (action === 'arrive') unread.add(++newest);
    else if (action === 'reread') reread();
    else if (action === 'readElsewhere') unread.clear();
    else if (action.startsWith('mark') && (listed || waiting)) {
      failed = null;
      waiting = true;
      if (action !== 'markRefused') {
        for (const note of [...unread]) {
          if (note > openedAt) continue;
          unread.delete(note);
          pending.push(note);
        }
      }
      if (action === 'mark' || action === 'markTwice') {
        undoable = pending;
        pending = [];
        waiting = false;
        shown = `done ${undoable.length}`;
        done = action === 'markTwice' ? [true, false] : [true];
        reread();
      } else {
        failed = 'mark';
        done = [false];
      }
    } else if (action.startsWith('undo') && canUndo()) {
      failed = null;
      if (action !== 'undoRefused') {
        for (const note of undoable) unread.add(note);
        undoable = [];
      }
      if (action === 'undo') {
        shown = 'undone';
        done = [true];
        reread();
      } else {
        failed = 'undo';
        done = [false];
      }
    }
    const buttons = [
      ...(canUndo() ? ['元に戻す'] : []),
      ...(listed || waiting ? ['すべて既読にする'] : []),
    ];
    return { done, buttons, shown, failed, unread: [...unread].toSorted((a, b) => a - b) };
  });
}

const buttonsOf = ({ undo, markAll }: ReturnType<typeof readAllActions>) => [
  ...(undo === null ? [] : ['元に戻す']),
  ...(markAll ? ['すべて既読にする'] : []),
];

/** 既読をまとめた分ごとに覚える API の代わり */
function server() {
  const unread = new Set([1, 2]);
  const batches = new Map<string, number[]>();
  let newest = 2;
  return {
    unread,
    newest: () => newest,
    arrive: () => unread.add(++newest),
    mark(batchId: string, openedAt: number) {
      const batch = batches.get(batchId) ?? [];
      for (const note of [...unread]) {
        if (note > openedAt) continue;
        unread.delete(note);
        batch.push(note);
      }
      batches.set(batchId, batch);
      return batch.length;
    },
    undo(batchId: string) {
      for (const note of batches.get(batchId) ?? []) unread.add(note);
      batches.delete(batchId);
    },
  };
}

oracleProperty({
  id: 'read-all-unread',
  owns: ['lib/read-all-unread.ts#createReadAll', 'lib/read-all-unread.ts#readAllActions'],
  law: {
    statement:
      '未読をまとめて既読にした数と、元に戻したことは、API が答えてから出す。応答が届かずに押し直しても、初めに既読にした分まで数え、元に戻すとすべて未読に戻る。押し直す前に一覧が空になっても、押し直せる。既読にした分があるときだけ、元に戻せる。答えを待つ間にもう一度押しても、二重に送らない。',
    authority: 'Issue #540',
    limits: `初めの未読は 2 件。${STEPS} 手まで。まとめて既読にしたあとに画面で読むことは API の検査（unread.oracle.test.ts）で調べる。`,
  },
  histories,
  label: (history) => history.join(' → '),
  model: expected,
  driver: async (history, observe) => {
    const api = server();
    let ids = 0;
    let state: ReadAllState = nothingSent;
    let openedAt = '2';
    let listed = true;
    const reread = () => {
      openedAt = String(api.newest());
      listed = api.unread.size > 0;
    };
    /** この操作で API か応答が落ちるか */
    let action: Action = 'arrive';
    const answer = async <T>(run: () => T): Promise<T> => {
      if (action.endsWith('Refused')) throw new Error('届かない');
      const result = run();
      if (action.endsWith('Lost')) throw new Error('応答が届かない');
      return result;
    };
    const readAll = createReadAll(
      {
        mark: (batchId, until) => answer(() => api.mark(batchId, Number(until))),
        undo: (batchId) => answer(() => api.undo(batchId)),
      },
      () => `b${++ids}`,
      (next) => {
        state = next;
      },
    );
    const press = async (sent: Promise<boolean>) => {
      const done = await sent;
      if (done) reread();
      return done;
    };
    try {
      for (const [at, next] of history.entries()) {
        action = next;
        const { undo, markAll } = readAllActions(state, listed);
        let done: boolean[] = [];
        if (next === 'arrive') api.arrive();
        else if (next === 'reread') reread();
        else if (next === 'readElsewhere') api.unread.clear();
        else if (next.startsWith('mark') && markAll) {
          const sent = [press(readAll.markAll(openedAt, () => {}))];
          if (next === 'markTwice') sent.push(press(readAll.markAll(openedAt, () => {})));
          done = await Promise.all(sent);
        } else if (next.startsWith('undo') && undo !== null) {
          done = [await press(readAll.undo(undo, () => {}))];
        }
        const shown = state.result;
        observe(`${at + 1} 手目`, {
          done,
          buttons: buttonsOf(readAllActions(state, listed)),
          shown: shown === null ? '' : shown.kind === 'done' ? `done ${shown.count}` : shown.kind,
          failed: state.failed?.action ?? null,
          unread: [...api.unread].toSorted((a, b) => a - b),
        } satisfies Seen);
      }
    } catch (error) {
      observe('落ちた', String(error));
    }
  },
  check: (_, trace, model) => {
    for (const [at, seen] of model.entries()) {
      const wrong = differs(
        `${at + 1} 手目`,
        '画面に出すものと、本当に未読のノートが合う',
        trace[at]?.value,
        seen,
      );
      if (wrong) return wrong;
    }
    return pass;
  },
  calibrations: [
    {
      name: '押し直したときに新しい batchId で送り、初めに既読にした分を数えない',
      history: { enumerated: 'markLost → mark' },
      law: '画面に出すものと、本当に未読のノートが合う',
      corrupt: (trace: readonly Observation[]) =>
        trace.map((seen, at) =>
          at === 1
            ? {
                ...seen,
                value: { done: [true], buttons: [], shown: 'done 0', failed: null, unread: [] },
              }
            : seen,
        ),
    },
  ],
});
