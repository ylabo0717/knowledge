import { browserApi } from './api';
import { unseenNotifications } from './unseen-notifications';

const channel =
  typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('notification-reads')
    : null;
const listeners = new Set<(elsewhere: boolean) => void>();

/** 別のタブには通知の中身を渡さず、取り直す合図だけを送る */
export async function readNotifications(
  target: Parameters<typeof browserApi.notifications.read>[0],
  beforeRefresh?: () => void,
) {
  const result = await unseenNotifications.track(browserApi.notifications.read(target));
  if (!('failed' in result)) {
    beforeRefresh?.();
    for (const listener of listeners) listener(false);
    channel?.postMessage(null);
  }
  return result;
}

/** 既読にしたら refresh を呼ぶ。elsewhere は、別のタブで既読にしたか（このタブの分は、ベルの数を応答でもう直している） */
export function onNotificationsRead(refresh: (elsewhere: boolean) => void) {
  const refreshElsewhere = () => refresh(true);
  listeners.add(refresh);
  channel?.addEventListener('message', refreshElsewhere);
  return () => {
    listeners.delete(refresh);
    channel?.removeEventListener('message', refreshElsewhere);
  };
}
