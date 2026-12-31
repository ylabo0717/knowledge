/**
 * 小さな状態機械を幅優先ですべてたどる検査器（明示的な状態の列挙によるモデル検査）。
 * 幅優先なので、見つかった反例はいちばん短い手順になる。
 */

export interface Step<S> {
  /** 手順の説明（反例の表示に使う） */
  label: string;
  state: S;
  /** この遷移そのものが破った性質の名前 */
  broken?: string[];
}

export interface Spec<S, T extends Step<S> = Step<S>> {
  init: S;
  next(state: S): T[];
  /** すべての到達可能な状態で成り立つべき性質 */
  invariants: Record<string, (state: S) => boolean>;
}

export type ExploreResult =
  { ok: true; states: number } | { ok: false; states: number; property: string; trace: string[] };

/** 状態の項目ごとの値に振った番号。項目の並びは、はじめの状態の項目の順 */
type Numbers = readonly number[];

/**
 * 値に、出てきた順の番号を振る。番号が同じなら、JSON にして同じ値。
 * 状態の全体を毎回 JSON にして比べると、その文字列を作る時間と調べる時間が、検査の時間のほとんどになる
 */
export class Numbering {
  private readonly numbers = new Map<unknown, number>();

  of(value: unknown): number {
    // 文字列も JSON にする。そのままだと、文字列 '[1]' と配列 [1] を取り違える
    const key =
      typeof value === 'string' || (typeof value === 'object' && value !== null)
        ? JSON.stringify(value)
        : value;
    const known = this.numbers.get(key);
    if (known !== undefined) return known;
    const number = this.numbers.size;
    // tupleKey は番号を 1 文字にするので、文字の番号の上限を超えると、違う値が同じになる
    if (number > 0xffff) throw new Error('1 つの項目の値の種類が 65,536 を超えた');
    this.numbers.set(key, number);
    return number;
  }
}

/** 番号の並びを短い文字列にする。長さが同じ並びどうしなら、同じ文字列になるのは同じ並びだけ */
export const tupleKey = (numbers: Numbers) => String.fromCharCode(...numbers);

interface Visited<S> {
  state: S;
  values: unknown[];
  numbers: Numbers;
  /** ここに初めて来た遷移。はじめの状態なら null */
  from: { visited: Visited<S>; label: string } | null;
}

/** onStep は、合流する遷移も含めて、たどった遷移を 1 つずつ受け取る */
export function explore<S extends object, T extends Step<S>>(
  spec: Spec<S, T>,
  onStep?: (before: S, step: T, beforeNumbers: Numbers, afterNumbers: Numbers) => void,
  maxStates = 2_000_000,
): ExploreResult {
  const fields = Object.keys(spec.init);
  const numberings = fields.map(() => new Numbering());
  const visit = (state: S, from: Visited<S>['from']): Visited<S> => {
    const names = Object.keys(state);
    // 値を並びの順で比べるので、項目の増減や並びの違いがあると、違う状態を同じと見なしてしまう
    if (names.length !== fields.length || names.some((name, i) => name !== fields[i]))
      throw new Error('状態の項目が、はじめの状態と違う');
    const values = Object.values(state);
    const near = from?.visited;
    const numbers = numberings.map((numbering, i) =>
      // 遷移で変わらなかった項目は、同じ値を指しているので番号も同じ
      near && values[i] === near.values[i] ? (near.numbers[i] as number) : numbering.of(values[i]),
    );
    return { state, values, numbers, from };
  };
  const seen = new Set<string>();
  const traceTo = ({ from }: Visited<S>, last?: string) => {
    const labels: string[] = last ? [last] : [];
    for (let f = from; f; f = f.visited.from) labels.unshift(f.label);
    return labels;
  };
  const check = (visited: Visited<S>) => {
    for (const [name, holds] of Object.entries(spec.invariants)) {
      if (!holds(visited.state))
        return { ok: false as const, states: seen.size, property: name, trace: traceTo(visited) };
    }
    return null;
  };

  const init = visit(spec.init, null);
  seen.add(tupleKey(init.numbers));
  const first = check(init);
  if (first) return first;

  let frontier = [init];
  while (frontier.length > 0) {
    const nextFrontier: Visited<S>[] = [];
    for (const before of frontier) {
      for (const step of spec.next(before.state)) {
        if (step.broken && step.broken.length > 0) {
          return {
            ok: false,
            states: seen.size,
            property: step.broken.join(', '),
            trace: traceTo(before, step.label),
          };
        }
        const visited = visit(step.state, { visited: before, label: step.label });
        onStep?.(before.state, step, before.numbers, visited.numbers);
        const key = tupleKey(visited.numbers);
        if (seen.has(key)) continue;
        seen.add(key);
        const failed = check(visited);
        if (failed) return failed;
        nextFrontier.push(visited);
        if (seen.size > maxStates) throw new Error(`状態数が上限 ${maxStates} を超えた`);
      }
    }
    frontier = nextFrontier;
  }
  return { ok: true, states: seen.size };
}
