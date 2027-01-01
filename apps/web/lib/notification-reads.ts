import { browserApi } from './api';
import { unseenNotifications } from './unseen-notifications';

const channel =
  typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('notification-reads')
    : null;
const listeners = new Set<() => void>();

/** 別のタブには通知の中身を渡さず、取り直す合図だけを送る。beforeRefresh は、済んだことを知らせる直前に呼ぶ。writer は、人が押さずに送るときに、画面を開いた人の ID（契約の WRITER_HEADER） */
export async function readNotifications(
  target: Parameters<typeof browserApi.notifications.read>[0],
  { beforeRefresh, writer }: { beforeRefresh?: () => void; writer?: string } = {},
) {
  const result = await unseenNotifications.track(
    browserApi.notifications.read(target, { context: { writer } }),
  );
  if (!('failed' in result)) {
    beforeRefresh?.();
    for (const listener of listeners) listener();
    channel?.postMessage(null);
  }
  return result;
}

export function onNotificationsRead(refresh: () => void) {
  listeners.add(refresh);
  channel?.addEventListener('message', refresh);
  return () => {
    listeners.delete(refresh);
    channel?.removeEventListener('message', refresh);
  };
}
