// 頼みを受けてよい相手かを決める。拡張は、レビューの原稿も結果も見ない
import { isSite } from './shared.mjs';

/**
 * 頼んだサイトのオリジン。受けてはいけない相手なら null。
 * 同じブラウザーのほかの拡張、ページの中の枠、暗号化しないサイトからの頼みは受けない。
 * origin は画面の言うとおりにせず、ブラウザーが付けたものを使う
 */
export function siteOf(sender, ownId) {
  if (sender.id !== ownId || sender.frameId !== 0 || !sender.tab) return null;
  return isSite(sender.origin) ? sender.origin : null;
}

/** サイトの許しを表す形。許しはポートを分けないので、どの knowledge かは、連携プログラムに登録したオリジンでも確かめる */
export function patternOf(origin) {
  const { protocol, hostname } = new URL(origin);
  return `${protocol}//${hostname}/*`;
}
