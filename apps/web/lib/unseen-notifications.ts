import type { UnseenNotifications } from './api';

/** ベルに重ねるもの（未読の通知の数と、フォロー中の新着があるか）。loading は数える前、unavailable は一度も数えられていない（ログインしていない、届かない） */
export type UnseenCount = UnseenNotifications | 'loading' | 'unavailable';

/**
 * ベルの数の置き場。数を返す要求（数える・見たことにする・既読にする）をどれも track に渡し、送った順で新しい要求の応答だけを出す。
 * 1 分ごとに数え直す要求の応答が遅れて返り、見たことにして消えた数をまた出すことはない
 */
export function createUnseenCount() {
  let current: UnseenCount = 'loading';
  let started = 0;
  let shown = 0;
  const listeners = new Set<() => void>();
  const show = (next: UnseenCount) => {
    if (sameCount(next, current)) return;
    current = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => current,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** 要求の応答の数を出す。失敗したら前に出した数を残し、投げずに failed で返す（人が押した操作なら、わけを画面に出す） */
    async track(response: Promise<UnseenNotifications>): Promise<{ failed?: unknown }> {
      const call = ++started;
      try {
        const unseen = await response;
        if (call >= shown) {
          shown = call;
          show(unseen);
        }
        return {};
      } catch (failed) {
        if (current === 'loading') show('unavailable');
        return { failed };
      }
    },
  };
}

const sameCount = (a: UnseenCount, b: UnseenCount): boolean =>
  typeof a === 'string' || typeof b === 'string'
    ? a === b
    : a.unseen === b.unseen && a.unread === b.unread && a.followed === b.followed;

/** このページのベルの数。ヘッダーのベルが出し、通知の一覧とフォロー中の画面が変える */
export const unseenNotifications = createUnseenCount();
