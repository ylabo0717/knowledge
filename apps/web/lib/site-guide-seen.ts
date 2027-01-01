import { browserApi } from './api';

let seen = false;
const listeners = new Set<() => void>();

/**
 * この画面（タブ）でトップの案内のカードを閉じたか、最初に読むものがないときに「このサイトについて」を開いたか。Next.js は前の画面を隠して残すので、
 * 案内を読んで「戻る」で開いたトップからカードを消すのに使う。ログインとログアウトはページごと読み込み直すので、ほかの人には引き継がれない
 */
export const siteGuideSeen = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  get: () => seen,
};

/**
 * 案内を見たことにして、カードをすぐ消し、API に記録する。記録はアカウントごとなので、ほかの端末でも出なくなる。
 * 閉じてすぐページを離れても届くように送る（keepalive）。記録できなければ、次にページを読み込んだときにまた出て閉じ直せるので、失敗は知らせない。
 * recorded（ほかのタブや端末で記録済み）なら送らず、このタブに残っているトップのカードだけを消す
 */
export async function markSiteGuideSeen(recorded = false): Promise<void> {
  // 隠して残した案内のページをまた出すと、エフェクトが動き直す
  if (seen) return;
  seen = true;
  for (const listener of listeners) listener();
  if (recorded) return;
  try {
    await browserApi.me.update({ siteGuideSeen: true }, { context: { keepalive: true } });
  } catch {}
}
