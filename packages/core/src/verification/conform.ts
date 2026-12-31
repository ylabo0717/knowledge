import { explore, Numbering, type Spec, type Step, tupleKey } from './explore.js';

/** 照合をまとめる単位。選んだ項目と操作の値がすべて同じ遷移は、最初の一度だけ照合する */
export interface CaseKey<S, T> {
  /** 遷移前の状態の、照合に使う項目 */
  before: readonly (keyof S)[];
  /** 遷移の操作。null なら照合を省く */
  operation: (step: T) => unknown;
  /** 遷移後の状態の、照合に使う項目 */
  after: readonly (keyof S)[];
}

/** 照合する 1 件。遷移前の状態と、そこからの遷移 */
export type Case<S, T> = readonly [before: S, step: T];

/**
 * すべての順番をたどり、合流する遷移も含めて、照合する遷移を集める。性質が破れたら、破れるまでの手順を投げる。
 * key を渡すと、同じ照合をまとめる。まとめても、探索はすべての遷移で続ける。
 */
export function collectCases<S extends object, T extends Step<S>>(
  spec: Spec<S, T>,
  key?: CaseKey<S, T>,
): Case<S, T>[] {
  const cases: Case<S, T>[] = [];
  const isNew = key && caseFilter(spec.init, key);
  const result = explore(spec, (before, step, beforeNumbers, afterNumbers) => {
    if (!isNew || isNew(step, beforeNumbers, afterNumbers)) cases.push([before, step]);
  });
  if (!result.ok) throw new Error([result.property, ...result.trace].join('\n'));
  return cases;
}

/** 遷移前の状態から、操作を実装と照合する。 */
export async function conform<S, T>(
  cases: Iterable<Case<S, T>>,
  check: (before: S, step: T) => Promise<void>,
): Promise<void> {
  for (const [before, step] of cases) {
    try {
      await check(before, step);
    } catch (cause) {
      throw new Error(JSON.stringify({ before, step }), { cause });
    }
  }
}

/** まだ照合していない組み合わせの遷移かを調べる。状態の項目は、探索が振った番号で比べる */
function caseFilter<S extends object, T>(init: S, { before, operation, after }: CaseKey<S, T>) {
  const seen = new Set<string>();
  const operations = new Numbering();
  const fields = Object.keys(init);
  const pick = (names: readonly (keyof S)[]) => {
    const at = names.map((name) => fields.indexOf(String(name)));
    return (numbers: readonly number[]) => at.map((i) => numbers[i] as number);
  };
  const pickBefore = pick(before);
  const pickAfter = pick(after);
  return (step: T, beforeNumbers: readonly number[], afterNumbers: readonly number[]) => {
    const value = operation(step);
    if (value === null) return false;
    const id = tupleKey([
      ...pickBefore(beforeNumbers),
      operations.of(value),
      ...pickAfter(afterNumbers),
    ]);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  };
}
