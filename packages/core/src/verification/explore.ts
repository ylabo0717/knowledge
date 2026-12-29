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

export function explore<S>(spec: Spec<S>, maxStates = 2_000_000): ExploreResult {
  const key = (s: S) => JSON.stringify(s);
  const parent = new Map<string, { from: string; label: string } | null>();
  const traceTo = (k: string, last?: string) => {
    const labels: string[] = last ? [last] : [];
    for (let p = parent.get(k); p; p = parent.get(p.from)) labels.unshift(p.label);
    return labels;
  };
  const check = (s: S, k: string) => {
    for (const [name, holds] of Object.entries(spec.invariants)) {
      if (!holds(s))
        return { ok: false as const, states: parent.size, property: name, trace: traceTo(k) };
    }
    return null;
  };

  const initKey = key(spec.init);
  parent.set(initKey, null);
  const first = check(spec.init, initKey);
  if (first) return first;

  let frontier: [S, string][] = [[spec.init, initKey]];
  while (frontier.length > 0) {
    const nextFrontier: [S, string][] = [];
    for (const [state, k] of frontier) {
      for (const step of spec.next(state)) {
        if (step.broken && step.broken.length > 0) {
          return {
            ok: false,
            states: parent.size,
            property: step.broken.join(', '),
            trace: traceTo(k, step.label),
          };
        }
        const nk = key(step.state);
        if (parent.has(nk)) continue;
        parent.set(nk, { from: k, label: step.label });
        const failed = check(step.state, nk);
        if (failed) return failed;
        nextFrontier.push([step.state, nk]);
        if (parent.size > maxStates) throw new Error(`状態数が上限 ${maxStates} を超えた`);
      }
    }
    frontier = nextFrontier;
  }
  return { ok: true, states: parent.size };
}
