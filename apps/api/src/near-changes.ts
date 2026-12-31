import { diffLine } from '@knowledge/contract';
import { z } from 'zod';

type DiffLine = z.output<typeof diffLine>;
/** 変わった行の近くの 1 行か、省いた行の数 */
export const nearLine = z.union([
  diffLine,
  z.object({
    op: z.literal('skipped'),
    /** 省いた、両方の版にある行の数 */
    count: z.number().int(),
  }),
]);

/** 変わった行の前後に残す、変わっていない行の数 */
const DIFF_CONTEXT = 3;

/** 変わった行から離れた行を数だけにする。残すと、1 行の違いを読むだけでも全文を超える量が AI に渡る */
export function nearChanges(lines: DiffLine[]): z.output<typeof nearLine>[] {
  const shown = lines.map(() => false);
  lines.forEach(({ op }, i) => {
    if (op !== 'equal') shown.fill(true, Math.max(0, i - DIFF_CONTEXT), i + DIFF_CONTEXT + 1);
  });
  const near: z.output<typeof nearLine>[] = [];
  lines.forEach((line, i) => {
    const last = near.at(-1);
    if (shown[i]) near.push(line);
    else if (last?.op === 'skipped') last.count++;
    else near.push({ op: 'skipped', count: 1 });
  });
  return near;
}
