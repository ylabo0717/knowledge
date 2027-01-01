import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { createReadAll, nothingSent, type ReadAllState } from './read-all-unread';

/** lost は API では済んだのに応答だけが届かない。refused は API まで届かない。twice は答えを待つ間にもう一度押す */
const ACTIONS = [
  'arrive',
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

/** 画面に出るものと、そのとき本当に未読のノート */
interface Seen {
  shown: string;
  failed: string | null;
  unread: number[];
}

/** batchId を知らない、約束だけの手本。ノートは公開した順の番号。一覧は、済んだ操作のあとにだけ読み直す */
function expected(history: readonly Action[]): Seen[] {
  const unread = new Set([1, 2]);
  let through: number | undefined = 2;
  let pending: number[] = [];
  let undoable: number[] = [];
  let shown = '';
  let failed: string | null = null;
  const reread = () => {
    through = unread.size === 0 ? undefined : Math.max(...unread);
  };
  let newest = 2;
  return history.map((action) => {
    if (action === 'arrive') unread.add(++newest);
    else if (action.startsWith('mark') && through !== undefined) {
      failed = null;
      if (action !== 'markRefused') {
        for (const note of [...unread]) {
          if (note > through) continue;
          unread.delete(note);
          pending.push(note);
        }
      }
      if (action === 'mark' || action === 'markTwice') {
        undoable = pending;
        pending = [];
        shown = `done ${undoable.length}`;
        reread();
      } else failed = 'mark';
    } else if (action.startsWith('undo') && shown.startsWith('done')) {
      failed = null;
      if (action !== 'undoRefused') {
        for (const note of undoable) unread.add(note);
        undoable = [];
      }
      if (action === 'undo') {
        shown = 'undone';
        reread();
      } else failed = 'undo';
    }
    return { shown, failed, unread: [...unread].toSorted((a, b) => a - b) };
  });
}

/** 既読をまとめた分ごとに覚える API の代わり */
function server() {
  const unread = new Set([1, 2]);
  const batches = new Map<string, number[]>();
  let newest = 2;
  return {
    unread,
    arrive: () => unread.add(++newest),
    mark(batchId: string, through: number) {
      const batch = batches.get(batchId) ?? [];
      for (const note of [...unread]) {
        if (note > through) continue;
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
  owns: ['lib/read-all-unread.ts#createReadAll'],
  law: {
    statement:
      '未読をまとめて既読にした数と、元に戻したことは、API が答えてから出す。応答が届かずに押し直しても、初めに既読にした分まで数え、元に戻すとすべて未読に戻る。答えを待つ間にもう一度押しても、二重に送らない。',
    authority: 'Issue #540',
    limits: `初めの未読は 2 件。${STEPS} 手まで。ほかのタブで読むことと、画面で読むことは API の検査（unread.oracle.test.ts）で調べる。`,
  },
  histories,
  label: (history) => history.join(' → '),
  model: expected,
  driver: async (history, observe) => {
    const api = server();
    let ids = 0;
    let state: ReadAllState = nothingSent;
    let through: string | undefined = '2';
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
      if (!(await sent)) return;
      through = api.unread.size === 0 ? undefined : String(Math.max(...api.unread));
    };
    try {
      for (const [at, next] of history.entries()) {
        action = next;
        const { result } = state;
        if (next === 'arrive') api.arrive();
        else if (next.startsWith('mark') && through !== undefined) {
          const sent = [press(readAll.markAll(through))];
          if (next === 'markTwice') sent.push(press(readAll.markAll(through)));
          await Promise.all(sent);
        } else if (next.startsWith('undo') && result?.kind === 'done') {
          await press(readAll.undo(result.batchId));
        }
        const shown = state.result;
        observe(`${at + 1} 手目`, {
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
          at === 1 ? { ...seen, value: { shown: 'done 0', failed: null, unread: [] } } : seen,
        ),
    },
  ],
});
