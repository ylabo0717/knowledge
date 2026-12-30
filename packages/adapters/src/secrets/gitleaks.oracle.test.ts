import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { ManualTimers } from '../testing/manual-timers.js';
import { GitleaksSecretScanner } from './gitleaks.js';

const TIMEOUT = 1000;
const PEOPLE = ['A', 'B'] as const;
const BODIES = ['重い', '軽い'] as const;
interface Scan {
  person: (typeof PEOPLE)[number];
  body: (typeof BODIES)[number];
}
const scans: Scan[] = PEOPLE.flatMap((person) => BODIES.map((body) => ({ person, body })));

/** 同じ人が、先に重い検査を頼んでいるか */
const behindOwn = (given: Scan[], i: number) =>
  given.slice(0, i).some((s) => s.person === given[i]?.person && s.body === '重い');

oracleProperty({
  id: 'secret-scan-turns',
  owns: [
    'src/secrets/gitleaks.ts#GitleaksSecretScanner.scan',
    'src/secrets/gitleaks.ts#GitleaksSecretScanner.run',
  ],
  law: {
    statement:
      '終わらない検査は、時間の上限で調べきれなかったと返す。軽い検査は、同じ人の終わらない検査を待って上限を過ぎたときだけ調べきれず、ほかの人の検査のせいでは調べ残さない。上限のあとも、だれの検査も調べきれる。',
    authority: '2026-12-30 の依頼「計測で重かった 8 件も直す」',
    limits:
      '2 人が同時に頼む検査 3 件と、時間の上限のあとの 2 件。重い検査を続ける人が 2 人以上いるときに、3 人目が上限までに調べきれるかは約束しない。',
  },
  histories: scans.flatMap((a) => scans.flatMap((b) => scans.map((c) => [a, b, c]))),
  label: (given) => given.map(({ person, body }) => person + body).join('→'),
  model: (given) => [
    ...given.map(({ body }, i) => body === '軽い' && !behindOwn(given, i)),
    true,
    true,
  ],
  driver: async (given, observe) => {
    const timers = new ManualTimers();
    const scanner = new GitleaksSecretScanner({
      timeoutMs: TIMEOUT,
      timers,
      workerUrl: new URL('../testing/blocking-worker.ts', import.meta.url),
    });
    const complete = async ({ person, body }: Scan) =>
      (await scanner.scan(body === '重い' ? 'BLOCK' : '本文', person)).complete;
    try {
      const results = given.map(complete);
      // 待つものがない軽い検査は、時刻を進める前に終わる
      await Promise.all(
        results.filter((_, i) => given[i]?.body === '軽い' && !behindOwn(given, i)),
      );
      if (given.some(({ body }) => body === '重い')) {
        await timers.armed();
        // 2 人目の重い検査がまだスレッドを読み込んでいても、上限を過ぎれば同じ結果になる
        timers.advance(TIMEOUT);
      }
      for (const result of results) observe('調べきれた', await result);
      for (const person of PEOPLE) {
        observe('調べきれた', await complete({ person, body: '軽い' }));
      }
    } finally {
      await scanner.close();
    }
  },
  check: (_, trace, expected) =>
    differs(
      '調べきれた',
      'ほかの人を待たせない',
      trace.map((o) => o.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '1 つの列で順に待たせる',
      history: { enumerated: 'A重い→B軽い→B軽い' },
      law: 'ほかの人を待たせない',
      corrupt: (trace) => trace.map((o, i) => (i < 3 ? { ...o, value: false } : o)),
    },
  ],
});
