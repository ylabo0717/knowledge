import { browserApi } from './api';
import { unseenNotifications } from './unseen-notifications';

const channel =
  typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('notification-reads')
    : null;
const listeners = new Set<() => void>();

/** 別のタブには通知の中身を渡さず、取り直す合図だけを送る */
export async function readNotifications(
  target: Parameters<typeof browserApi.notifications.read>[0],
  beforeRefresh?: () => void,
) {
  const result = await unseenNotifications.track(browserApi.notifications.read(target));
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
