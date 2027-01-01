import { browserApi, type WaitingRequest } from './api';
import { newestRead } from './newest-read';

/**
 * 本人の実行を待っている依頼の置き場。ヘッダーのベルが 1 分ごとと開いたときに読み直し、依頼の画面は、実行か取り消しを終えたら読み直させる。
 * 読めなければ、前に読んだものを残す。期限が切れたものは、次に読み直したときに消える
 */
export function createWaitingRequests(read: () => Promise<{ requests: WaitingRequest[] }>) {
  let current: readonly WaitingRequest[] = [];
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reload: newestRead(
      read,
      ({ requests }) => {
        if (current.length === 0 && requests.length === 0) return;
        current = requests;
        for (const listener of listeners) listener();
      },
      () => {},
    ),
  };
}

export const waitingRequests = createWaitingRequests(() => browserApi.operationRequests.waiting());
