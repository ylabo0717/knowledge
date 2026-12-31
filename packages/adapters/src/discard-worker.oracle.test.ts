import { Worker } from 'node:worker_threads';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { vi } from 'vitest';
import { WorkerMarkdownRenderer } from './markdown/worker.js';
import { WorkerContentReader } from './pdf/pdf.js';
import { GitleaksSecretScanner } from './secrets/gitleaks.js';
import { ManualTimers } from './testing/manual-timers.js';

const TIMEOUT = 1000;
const workerUrl = new URL('./testing/blocking-worker.ts', import.meta.url);

/** スレッドで動かす処理。run は本文を渡して結果を返し、close は残ったスレッドを止める */
const SUBJECTS = {
  変換: (timers: ManualTimers) => {
    const renderer = new WorkerMarkdownRenderer({ timeoutMs: TIMEOUT, timers, workerUrl });
    const nobody = async () => [];
    const resolvers = { requestedBy: 'u1', links: nobody, mentions: nobody, files: nobody };
    return {
      run: async (text: string) =>
        (await renderer.render(text, resolvers)) === null ? '断った' : '終えた',
      close: () => renderer.close(),
    };
  },
  検査: (timers: ManualTimers) => {
    const scanner = new GitleaksSecretScanner({ timeoutMs: TIMEOUT, timers, workerUrl });
    return {
      run: async (text: string) =>
        (await scanner.scan(text, 'u1')).complete ? '終えた' : '断った',
      close: () => scanner.close(),
    };
  },
  読み取り: (timers: ManualTimers) => {
    const reader = new WorkerContentReader({
      timeoutMs: TIMEOUT,
      memoryUsed: () => 0,
      timers,
      workerUrl,
    });
    return {
      // 代わりのスレッドは、ふつうのファイルにも読めなかったときと同じ null を返す
      run: async (text: string) => {
        const read = await reader.read(new TextEncoder().encode(text), 'application/pdf');
        return read === null && text === 'BLOCK' ? '断った' : '終えた';
      },
      close: async () => undefined,
    };
  },
};
type Subject = keyof typeof SUBJECTS;
const subjects = Object.keys(SUBJECTS) as Subject[];

oracleProperty({
  id: 'discarded-worker-errors',
  owns: [
    'src/discard-worker.ts#discardWorker',
    'src/markdown/worker.ts#WorkerMarkdownRenderer.runOn',
    'src/secrets/gitleaks.ts#GitleaksSecretScanner.run',
    'src/pdf/pdf.ts#WorkerContentReader.read',
  ],
  law: {
    statement:
      '時間の上限を超えたスレッドは止める。その誤りが、あとからいくつ届いても、プロセスを落とさず、時間切れの結果も次の結果も変えない。',
    authority: '2026-12-31 の依頼「5 種類だけ直す」',
    limits:
      '誤りは、捨てるのと同じ時に届いたことにして渡す。本物のスレッドで重なる割合は確かめない。読み取りの次の結果は、返ったことだけを見る。',
  },
  histories: subjects.flatMap((subject) => [0, 1, 2].map((late) => ({ subject, late }))),
  label: ({ subject, late }) => `${subject}・遅れた誤り ${late} 件`,
  model: () => ['断った', '1 本止めた', '終えた'],
  driver: async ({ subject, late }, observe) => {
    const terminate = Worker.prototype.terminate;
    let stopped = 0;
    const spy = vi.spyOn(Worker.prototype, 'terminate').mockImplementation(function (this: Worker) {
      stopped++;
      const exited = terminate.call(this);
      // 受け手がなければ、emit がその誤りを投げる
      for (let i = 0; i < late; i++) this.emit('error', new Error('遅れた誤り'));
      return exited;
    });
    const timers = new ManualTimers();
    const { run, close } = SUBJECTS[subject](timers);
    try {
      const heavy = run('BLOCK');
      await timers.armed();
      timers.advance(TIMEOUT);
      observe('結果', await heavy);
      observe('結果', `${stopped} 本止めた`);
      observe('結果', await run('本文'));
    } catch (error) {
      observe('結果', `落ちた: ${error}`);
    } finally {
      spy.mockRestore();
      await close();
    }
  },
  check: (_, trace, expected) =>
    differs(
      '結果',
      '止めたあとの誤りで落ちない',
      trace.map((o) => o.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '遅れた誤りを受け取らない',
      history: { enumerated: '変換・遅れた誤り 1 件' },
      law: '止めたあとの誤りで落ちない',
      corrupt: ([first, ...rest]) =>
        first === undefined ? rest : [{ ...first, value: '落ちた: Error: 遅れた誤り' }],
    },
  ],
});
