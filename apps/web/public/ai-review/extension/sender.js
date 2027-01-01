// 頼みを受けてよい相手かを決める。拡張は、レビューの原稿も結果も見ない

/**
 * 頼んだサイトのオリジン。受けてはいけない相手なら null。
 * 同じブラウザーのほかの拡張、ページの中の枠、暗号化しないサイトからの頼みは受けない。
 * origin は画面の言うとおりにせず、ブラウザーが付けたものを使う
 */
export function siteOf(sender, ownId) {
  if (sender.id !== ownId || sender.frameId !== 0 || !sender.tab) return null;
  return isSite(sender.origin) ? sender.origin : null;
}

/** 使うことを許せるサイトか。手元で動かす knowledge だけは、暗号化しない HTTP でも通す */
export function isSite(origin) {
  if (!origin || !URL.canParse(origin)) return false;
  const { protocol, hostname } = new URL(origin);
  return (
    protocol === 'https:' ||
    (protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname))
  );
}

/** サイトの許しを表す形。許しはポートを分けないので、どの knowledge かは、連携プログラムに登録したオリジンでも確かめる */
export function patternOf(origin) {
  const { protocol, hostname } = new URL(origin);
  return `${protocol}//${hostname}/*`;
}
