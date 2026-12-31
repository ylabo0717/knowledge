import { describe, expect, it } from 'vitest';
import { collectCases, conform } from './conform.js';
import { explore, type Spec, type Step } from './explore.js';

/** init から values のどれかへ 1 手で移れる状態機械 */
const oneStep = <S extends object>(init: S, values: S[]): Spec<S> => ({
  init,
  next: (state) => (state === init ? values.map((s, i) => ({ label: `${i}`, state: s })) : []),
  invariants: {},
});

describe('explore', () => {
  it('値の中身が同じ状態だけを、同じ状態と数える', () => {
    const different = [0, 1, null, true, '', '0', '1', 'null', '[1]', [1], ['1'], [[1]], {}, []];
    const nested = [{ a: 1 }, { a: '1' }, { b: 1 }, { a: { a: 1 } }, { a: null }];
    const values = () => [...different, ...nested].map((value) => ({ value: value as unknown }));
    expect(explore(oneStep({ value: 'はじめ' as unknown }, [...values(), ...values()]))).toEqual({
      ok: true,
      states: 1 + different.length + nested.length,
    });
  });

  it('違う項目に同じ値が入った状態を、別の状態と数える', () => {
    const states = [
      { a: 1, b: 2 },
      { a: 2, b: 1 },
      { a: 1, b: 1 },
      { a: 1, b: 2 },
    ];
    expect(explore(oneStep({ a: 0, b: 0 }, states))).toEqual({ ok: true, states: 4 });
  });

  it.each([
    ['増えた', { a: 0, b: 0, c: 1 }],
    ['減った', { a: 0 }],
    ['入れ替わった', { b: 0, a: 1 }],
  ])('項目が%s状態を、黙って同じ状態と見なさずに失敗する', (_, state) => {
    expect(() => explore(oneStep<object>({ a: 0, b: 0 }, [state]))).toThrow('状態の項目が');
  });

  it('1 つの項目の値の種類が、番号の上限を超えたら、数え違えずに失敗する', () => {
    const upTo = (last: number): Spec<{ n: number }> => ({
      init: { n: 0 },
      next: ({ n }) => (n < last ? [{ label: '', state: { n: n + 1 } }] : []),
      invariants: {},
    });
    expect(explore(upTo(65_535))).toEqual({ ok: true, states: 65_536 });
    expect(() => explore(upTo(65_536))).toThrow('65,536');
  });

  // 0 から始めて、1 足すか 2 足す
  const counter = (over: Partial<Spec<{ n: number }>> = {}): Spec<{ n: number }> => ({
    init: { n: 0 },
    next: ({ n }) => [1, 2].map((by) => ({ label: `+${by}`, state: { n: n + by } })),
    invariants: { small: ({ n }) => n < 5 },
    ...over,
  });

  it('破れた性質と、そこまでのいちばん短い手順を返す', () => {
    expect(explore(counter())).toMatchObject({
      ok: false,
      property: 'small',
      trace: ['+1', '+2', '+2'],
    });
    expect(
      explore(
        counter({
          next: ({ n }) => [
            { label: '+1', state: { n: n + 1 }, ...(n === 2 && { broken: ['step'] }) },
          ],
        }),
      ),
    ).toMatchObject({ ok: false, property: 'step', trace: ['+1', '+1', '+1'] });
  });
});

describe('collectCases', () => {
  type State = { n: number; other: number };
  type Move = Step<State> & { operation: { by: number } | null };
  /** n を 1 か 2 増やす。other は照合に関わらない項目で、照合を省く遷移だけが変える */
  const spec: Spec<State, Move> = {
    init: { n: 0, other: 0 },
    next: ({ n, other }) => [
      ...(n < 2
        ? [1, 2].map((by) => ({ label: `+${by}`, state: { n: n + by, other }, operation: { by } }))
        : []),
      ...(other < 3 ? [{ label: 'other', state: { n, other: other + 1 }, operation: null }] : []),
    ],
    invariants: {},
  };
  const show = (cases: ReturnType<typeof collectCases<State, Move>>) =>
    cases.map(([before, step]) => `${before.n}/${before.other} ${step.label}`);

  it('key を渡さなければ、合流する遷移も含めて、すべての遷移を集める', () => {
    // n は 0〜3 の 4 通り、other も 4 通り。n < 2 の 8 状態から 2 つずつと、other < 3 の 12 状態から 1 つずつ
    expect(show(collectCases(spec))).toHaveLength(8 * 2 + 12);
  });

  it('key の項目と操作が同じ遷移は、最初の 1 つだけを集め、操作のない遷移は集めない', () => {
    const cases = collectCases(spec, {
      before: ['n'],
      operation: (step) => step.operation,
      after: ['n'],
    });
    expect(show(cases)).toEqual(['0/0 +1', '0/0 +2', '1/0 +1', '1/0 +2']);
  });

  it('遷移前・操作・遷移後のどれか 1 つでも違えば、別の照合として集める', () => {
    const at = (before: number, by: number, after: number) => ({ before, by, after });
    const wanted = [at(0, 1, 1), at(0, 2, 1), at(0, 1, 2), at(1, 1, 2)];
    const cases = collectCases<State, Move>(
      {
        init: { n: 0, other: 0 },
        next: ({ n }) =>
          [...wanted, ...wanted]
            .filter(({ before }) => before === n)
            .map(({ by, after }) => ({
              label: `${by} で ${after}`,
              state: { n: after, other: 0 },
              operation: { by },
            })),
        invariants: {},
      },
      { before: ['n'], operation: (step) => step.operation, after: ['n'] },
    );
    expect(show(cases)).toEqual(['0/0 1 で 1', '0/0 2 で 1', '0/0 1 で 2', '1/0 1 で 2']);
  });

  it('性質が破れたら、手順を付けて失敗する', () => {
    expect(() => collectCases({ ...spec, invariants: { small: ({ n }) => n < 3 } })).toThrow(
      'small\n+1\n+2',
    );
  });
});

describe('conform', () => {
  it('照合が食い違ったら、遷移前の状態と遷移を付けて失敗する', async () => {
    const step = { label: '+1', state: { n: 1 } };
    const checked: unknown[] = [];
    await expect(
      conform([[{ n: 0 }, step]], async (...args) => {
        checked.push(args);
        throw new Error('違う');
      }),
    ).rejects.toThrow(JSON.stringify({ before: { n: 0 }, step }));
    expect(checked).toEqual([[{ n: 0 }, step]]);
  });
});
