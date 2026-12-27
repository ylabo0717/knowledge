import { useCallback, useSyncExternalStore } from 'react';

/** 通信が途切れても、既に受け取った期限で表示を切り替える */
export function useAnnouncementExpired(expiresAt?: string): boolean {
  const end = expiresAt ? Date.parse(expiresAt) : Infinity;
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!Number.isFinite(end)) return () => {};
      let timer: ReturnType<typeof setTimeout> | undefined;
      function check() {
        clearTimeout(timer);
        const remaining = end - Date.now();
        if (remaining <= 0) return notify();
        // 遠い期限もブラウザーのタイマーの上限を超えないよう、最長 1 日で計り直す
        timer = setTimeout(check, Math.min(remaining, 24 * 60 * 60_000));
      }
      check();
      document.addEventListener('visibilitychange', check);
      return () => {
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', check);
      };
    },
    [end],
  );
  return useSyncExternalStore(
    subscribe,
    () => Date.now() >= end,
    () => false,
  );
}
