import { browserApi } from './api';
import { createSharedToggles } from './shared-toggles';
import { unseenNotifications } from './unseen-notifications';

/** 画面（タブ）に 1 つの、ノートのミュートの状態。トップのカード、読む画面のボタン、設定の一覧でそろえる。変えるのは sendNoteMute だけ */
export const noteMutes = createSharedToggles();

/**
 * id のノートをミュートする（want）・解除するを送り、API が返した状態を返す。どの画面からもこれで送る。
 * 同じノートを送っている途中なら送らずに null。ミュートするとそのノートの通知も除かれるので、送れたらベルの数を数え直す
 */
export async function sendNoteMute(id: string, want: boolean): Promise<boolean | null> {
  const muted = await noteMutes.send(id, want, async () => {
    const { notes } = browserApi;
    return (await (want ? notes.mute({ id }) : notes.unmute({ id }))).muted;
  });
  if (muted !== null) unseenNotifications.track(browserApi.notifications.count());
  return muted;
}
