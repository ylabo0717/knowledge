'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useEffectEvent } from 'react';
import { onNotificationsRead } from '../../lib/notification-reads';
import { arrival } from '../new-note-link';

/** 戻る・進むで出た一覧は、離れる前の既読状態を持っている。戻ってから既読が確定したときも取り直す */
export function RefreshNotifications() {
  const router = useRouter();
  const refresh = useEffectEvent(() => router.refresh());
  useEffect(() => {
    const navigation = arrival.current();
    if (navigation === 'traverse' || navigation === null) refresh();
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) refresh();
    };
    window.addEventListener('pageshow', onShow);
    const stop = onNotificationsRead(refresh);
    return () => {
      window.removeEventListener('pageshow', onShow);
      stop();
    };
  }, []);
  return null;
}
