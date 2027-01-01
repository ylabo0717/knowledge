import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { OperationOutcome, OperationRequest } from '../domain/operation-request.js';
import type { OperationRequestRepository } from '../ports/index.js';
import {
  approveOperationRequest,
  cancelOperationRequest,
  findApprovedRequest,
  listWaitingRequests,
} from './operation-requests.js';

/**
 * 1 つの依頼に起こりうること。「実行」は本人が押してから対象を確かめ直すまでと、確かめ直してから終わるまでに分け、
 * その間にほかの手が割り込めるようにする
 */
const STEPS = [
  '画面 1 で押す',
  '画面 1 の続き',
  '画面 2 で押す',
  '画面 2 の続き',
  '本人が取り消す',
  '別のトークンが取り消す',
  'ほかの人が押す',
  '対象が変わる',
  'トークンが失効する',
  '期限が来る',
  '残しておく時間が終わる',
] as const;
type Step = (typeof STEPS)[number];

/** 手を 1 回ずつ使い、画面ごとに「押す」のあとに「続き」が来る並びを、4 手まで */
const histories: Step[][] = [];
const extend = (steps: Step[]) => {
  if (steps.length > 0) histories.push(steps);
  if (steps.length === 4) return;
  for (const step of STEPS) {
    if (steps.includes(step)) continue;
    if (step === '画面 1 の続き' && !steps.includes('画面 1 で押す')) continue;
    if (step === '画面 2 の続き' && !steps.includes('画面 2 で押す')) continue;
    extend([...steps, step]);
  }
};
extend([]);

/** 外から解ける約束 */
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const createdAt = new Date('2026-12-31T10:00:00+09:00');
const expiresAt = new Date('2026-12-31T10:30:00+09:00');
const keptUntil = new Date('2026-12-31T12:00:00+09:00');

const users = { findById: async (id: string) => ({ id, role: 'member' as const }) };

/** 1 件だけを持つ保存先。約束は packages/adapters の共通テストと同じ */
function oneRequest(now: () => Date) {
  const request: OperationRequest = {
    id: 'r-1',
    userId: 'u-1',
    token: { id: 't-1', name: 'CI', revokedAt: null },
    operation: 'notes.purge',
    input: {},
    createdAt,
    expiresAt,
    saved: { state: 'pending' },
  };
  /** 応答とあとからの読み取りに、書き込みの途中の値が混ざらないよう写して返す */
  const copy = () => ({ ...request, token: { ...request.token } });
  const repository: OperationRequestRepository = {
    create: async () => request,
    find: async (userId) => (userId === request.userId ? copy() : null),
    listWaiting: async (userId, at, limit) => {
      const waiting =
        userId === request.userId &&
        request.saved.state === 'pending' &&
        request.token.revokedAt === null &&
        at < expiresAt;
      return (waiting ? [{ ...copy(), targetId: null }] : []).slice(0, limit);
    },
    cancel: async () => {
      if (request.saved.state === 'pending') request.saved = { state: 'cancelled' };
      return copy();
    },
    start: async () => {
      const waiting = request.saved.state === 'pending' && request.token.revokedAt === null;
      const started = waiting && now() < expiresAt;
      if (started) request.saved = { state: 'running' };
      return { started, request: copy() };
    },
    finish: async (_, outcome) => {
      request.saved = outcome;
    },
    deleteCreatedBefore: async () => 0,
  };
  return { request, repository };
}

/** 本人が実行した依頼として、依頼したトークンに渡すもの */
const approved = { id: 'r-1', owner: { kind: 'session', userId: 'u-1', role: 'member' } };

oracleProperty({
  id: 'operation-requests',
  owns: [
    'src/usecases/operation-requests.ts#approveOperationRequest',
    'src/usecases/operation-requests.ts#cancelOperationRequest',
    'src/usecases/operation-requests.ts#findApprovedRequest',
    'src/usecases/operation-requests.ts#listWaitingRequests',
    'src/domain/operation-request.ts#operationRequestState',
  ],
  law: {
    statement:
      '依頼した操作が動くのは、本人が押し、確かめ直した対象が見たものと同じで、取り消し・失効・期限切れのどれよりも先に始められたときの 1 回だけ。応答と、あとから読む状態は、したことと同じになる。本人が許したものを受け取れるのは、動いたあとの、依頼したトークンだけで、依頼を残しておく時間が終わるまで。待っている依頼として並ぶのは、本人がいま実行できる間だけで、ほかの人には並ばない。',
    authority:
      'issue #232 の「先に整える共通の流れ」 と #225 の「本人の確認を依頼した後に」、issue #561 の完了条件（W03）',
    limits:
      '始めたあとに対象が変わる場合は、実行する操作そのものの照合に任せる。同時に始めたときの DB の動きは保存先の共通テストで確かめる。',
  },
  histories,
  label: (steps) => steps.join('→'),
  model: (steps) => {
    let state = 'pending';
    let target = 1;
    let blocked = false;
    let kept = true;
    let runs = 0;
    const waiting = new Set<number>();
    const answers: string[] = [];
    const shown = () => (state === 'pending' && blocked ? 'expired' : state);
    for (const step of steps) {
      if (step === '画面 1 で押す' || step === '画面 2 で押す') {
        const screen = step === '画面 1 で押す' ? 1 : 2;
        if (shown() === 'pending') waiting.add(screen);
        else answers.push(`${screen}:${shown()}`);
      } else if (step === '画面 1 の続き' || step === '画面 2 の続き') {
        const screen = step === '画面 1 の続き' ? 1 : 2;
        if (!waiting.delete(screen)) continue;
        if (target !== 1) {
          answers.push(`${screen}:changed`);
          continue;
        }
        if (shown() === 'pending') {
          runs += 1;
          state = 'succeeded';
        }
        answers.push(`${screen}:${shown()}`);
      } else if (step === '本人が取り消す') {
        if (shown() === 'pending') state = 'cancelled';
        answers.push(`取り消し:${shown()}`);
      } else if (step === '別のトークンが取り消す' || step === 'ほかの人が押す') {
        answers.push('ない');
      } else if (step === '対象が変わる') {
        target = 2;
      } else {
        blocked = true;
        if (step === '残しておく時間が終わる') kept = false;
      }
    }
    return {
      answers,
      runs,
      state: shown(),
      waiting: shown() === 'pending' ? ['u-1:r-1'] : [],
      received: state === 'succeeded' && kept ? { 't-1': approved } : {},
    };
  },
  driver: async (steps, observe) => {
    let now = createdAt;
    const clock = { now: () => now };
    const { request, repository } = oneRequest(clock.now);
    const deps = { operationRequests: repository, clock };
    const session = (userId: string) => ({ kind: 'session', userId, role: 'member' }) as const;
    let target = 1;
    let runs = 0;
    const answers: string[] = [];
    const say = (who: string, answer: Awaited<ReturnType<typeof approveOperationRequest>>) => {
      const text = answer === null ? 'ない' : answer === 'changed' ? answer : answer.state;
      answers.push(who === '' ? text : `${who}:${text}`);
    };
    /** 画面ごとの、押した応答と、対象の確かめ直しを進める口 */
    const screens = new Map<number, { answer: Promise<void>; go: () => void }>();
    const press = async (screen: number) => {
      const reached = deferred();
      const gate = deferred();
      const answer = approveOperationRequest(deps, session('u-1'), 'r-1', 'v1', {
        current: async () => {
          reached.resolve();
          await gate.promise;
          return `v${target}`;
        },
        run: async (): Promise<OperationOutcome> => {
          runs += 1;
          return { state: 'succeeded', result: null };
        },
      }).then((result) => say(String(screen), result));
      screens.set(screen, { answer, go: gate.resolve });
      await Promise.race([reached.promise, answer]);
    };
    const go = async (screen: number) => {
      const pressed = screens.get(screen);
      pressed?.go();
      await pressed?.answer;
    };
    const act: Record<Step, () => Promise<void> | void> = {
      '画面 1 で押す': () => press(1),
      '画面 1 の続き': () => go(1),
      '画面 2 で押す': () => press(2),
      '画面 2 の続き': () => go(2),
      本人が取り消す: async () =>
        say('取り消し', await cancelOperationRequest(deps, session('u-1'), 'r-1')),
      別のトークンが取り消す: async () =>
        say(
          '',
          await cancelOperationRequest(
            deps,
            { kind: 'token', userId: 'u-1', tokenId: 't-2', scopes: ['notes:write'] },
            'r-1',
          ),
        ),
      ほかの人が押す: async () =>
        say(
          '',
          await approveOperationRequest(deps, session('u-2'), 'r-1', 'v1', {
            current: async () => 'v1',
            run: async () => {
              runs += 1;
              return { state: 'succeeded', result: null };
            },
          }),
        ),
      対象が変わる: () => {
        target = 2;
      },
      トークンが失効する: () => {
        request.token.revokedAt = now;
      },
      期限が来る: () => {
        if (now < expiresAt) now = expiresAt;
      },
      残しておく時間が終わる: () => {
        now = keptUntil;
      },
    };
    try {
      for (const step of steps) await act[step]();
      const last = await cancelOperationRequest(
        {
          ...deps,
          operationRequests: { ...repository, cancel: () => repository.find('u-1', 'r-1') },
        },
        session('u-1'),
        'r-1',
      );
      const listed: string[] = [];
      for (const userId of ['u-1', 'u-2']) {
        for (const { id } of await listWaitingRequests(
          { ...deps, notes: { findDraftHead: async () => null } },
          session(userId),
        ))
          listed.push(`${userId}:${id}`);
      }
      const received: Record<string, unknown> = {};
      for (const [userId, tokenId] of [
        ['u-1', 't-1'],
        ['u-1', 't-2'],
        ['u-2', 't-3'],
      ] as const) {
        const found = await findApprovedRequest(
          { ...deps, users },
          { kind: 'token', userId, tokenId, scopes: ['notes:read'] },
          'r-1',
        );
        if (found !== null) received[tokenId] = { id: found.request.id, owner: found.owner };
      }
      observe('依頼', { answers, runs, state: last?.state, waiting: listed, received });
    } catch (error) {
      observe('依頼', { error: String(error) });
    }
  },
  check: (_, trace, expected) =>
    differs('依頼', '確かめたとおりに 1 回だけ動かす', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '2 つの画面で押すと 2 回動かす',
      history: { enumerated: '画面 1 で押す→画面 2 で押す→画面 1 の続き→画面 2 の続き' },
      law: '確かめたとおりに 1 回だけ動かす',
      corrupt: () => [
        {
          checkpoint: '依頼',
          value: {
            answers: ['1:succeeded', '2:succeeded'],
            runs: 2,
            state: 'succeeded',
            received: { 't-1': approved },
          },
        },
      ],
    },
    {
      name: '取り消した依頼の中身を渡す',
      history: { enumerated: '本人が取り消す' },
      law: '確かめたとおりに 1 回だけ動かす',
      corrupt: () => [
        {
          checkpoint: '依頼',
          value: {
            answers: ['取り消し:cancelled'],
            runs: 0,
            state: 'cancelled',
            received: { 't-1': approved },
          },
        },
      ],
    },
  ],
});
