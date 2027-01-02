import type { VisibilitySource } from './visible-time';

/** 最後の操作からこの時間を過ぎたら、画面が前面にあっても見ていないとみなす */
export const IDLE_AFTER_MS = 60_000;

/** 人が画面の前にいると分かる操作 */
export const ACTIVITY = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchmove', 'scroll'];

/** 見えているかと、人の操作を知らせるもの。ブラウザーでは document を渡す */
export interface AttentionSource extends VisibilitySource {
  addEventListener(type: string, listener: () => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: string, listener: () => void, options?: EventListenerOptions): void;
}

/**
 * source を見ていた時間を数える。前面にあり、最後の操作から IDLE_AFTER_MS のうちの時間だけを足す（開いたときと、前面に戻ったときも操作とみなす）。
 * 前面でなくなるたびに onLeave へ、数え始めてからの合計（ミリ秒）を渡す。返す関数を呼ぶと、数えるのをやめて合計を返す
 */
export function measureAttention(
  source: AttentionSource,
  onLeave: (totalMs: number) => void,
): () => number {
  let total = 0;
  /** 前面にあるあいだの、まだ足していない時間の始まりと、最後の操作の時刻 */
  let watching: { from: number; active: number } | null = null;

  const settle = (now: number) => {
    if (watching === null) return;
    total += Math.max(0, Math.min(now, watching.active + IDLE_AFTER_MS) - watching.from);
    watching.from = now;
  };
  const onActivity = () => {
    if (watching === null) return;
    const now = performance.now();
    settle(now);
    watching.active = now;
  };
  const onVisibility = () => {
    const now = performance.now();
    if (source.visibilityState === 'visible') {
      watching ??= { from: now, active: now };
    } else if (watching !== null) {
      settle(now);
      watching = null;
      onLeave(total);
    }
  };

  // 本文の中の横に流れる表などのスクロールも拾えるよう、伝わる前に受け取る
  const options = { capture: true, passive: true };
  for (const type of ACTIVITY) source.addEventListener(type, onActivity, options);
  source.addEventListener('visibilitychange', onVisibility);
  onVisibility();
  return () => {
    settle(performance.now());
    watching = null;
    for (const type of ACTIVITY) source.removeEventListener(type, onActivity, options);
    source.removeEventListener('visibilitychange', onVisibility);
    return total;
  };
}
