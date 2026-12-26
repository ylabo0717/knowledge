import { EventEmitter } from 'node:events';
import { setupLogger } from '@knowledge/logger';
import type { PgBoss } from 'pg-boss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logBossErrors } from './boss-errors.js';

describe('logBossErrors', () => {
  /** 書いたログの、文とエラーの文（ワーカーの名前を除く）と省いた数 */
  let lines: { message: string; error: string; repeated?: number }[];
  let boss: EventEmitter;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubEnv('NODE_ENV', 'production');
    lines = [];
    vi.spyOn(console, 'error').mockImplementation((line) => {
      const { message, properties } = JSON.parse(String(line));
      lines.push({
        message,
        error: properties.error.message.replace(/, Worker: .*/, ''),
        ...(properties.repeated && { repeated: properties.repeated }),
      });
    });
    setupLogger();
    boss = new EventEmitter();
    logBossErrors(boss as unknown as PgBoss);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** pg-boss のワーカーと同じく、キューとワーカーの名前を後ろに付けたエラーを送る */
  const fail = (reason: string, queue: string) => {
    boss.emit('error', new Error(`${reason} (Queue: ${queue}, Worker: ${crypto.randomUUID()})`));
  };

  it('初めてのエラーはすぐ書き、どのキューで起きても同じエラーは 1 分に 1 行にまとめて、省いた数を書く', () => {
    for (const queue of ['a', 'b', 'a']) fail('DB につながらない', queue);
    expect(lines).toEqual([
      {
        message: 'pg-boss のエラー',
        error: 'DB につながらない (Queue: a',
      },
    ]);

    vi.advanceTimersByTime(59_999);
    fail('DB につながらない', 'b');
    expect(lines).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(lines.slice(1)).toEqual([
      {
        message: 'pg-boss の同じエラーが、1 分の間にあと 3 回あった',
        error: 'DB につながらない (Queue: b',
        repeated: 3,
      },
    ]);

    // 続いている間は、1 分ごとに省いた数だけを書く
    fail('DB につながらない', 'a');
    vi.advanceTimersByTime(60_000);
    expect(lines.slice(2)).toEqual([
      {
        message: 'pg-boss の同じエラーが、1 分の間にあと 1 回あった',
        error: 'DB につながらない (Queue: a',
        repeated: 1,
      },
    ]);
  });

  it('1 分のあいだ起きなければ終わったとみなし、また起きたらすぐ書く', () => {
    fail('DB につながらない', 'a');
    vi.advanceTimersByTime(60_000);
    expect(lines).toHaveLength(1);

    fail('DB につながらない', 'a');
    expect(lines.map((line) => line.message)).toEqual(['pg-boss のエラー', 'pg-boss のエラー']);
  });

  it('違うエラーは、まとめている間でもすぐ書く', () => {
    fail('DB につながらない', 'a');
    fail('権限がない', 'a');
    expect(lines.map((line) => line.error)).toEqual([
      'DB につながらない (Queue: a',
      '権限がない (Queue: a',
    ]);
  });
});
