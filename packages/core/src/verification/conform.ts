import { explore, type Spec, type Step } from './explore.js';

/** 合流する遷移も含め、到達できる各状態からの操作を実装と照合する。各回の実装は遷移前の状態から始める。 */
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
