// 拡張と連携プログラム（review.mjs・browsers.mjs）の両方が使う決まり。別々に書くと、片方だけが古くなる。
// .mjs にするのは、ZIP に package.json がなく、連携プログラムの Node.js が .js を ES モジュールとして読まないことがあるため

/** 画面・拡張・連携プログラムの約束の版。形を変えたら上げる */
export const PROTOCOL = 1;

/** ブラウザーに登録する、連携プログラムの名前 */
export const HOST_NAME = 'knowledge.ai_review';

/** 使うことを許せるサイトか。暗号化しない HTTP では、秘密の値と原稿が途中で読めるので、手元で動かす knowledge だけを通す */
export function isSite(origin) {
  if (!origin || !URL.canParse(origin)) return false;
  const { protocol, hostname } = new URL(origin);
  return (
    protocol === 'https:' ||
    (protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname))
  );
}
