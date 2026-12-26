/**
 * 自分の表示名・アイコンを変えたことを、同じページのほかの部品（ヘッダーのメニューのアイコン）に知らせる。
 * ヘッダーはページを移っても残り、router.refresh() では自分を取り直さないため
 */
const target = new EventTarget();
const EVENT = 'me-changed';

export function announceMeChanged(): void {
  target.dispatchEvent(new Event(EVENT));
}

/** 知らせを聞く。返す関数で聞くのをやめる */
export function onMeChanged(listener: () => void): () => void {
  target.addEventListener(EVENT, listener);
  return () => target.removeEventListener(EVENT, listener);
}
