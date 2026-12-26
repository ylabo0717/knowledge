/** 続けて attempts 回失敗したものを、次に試す時刻。delayMinutes（失敗した回数ごとの待ち時間、分）を使い切っていれば null（隔離して、もう試さない） */
export function nextRetryAt(
  delayMinutes: readonly number[],
  attempts: number,
  now: Date,
): Date | null {
  const minutes = delayMinutes[attempts - 1];
  return minutes === undefined ? null : new Date(now.getTime() + minutes * 60_000);
}
