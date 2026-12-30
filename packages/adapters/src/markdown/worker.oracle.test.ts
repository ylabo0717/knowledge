import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { ManualTimers } from '../testing/manual-timers.js';
import { WorkerMarkdownRenderer } from './worker.js';

const TIMEOUT = 1000;
const HEAP = 64;
/** 変換の代わりのスレッド（testing/blocking-worker.ts）に渡す本文 */
const bodies = {
  ふつう: '本文',
  上限ちょうどのメモリー: `HEAP ${HEAP}`,
  上限を超えるメモリー: `HEAP ${HEAP + 1}`,
  深すぎる入れ子: 'OVERFLOW',
  終わらない: 'BLOCK',
  想定外の誤り: 'BROKEN',
};
type Body = keyof typeof bodies;
const all = Object.keys(bodies) as Body[];

oracleProperty({
  id: 'markdown-worker-limits',
  owns: [
    'src/markdown/worker.ts#WorkerMarkdownRenderer',
    'src/markdown/worker.ts#isStackOverflow',
    'src/markdown/worker.ts#isHeapExhausted',
    'src/markdown/worker.ts#spawn',
  ],
  law: {
    statement:
      '本文のせいで変換しきれない（時間・メモリー・入れ子の上限を超えた）なら null を返し、想定外の誤りだけを失敗にする。どの本文のあとでも、次の本文は変換できる。',
    authority: '2026-12-30 の依頼「数式の多い本文がメモリーを大きく使う問題も直す」',
    limits:
      '本文 1〜2 件とふつうの本文 1 件を順に渡す。スレッドは 1 本か 2 本。本物の変換が使うメモリーの量は、実際に動かして測る。',
  },
  histories: [1, 2].flatMap((threads) =>
    [...all.map((a) => [a]), ...all.flatMap((a) => all.map((b) => [a, b]))].map((given) => ({
      threads,
      given: [...given, 'ふつう' as const],
    })),
  ),
  label: ({ threads, given }) => `${threads} 本 ${given.join('→')}`,
  model: ({ given }) =>
    given.map((body) =>
      body === '想定外の誤り'
        ? '失敗'
        : body === 'ふつう' || body === '上限ちょうどのメモリー'
          ? '変換した'
          : '変換しきれない',
    ),
  driver: async ({ threads, given }, observe) => {
    const timers = new ManualTimers();
    const renderer = new WorkerMarkdownRenderer({
      timeoutMs: TIMEOUT,
      maxHeapMb: HEAP,
      threads,
      timers,
      workerUrl: new URL('../testing/blocking-worker.ts', import.meta.url),
    });
    const nobody = async () => [];
    try {
      for (const body of given) {
        const rendering = renderer
          .render(bodies[body], { links: nobody, mentions: nobody, files: nobody })
          .then(
            (rendered) => (rendered === null ? '変換しきれない' : '変換した'),
            () => '失敗',
          );
        if (body === '終わらない') {
          await timers.armed();
          timers.advance(TIMEOUT);
        }
        observe('結果', await rendering);
      }
    } finally {
      await renderer.close();
    }
  },
  check: (_, trace, expected) =>
    differs(
      '結果',
      '上限で断り、次へ進む',
      trace.map((o) => o.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: 'メモリーを使い切ったら想定外の失敗にする',
      history: { enumerated: '1 本 上限を超えるメモリー→ふつう' },
      law: '上限で断り、次へ進む',
      corrupt: (trace) =>
        trace.map((o) => (o.value === '変換しきれない' ? { ...o, value: '失敗' } : o)),
    },
  ],
});
