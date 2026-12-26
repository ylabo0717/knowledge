import { vi } from 'vitest';
import { timeouts } from '../../../../vitest.shared';

/**
 * check が投げなくなるまで待ち、その値を返す。React の更新のように、終わりを知らせる口がない処理の結果を待つときだけ使う。
 * vi.waitFor をそのまま使うと 1 秒であきらめ、混んだ CI では正しいコードでも落ちる。上限はテストの上限と同じにして、止まったテストを見つけるためだけに使う
 */
export const until = <T>(check: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(check, { timeout: timeouts.testTimeout });
