/**
 * 投稿された HTML を、画面から切り離して表示するための応答。
 * 無害化はせず、ブラウザーの sandbox と CSP で閉じ込める。
 * スクリプトごと動かす表示（初期値）では、WebRTC・<link> の先読み・新しいタブの URL に乗せる送信は CSP で止めきれないが、書けるのはログインした人だけで、だれが上げたかも残るので受け入れている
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

/** 自分の中身だけで足りるもの。どちらの表示でも許し、ほかのページの枠には入れない */
const SELF_CONTAINED = [
  "default-src 'none'",
  'img-src data: blob:',
  'media-src data: blob:',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
];

/**
 * sandbox に allow-same-origin を付けないので、HTML はこのサービスのオリジンを持たず、Cookie・保存した値・API・親の画面に触れない。
 * allow-popups は、外部へのリンクを新しいタブで開くため（開いたページには制限を引き継がない）
 */
const INTERACTIVE_POLICY = [
  'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox',
  `script-src 'unsafe-inline' 'unsafe-eval' blob: data: ${CDN_ORIGINS}`,
  `style-src 'unsafe-inline' data: ${CDN_ORIGINS}`,
  `font-src data: ${CDN_ORIGINS}`,
  'worker-src blob:',
  ...SELF_CONTAINED,
].join('; ');

/**
 * スクリプトを動かさない表示（HTML_ATTACHMENT_SCRIPTS=false）。CDN も、新しいタブも許さない。CSP で止まらない接続は withoutEarlyConnections で除く
 */
const STATIC_POLICY = [
  'sandbox',
  "style-src 'unsafe-inline' data:",
  'font-src data:',
  ...SELF_CONTAINED,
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

/**
 * スクリプトを止めた HTML に足す知らせ。グラフが出ないのは故障でないと分かるようにする。枠の中の言語は分からないので、日本語と英語を並べる。
 * どの文字コードの HTML に足しても読めるよう、数字の参照で書く。HTML の側の見た目の指定が混ざらないよう、all: initial で始める
 */
const SCRIPTS_STOPPED = `
<p style="all:initial;display:block;position:sticky;bottom:0;padding:8px 12px;border-top:1px solid #888;background:#fff;color:#222;font:14px/1.6 sans-serif">${[
  'サーバーの設定により、この HTML のスクリプトは停止しています。グラフやボタンが動作しないことがあります。',
  'Scripts in this HTML are turned off by the server settings, so some charts and buttons may not work.',
]
  .join('<br>')
  .replace(/[^\0-\x7f]/gu, (char) => `&#${char.codePointAt(0)};`)}</p>
`;

/**
 * <link> の先読み（preconnect・prerender など）と枠の行き先へは、CSP で止める前に接続するので、開いただけで外へ届く。
 * 同じ名前の属性は先に書いたものだけが効くので、行き先を空にする属性をタグの初めに足す。
 * どの文字コードでも当たるよう、1 バイトを 1 文字として読む。ESC は、ISO-2022-JP でタグの名前を分けて書けるので空白にする
 */
const withoutEarlyConnections = (html: string) =>
  html
    .replaceAll('\x1b', ' ')
    .replace(/<(?:link|i?frame)(?=[\s/>])/gi, (tag) => `${tag} rel="" src="" srcdoc=""`);

function staticBody(html: Uint8Array): BlobPart[] {
  const text = Buffer.from(html.buffer, html.byteOffset, html.byteLength).toString('latin1');
  return [
    new Uint8Array(Buffer.from(withoutEarlyConnections(text), 'latin1')),
    /<script\b/i.test(text) ? SCRIPTS_STOPPED : '',
  ];
}

/** staticOnly なら、スクリプトを動かさず、外から何も読み込まない */
export function htmlFrameResponse(html: Uint8Array, staticOnly = false): Response {
  const body = staticOnly
    ? staticBody(html)
    : [html as Uint8Array<ArrayBuffer>, OPEN_LINKS_IN_NEW_TAB];
  return new Response(new Blob(body), {
    headers: {
      'content-type': isUtf8(html) ? 'text/html; charset=utf-8' : 'text/html',
      'content-security-policy': staticOnly ? STATIC_POLICY : INTERACTIVE_POLICY,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      // リンク先の名前を、押す前に引かせない。スクリプトを動かす表示では受け入れているので、止める表示だけに付ける
      ...(staticOnly && { 'x-dns-prefetch-control': 'off' }),
      // ブラウザーに残さない。読む権限が外れたあとや、スクリプトを止めたあとに、前の応答で開かせない
      'cache-control': 'private, no-store',
    },
  });
}
