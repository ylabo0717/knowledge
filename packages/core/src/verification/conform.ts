import { explore, type Spec, type Step } from './explore.js';

/**
 * 合流する遷移も含め、遷移前の状態から操作を実装と照合する。
 * key を渡すと、null の遷移は照合を省き、同じキーは最初の一度だけ照合する。探索はどちらも続ける。
 */
export async function conform<S, T extends Step<S>>(
  spec: Spec<S, T>,
  check: (before: S, step: T) => Promise<void>,
  key?: (before: S, step: T) => string | null,
): Promise<void> {
  const seen = new Set<string>();
  const cases: [S, T][] = [];
  const result = explore({
    ...spec,
    next(state: S) {
      const steps = spec.next(state);
      for (const step of steps) {
        if (key) {
          const id = key(state, step);
          if (id === null || seen.has(id)) continue;
          seen.add(id);
        }
        cases.push([state, step]);
      }
      return steps;
    },
  });
  if (!result.ok) throw new Error([result.property, ...result.trace].join('\n'));
  for (const [before, step] of cases) {
    try {
      await check(before, step);
    } catch (cause) {
      throw new Error(JSON.stringify({ before, step }), { cause });
    }
  }
}
