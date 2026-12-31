import { ORPCError } from '@orpc/client';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { saveSuccessor, successorQueue } from './successor';

const histories = [];
for (const id of ['a', 'b', 'c']) {
  for (const target of ['a', 'b', 'c']) {
    if (id === target) continue;
    for (const revision of [null, 1, 2]) {
      for (const response of ['保存', '印なし', '差し替え', '競合', '通信断', '循環'] as const) {
        if (response === '差し替え' && !revision) continue;
        const previews = response === '競合' && revision ? ['最新', '空', '失敗'] : ['なし'];
        for (const preview of previews) histories.push({ id, target, revision, response, preview });
      }
    }
  }
}

oracleProperty({
  id: 'successor-request',
  owns: ['lib/successor.ts#saveSuccessor'],
  law: {
    statement:
      '表示した相手と版に対してだけ操作する。候補の競合だけで抜粋を取り直し、取得できなくても更新と選び直しを知らせる。',
    authority: '#448 と #358 R10・R11、#369 の再選択と読み込み失敗',
    limits: '異なる3件のIDと公開版1、2。削除の連打と応答の順序は画面テストで確かめる。',
  },
  histories,
  label: ({ id, target, revision, response, preview }) =>
    [id, target, revision, response, preview].join('/'),
  model: ({ id, target, revision, response, preview }) => {
    const outcomes = {
      差し替え: ['replaced', 'SUCCESSOR_CHANGED'],
      保存: revision ? ['chosen', '新版'] : ['removed'],
      印なし: ['unmarked'],
      競合: revision
        ? ['republished', preview === '最新' ? '抜粋' : null]
        : ['failed', 'SUCCESSOR_CHANGED'],
      通信断: ['failed', '通信断'],
      循環: ['failed', 'SUCCESSOR_CYCLE'],
    };
    return {
      operation: revision
        ? [id, target, revision, revision === 1 ? 'old' : null]
        : [id, target, null],
      reads: preview === 'なし' ? [] : [target],
      outcome: outcomes[response],
    };
  },
  driver: async ({ id, target, revision, response, preview }, observe) => {
    let operation: unknown;
    const reads: string[] = [];
    const api = {
      changeStatus: async (input: {
        id: string;
        successorId: string | null;
        expectedSuccessorId?: string | null;
        successorRevision?: number;
      }) => {
        operation =
          input.successorId === null
            ? [input.id, input.expectedSuccessorId, null]
            : [input.id, input.successorId, input.successorRevision, input.expectedSuccessorId];
        if (response === '通信断') throw new TypeError('通信断');
        if (response === '差し替え')
          throw new ORPCError('SUCCESSOR_CHANGED', {
            status: 409,
            defined: true,
            data: { reason: 'link' },
          });
        if (response === '競合')
          throw new ORPCError('SUCCESSOR_CHANGED', { status: 409, defined: true });
        if (response === '循環')
          throw new ORPCError('SUCCESSOR_CYCLE', { status: 422, defined: true });
        if (response === '印なし') return { status: 'normal', successor: null };
        return {
          status: 'outdated',
          successor: input.successorId ? { id: input.successorId, title: '新版' } : null,
        };
      },
      linkPreviews: async ({ ids }: { ids: string[] }) => {
        reads.push(...ids);
        if (preview === '失敗') throw new Error('抜粋取得失敗');
        return {
          notes: preview === '最新' ? [{ id: target, title: '別の題', excerpt: '抜粋' }] : [],
        };
      },
    };
    let outcome: unknown;
    try {
      const result = await saveSuccessor(
        api as unknown as Parameters<typeof saveSuccessor>[0],
        id,
        revision
          ? { id: target, revision, expectedSuccessorId: revision === 1 ? 'old' : null }
          : target,
      );
      switch (result.kind) {
        case 'republished':
          outcome = [result.kind, result.preview?.excerpt ?? null];
          break;
        case 'chosen':
          outcome = [result.kind, result.title];
          break;
        case 'replaced':
        case 'failed':
          outcome = [
            result.kind,
            result.error instanceof ORPCError
              ? result.error.code
              : String((result.error as Error).message),
          ];
          break;
        default:
          outcome = [result.kind];
      }
    } catch (error) {
      outcome = { threw: String(error) };
    }
    observe('送信', { operation, reads, outcome });
  },
  check: (_, trace, expected) => differs('送信', '操作と結果', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '選んだ版が抜ける',
      history: { enumerated: 'a/b/1/保存/なし' },
      law: '操作と結果',
      corrupt: () => [
        {
          checkpoint: '送信',
          value: { operation: ['a', 'b', null, 'old'], reads: [], outcome: ['chosen', '新版'] },
        },
      ],
    },
    {
      name: '外す相手が抜ける',
      history: { enumerated: 'a/b//保存/なし' },
      law: '操作と結果',
      corrupt: () => [
        {
          checkpoint: '送信',
          value: { operation: ['a', null, null], reads: [], outcome: ['removed'] },
        },
      ],
    },
    {
      name: '抜粋の読み込み失敗で競合が消える',
      history: { enumerated: 'a/b/2/競合/失敗' },
      law: '操作と結果',
      corrupt: () => [
        {
          checkpoint: '送信',
          value: {
            operation: ['a', 'b', 2, null],
            reads: ['b'],
            outcome: ['failed', '抜粋取得失敗'],
          },
        },
      ],
    },
  ],
});

oracleProperty({
  id: 'successor-sequence',
  owns: ['lib/successor.ts#successorQueue'],
  law: {
    statement:
      '続けて選んだときは、同じ画面の保存に成功した案内先だけを引き継ぐ。後から別の画面で変更されたら上書きしない。',
    authority: '#448',
    limits:
      '先の保存中に選択か削除を確定し、応答後に改めて選ぶ。実際の同時更新はPostgreSQLとブラウザで確認。',
  },
  histories: (['選択', '削除', '通信断'] as const).flatMap((first) =>
    [false, true].flatMap((other) => [false, true].map((remove) => ({ first, other, remove }))),
  ),
  label: ({ first, other, remove }) => [first, other, remove].join('/'),
  model: ({ first, other, remove }) => {
    const own = first === '選択' ? 'a' : first === '削除' ? null : 'old';
    const blocked = other || (remove && own !== 'old');
    return {
      expected: ['old', remove ? 'old' : own, 'fresh'],
      saved: blocked ? (other ? 'c' : own) : remove ? null : 'b',
      shown: blocked ? (remove ? 'failed' : 'replaced') : remove ? 'removed' : 'chosen',
      firstShown: false,
      last: 'chosen',
    };
  },
  driver: async ({ first, other, remove }, observe) => {
    let current: string | null = 'old';
    const expected: unknown[] = [];
    const api = {
      changeStatus: async (input: {
        successorId: string | null;
        expectedSuccessorId: string | null;
      }) => {
        expected.push(input.expectedSuccessorId);
        if (expected.length === 1 && first === '通信断') throw new TypeError('通信断');
        if (expected.length === 2 && other) current = 'c';
        if (input.expectedSuccessorId !== current)
          throw new ORPCError('SUCCESSOR_CHANGED', {
            status: 409,
            defined: true,
            data: { reason: 'link' },
          });
        current = input.successorId;
        return { status: 'outdated', successor: current ? { id: current, title: current } : null };
      },
    };
    try {
      const save = successorQueue(api as unknown as Parameters<typeof successorQueue>[0], 'root');
      const pick = (id: string, expectedSuccessorId: string) => ({
        id,
        revision: 1,
        expectedSuccessorId,
      });
      const start = save(first === '削除' ? 'old' : pick('a', 'old'));
      await Promise.resolve();
      const end = save(remove ? 'old' : pick('b', 'old'));
      const [prior, latest] = await Promise.all([start, end]);
      const saved = current;
      current = 'fresh';
      const last = await save(pick('d', 'fresh'));
      observe('保存', {
        expected,
        saved,
        shown: latest?.kind,
        firstShown: prior !== undefined,
        last: last?.kind,
      });
    } catch (error) {
      observe('保存', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('保存', '連続操作', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '直前の保存が別画面の変更になる',
      history: { enumerated: '選択/false/false' },
      law: '連続操作',
      corrupt: () => [
        {
          checkpoint: '保存',
          value: {
            expected: ['old', 'old', 'fresh'],
            saved: 'a',
            shown: 'replaced',
            firstShown: false,
            last: 'chosen',
          },
        },
      ],
    },
  ],
});
