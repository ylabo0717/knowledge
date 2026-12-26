/**
 * 投稿された HTML を、画面から切り離して表示するための応答。
 * HTML はスクリプトごと動かすので、無害化はせず、ブラウザーの sandbox と CSP で閉じ込める。
 * WebRTC と、新しいタブの URL に乗せる送信は CSP で止めきれないが、書けるのはログインした人だけで、だれが上げたかも残るので受け入れている
 */

/** 読み込みを許す CDN。AI が作る HTML がグラフ・見た目・フォントに使うもの。画像と通信の行き先には使わない */
const CDN_ORIGINS = [
  'https://cdn.jsdelivr.net',
  'https://cdnjs.cloudflare.com',
  'https://unpkg.com',
  'https://esm.sh',
  'https://cdn.tailwindcss.com',
  'https://cdn.plot.ly',
  'https://d3js.org',
  'https://code.jquery.com',
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
].join(' ');

/**
 * sandbox に allow-same-origin を付けないので、HTML はこのサービスのオリジンを持たず、Cookie・保存した値・API・親の画面に触れない。
 * allow-popups は、外部へのリンクを新しいタブで開くため（開いたページには制限を引き継がない）
 */
const CONTENT_SECURITY_POLICY = [
  'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox',
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' blob: data: ${CDN_ORIGINS}`,
  `style-src 'unsafe-inline' data: ${CDN_ORIGINS}`,
  `font-src data: ${CDN_ORIGINS}`,
  'img-src data: blob:',
  'media-src data: blob:',
  'worker-src blob:',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

/**
 * 外部へのリンクを新しいタブで開かせるスクリプト。枠の中で移ろうとすると画面の CSP が止めるので、そのままでは押しても開けない。
 * ページの中の節へのリンク（#…）はそのまま動かす。グラフの SVG の中のリンクも同じに扱うため、href は属性から読む。
 * HTML の解釈（doctype）を変えないよう、末尾に足す
 */
const OPEN_LINKS_IN_NEW_TAB = `
<script>addEventListener('click', (event) => {
  const link = event.target instanceof Element ? event.target.closest('a') : null;
  const href = link?.getAttribute('href') ?? link?.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
  if (href == null) return;
  let url;
  try { url = new URL(href, document.baseURI); } catch { return; }
  if (!/^https?:$/.test(url.protocol)) return;
  if (url.href.split('#')[0] === location.href.split('#')[0]) return;
  link.setAttribute('target', '_blank');
  link.setAttribute('rel', 'noopener noreferrer');
}, true);</script>
`;

/** 正しい UTF-8 か。違えば文字コードを示さず、HTML の meta とブラウザーの判定に任せる（社内には Shift_JIS のファイルもある） */
function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export function htmlFrameResponse(html: Uint8Array, cacheControl: string): Response {
  return new Response(new Blob([html as Uint8Array<ArrayBuffer>, OPEN_LINKS_IN_NEW_TAB]), {
    headers: {
      'content-type': isUtf8(html) ? 'text/html; charset=utf-8' : 'text/html',
      'content-security-policy': CONTENT_SECURITY_POLICY,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': cacheControl,
      // 枠の中だけに返す（files.ts）ので、枠で読んだ応答をアドレス欄から開いたときに使わせない
      vary: 'sec-fetch-dest',
    },
  });
}
