import type { TokenWrite } from './api';

/** トークンの書き込みをまとめて戻す画面（/settings/tokens/{tokenId}/revert）の、期間と件数 */

const HOUR_MS = 60 * 60 * 1000;

const PERIOD_MS = { hour: HOUR_MS, day: 24 * HOUR_MS, week: 7 * 24 * HOUR_MS, all: null };

/** 選べる期間。URL の period に入れる */
export type RevertPeriod = keyof typeof PERIOD_MS;
export const REVERT_PERIODS: readonly RevertPeriod[] = ['hour', 'day', 'week', 'all'];

/** 開いたときの期間。前からの書き込みまで戻さないよう、すべてではなく 24 時間にする */
const DEFAULT_PERIOD: RevertPeriod = 'day';

/** URL の period から期間を決める。知らない値なら既定 */
export const revertPeriod = (value: string | string[] | undefined): RevertPeriod =>
  REVERT_PERIODS.find((period) => period === value) ?? DEFAULT_PERIOD;

export const revertPath = (tokenId: string, period: RevertPeriod = DEFAULT_PERIOD): string =>
  `/settings/tokens/${encodeURIComponent(tokenId)}/revert${period === DEFAULT_PERIOD ? '' : `?period=${period}`}`;

/** この時刻以降の書き込みを戻す。すべてなら null */
export function revertSince(period: RevertPeriod, now: Date): string | null {
  const ms = PERIOD_MS[period];
  return ms === null ? null : new Date(now.getTime() - ms).toISOString();
}

/** どうするか（したか）ごとのノートの数 */
export function countWrites(notes: readonly TokenWrite[]): Record<TokenWrite['action'], number> {
  const count = { restore: 0, trash: 0, republish: 0, keep: 0 };
  for (const { action } of notes) count[action]++;
  return count;
}
