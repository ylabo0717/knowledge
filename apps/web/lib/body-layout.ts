/**
 * 書く画面の本文とプレビューの並べ方。tabs は「書く｜プレビュー」のタブで切り替え、side は横に並べる（広い画面だけ）。
 * 画面の幅は端末ごとに違うので、API の個人設定でなく、同じ端末の localStorage に人ごとに残す
 */
export type BodyLayout = 'tabs' | 'side';

const keyOf = (userId: string) => `knowledge:body-layout:${userId}`;

/** 前に選んだ並べ方。選んでいなければ（知らない値なら）タブ */
export function readBodyLayout(storage: Storage, userId: string): BodyLayout {
  return storage.getItem(keyOf(userId)) === 'side' ? 'side' : 'tabs';
}

/** 残せなければ（容量の上限など）何もしない。並べ方はその場では切り替わる */
export function saveBodyLayout(storage: Storage, userId: string, layout: BodyLayout): void {
  try {
    storage.setItem(keyOf(userId), layout);
  } catch {
    // 並べ方を残せなくても、書くことは続けられる
  }
}
