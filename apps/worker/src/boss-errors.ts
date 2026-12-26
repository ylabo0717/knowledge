import { getLogger } from '@knowledge/logger';
import type { PgBoss } from 'pg-boss';

/** 同じエラーを 1 行にまとめる時間 */
const REPEAT_WINDOW_MS = 60_000;

/** 同じエラーか。pg-boss は、どのキューのどのワーカーで起きたかをエラーの文の後ろに付けるので、除いて比べる */
const causeOf = ({ message }: Error) => message.replace(/ \(Queue: [^()]*\)$/, '');

/**
 * pg-boss のエラーをログに書く。DB が止まっている間は、キューごとのワーカーが同じエラーを数秒おきに送り続けるので、
 * 初めの 1 回はすぐ書き、続きは 1 分ごとに回数だけを足して 1 行にする。まとめないと、一晩でログの上限を使い切り、止まり始めの記録が消える
 */
export function logBossErrors(boss: PgBoss): void {
  const logger = getLogger(['worker']);
  /** まとめている途中のエラーの、省いた数と最後の 1 つ */
  const repeats = new Map<string, { count: number; last: Error }>();
  const watch = (cause: string) => {
    setTimeout(() => {
      const repeat = repeats.get(cause);
      if (repeat === undefined || repeat.count === 0) {
        repeats.delete(cause);
        return;
      }
      logger.error('pg-boss の同じエラーが、1 分の間にあと {repeated} 回あった', {
        repeated: repeat.count,
        error: repeat.last,
      });
      repeat.count = 0;
      watch(cause);
    }, REPEAT_WINDOW_MS);
  };
  boss.on('error', (error) => {
    const cause = causeOf(error);
    const repeat = repeats.get(cause);
    if (repeat !== undefined) {
      repeat.count++;
      repeat.last = error;
      return;
    }
    repeats.set(cause, { count: 0, last: error });
    logger.error('pg-boss のエラー', { error });
    watch(cause);
  });
}
