/**
 * 時間の上限に使う時計とタイマー。worker スレッドの処理を時間で打ち切る実装が受け取る。
 * テストは手で進めるもの（testing/manual-timers.ts）に差し替え、機械の速さに左右されずに上限の振る舞いを確かめる
 */
export interface Timers {
  /** いまの時刻（ミリ秒） */
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realTimers: Timers = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
