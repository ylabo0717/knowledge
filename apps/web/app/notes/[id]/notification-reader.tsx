'use client';

import { useEffect } from 'react';
import { browserApi } from '../../../lib/api';
import { unseenNotifications } from '../../../lib/unseen-notifications';
import { afterVisibleFor } from '../../../lib/visible-time';

/** 読む画面が見えたら、このノートの通知を既読にし、ベルの数も合わせる。メールのリンクから開いたときも同じ。何も描かない */
export function NotificationReader({ id }: { id: string }) {
  useEffect(
    () =>
      afterVisibleFor(document, 0, () => {
        unseenNotifications.track(browserApi.notifications.read({ noteId: id }));
      }),
    [id],
  );
  return null;
}
