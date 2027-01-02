import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { DueWebhook, WebhookClaim, WebhookSendResult } from '../ports/index.js';
import { deliverWebhooks, type WebhookDeps } from './webhooks.js';

/**
 * 手。「回」は、ジョブ処理（1 つ目と、重なって動く 2 つ目）が 1 秒おきに回す配信の番が来ること。前の回が終わっていなければ、番は飛ぶ（repeat と同じ）。
 * 「落ちる」は、1 つ目のジョブ処理が送っている途中で落ちて起動し直すこと。
 * 「1 分待つ」では、返事を待っていた送信が 10 秒で時間切れになってから、さらに 1 分たつ
 */
const MOVES = [
  '変更',
  '回',
  '2 つ目の回',
  'A に届く',
  'B に届く',
  'B が断る',
  '落ちる',
  '1 分待つ',
] as const;
type Move = (typeof MOVES)[number];

const sequences = (length: number): Move[][] =>
  length === 0 ? [[]] : sequences(length - 1).flatMap((s) => MOVES.map((m) => [...s, m]));

const NAMES = ['A', 'B'] as const;
type Name = (typeof NAMES)[number];
const START = Date.parse('2027-01-01T00:00:00Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;

const sentTo = (name: string, seq: number) => `${name} へ ${seq} までを送る`;
const deliveredTo = (name: string, seq: number) => `${name} へ ${seq} まで届いた`;
const failedTo = (name: string, attempts: number, reason: string, next: number) =>
  `${name} へ届かない（${attempts} 回目・${reason}・次は ${(next - START) / SECOND} 秒）`;

/** ジョブ処理がログに書く、1 つの送信の結果 */
const reported = (failure: string | null) => `結果: ${failure ?? '届いた'}`;

/** 手ごとに起きるはずのこと */
function expectedOf(moves: Move[]): string[][] {
  let now = START;
  let latest = 0;
  const targets = new Map(
    NAMES.map((name) => [
      name,
      {
        /** 知らせ終えた変更 */
        told: -1,
        failures: 0,
        waitsUntil: 0,
        /** 返事を待っている変更と、送ったジョブ処理。落ちていれば送った側がいない */
        awaiting: null as { seq: number; by: 1 | 2 | null } | null,
      },
    ]),
  );
  return moves.map((move) => {
    const happened: string[] = [];
    const answer = (name: Name, refusal: string | null) => {
      const target = targets.get(name);
      if (!target?.awaiting || target.awaiting.by === null) return;
      const { seq } = target.awaiting;
      target.awaiting = null;
      if (refusal === null) {
        Object.assign(target, { told: seq, failures: 0, waitsUntil: 0 });
        happened.push(deliveredTo(name, seq), reported(null));
      } else {
        target.failures++;
        // 1・2・4 … 分と倍にあける。この長さの手では、60 分で頭打ちになるまで続かない
        target.waitsUntil = now + 2 ** (target.failures - 1) * MINUTE;
        const failure = failedTo(name, target.failures, refusal, target.waitsUntil);
        happened.push(failure, reported(failure));
      }
    };
    if (move === '変更') latest++;
    if (move === '回' || move === '2 つ目の回') {
      for (const [name, target] of targets) {
        if (target.awaiting || target.told === latest || target.waitsUntil > now) continue;
        target.awaiting = { seq: latest, by: move === '回' ? 1 : 2 };
        happened.push(sentTo(name, latest));
      }
    }
    if (move === 'A に届く') answer('A', null);
    if (move === 'B に届く') answer('B', null);
    if (move === 'B が断る') answer('B', 'HTTP_500');
    if (move === '落ちる') {
      for (const { awaiting } of targets.values()) if (awaiting?.by === 1) awaiting.by = null;
    }
    if (move === '1 分待つ') {
      now += 10 * SECOND;
      for (const name of NAMES) answer(name, 'TIMEOUT');
      for (const target of targets.values()) target.awaiting = null;
      now += MINUTE;
    }
    return happened.sort();
  });
}

/** 接続口の約束（WebhookRepository の claimDue と、届いたか届かなかったかの記録）を守る保存先 */
function storeOf(names: readonly string[], happened: (what: string) => void) {
  const rows = names.map((id) => ({
    id,
    seq: null as number | null,
    attempts: 0,
    nextAttemptAt: null as Date | null,
    sendingUntil: null as Date | null,
  }));
  const rowOf = (id: string) => rows.find((row) => row.id === id) as (typeof rows)[number];
  return {
    claimDue: async (latestSeq: number, now: Date, until: Date): Promise<DueWebhook[]> => {
      const due = rows.filter(
        ({ seq, nextAttemptAt, sendingUntil }) =>
          (seq === null || seq < latestSeq) &&
          (nextAttemptAt === null || nextAttemptAt <= now) &&
          (sendingUntil === null || sendingUntil <= now),
      );
      return due.map((row) => {
        row.sendingUntil = until;
        return {
          id: row.id,
          claimedUntil: until,
          url: row.id,
          secrets: ['whsec_x'],
          attempts: row.attempts,
        };
      });
    },
    recordDelivered: async ({ id, claimedUntil }: WebhookClaim, seq: number) => {
      const row = rowOf(id);
      Object.assign(row, { seq, attempts: 0, nextAttemptAt: null });
      if (row.sendingUntil?.getTime() === claimedUntil.getTime()) row.sendingUntil = null;
      happened(deliveredTo(id, seq));
    },
    recordFailed: async (
      { id, claimedUntil }: WebhookClaim,
      _seq: number,
      failure: { attempts: number; reason: string; nextAttemptAt: Date },
    ) => {
      const { attempts, nextAttemptAt } = failure;
      const row = rowOf(id);
      if (row.sendingUntil?.getTime() !== claimedUntil.getTime()) return;
      Object.assign(row, { attempts, nextAttemptAt, sendingUntil: null });
      happened(failedTo(id, attempts, failure.reason, nextAttemptAt.getTime()));
    },
  } satisfies WebhookDeps['webhooks'];
}

/** 待っている約束の続きを、どれも進まなくなるまで進める */
const settle = async () => {
  for (let i = 0; i < 30; i++) await null;
};

oracleProperty({
  id: 'webhook-delivery-order',
  owns: ['src/usecases/webhooks.ts#deliverWebhooks', 'src/usecases/webhooks.ts#deliverTo'],
  law: {
    statement:
      'どの順で返事が来ても、返事を待っておらず、送り直しの時刻も待っていない送り先には、いちばん新しい変更までの知らせを次の回で送る。同じ送り先へ同時に送るのは、ジョブ処理が 2 つ動いていても 1 つまでで、届いた変更をもう一度知らせない。送っている途中でジョブ処理が落ちたら、しばらくしてから送り直す。',
    authority: 'issue #696、deliverWebhooks のコメント、リリース前の確認の X5（ジョブ処理を 2 つ）',
    limits:
      '送り先は 2 つ、自由な手は、最初の回のあとの 4 つ。そのあとに 1 分待ち、もう 1 回配る。DB での取り合いは接続口の共通テスト、止めるときに待つことは worker の repeat の検査で確かめる。',
  },
  histories: sequences(4).map((moves): Move[] => ['回', ...moves, '1 分待つ', '回']),
  label: (moves) => moves.join('→'),
  model: expectedOf,
  driver: async (moves, observe) => {
    let now = START;
    let latest = 0;
    let happened: string[] = [];
    const store = storeOf(NAMES, (what) => happened.push(what));
    const waiting: { name: string; by: 1 | 2; answer: (result: WebhookSendResult) => void }[] = [];
    const running = { 1: false, 2: false };
    const turn = (by: 1 | 2) => {
      if (running[by]) return;
      running[by] = true;
      void deliverWebhooks({
        notes: { latestChangeSeq: async () => latest },
        webhooks: store,
        sender: {
          send: ({ url: name }, { id }) => {
            happened.push(sentTo(name, Number(id.replace(`msg_${name}_`, ''))));
            return new Promise((answer) => waiting.push({ name, by, answer }));
          },
        },
        outbound: { allows: () => true },
        clock: { now: () => new Date(now) },
      })
        .then((sending) => {
          for (const sent of sending) {
            void sent.then((failure) => {
              if (failure === null) return happened.push(reported(null));
              const { id, attempts, reason, nextAttemptAt } = failure;
              return happened.push(
                reported(failedTo(id, attempts, reason, nextAttemptAt.getTime())),
              );
            });
          }
        })
        .catch((error) => happened.push(String(error)))
        .then(() => {
          running[by] = false;
        });
    };
    const answer = async (name: string, result: WebhookSendResult) => {
      const at = waiting.findIndex((sent) => sent.name === name);
      if (at !== -1) waiting.splice(at, 1)[0]?.answer(result);
      await settle();
    };
    const failed = (reason: 'HTTP_500' | 'TIMEOUT') =>
      ({ kind: 'failed', reason, code: null }) as const;
    for (const move of moves) {
      happened = [];
      if (move === '変更') latest++;
      if (move === '回') turn(1);
      if (move === '2 つ目の回') turn(2);
      if (move === 'A に届く') await answer('A', { kind: 'delivered' });
      if (move === 'B に届く') await answer('B', { kind: 'delivered' });
      if (move === 'B が断る') await answer('B', failed('HTTP_500'));
      if (move === '落ちる') {
        waiting.splice(0, waiting.length, ...waiting.filter(({ by }) => by === 2));
        running[1] = false;
      }
      if (move === '1 分待つ') {
        now += 10 * SECOND;
        for (const { name } of [...waiting]) await answer(name, failed('TIMEOUT'));
        now += MINUTE;
      }
      await settle();
      observe(move, happened.sort());
    }
  },
  check: (_, trace, expected) =>
    differs(
      '起きたこと',
      '知らせの順番',
      trace.map(({ value }) => value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '返事の遅い送り先があると、次の変更をほかの送り先へ知らせない',
      history: { enumerated: '回→B に届く→変更→回→変更→1 分待つ→回' },
      law: '知らせの順番',
      corrupt: (trace) => trace.map((o, i) => (i === 3 ? { ...o, value: [] } : o)),
    },
    {
      name: '返事を待っている送り先へ、もう 1 つ送る',
      history: { enumerated: '回→変更→2 つ目の回→変更→変更→1 分待つ→回' },
      law: '知らせの順番',
      corrupt: (trace) =>
        trace.map((o, i) => (i === 2 ? { ...o, value: [sentTo('A', 1), sentTo('B', 1)] } : o)),
    },
  ],
});
