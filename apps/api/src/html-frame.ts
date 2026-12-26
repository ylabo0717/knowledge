import { isUtf8 } from 'node:buffer';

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
 * スクリプトを動かさない表示（HTML_ATTACHMENT_SCRIPTS=false）。CDN も、新しいタブも許さない。CSP で止まらない接続は DISARMED で除く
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
 * CSP は読み込みを止めるが、その前の接続は止めないので、開くか押すだけで外へ届くタグがある。どれで届くかは Chromium で 1 つずつ測った。
 * 同じ名前の属性は先に書いたものだけが効くので、タグの初めに属性を足して打ち消す。どの文字コードでも当たるよう、1 バイトを 1 文字として読む
 */
const DISARMED: [RegExp | string, string][] = [
  // ESC。ISO-2022-JP では、文字の切り替えをはさんでタグの名前を分けて書ける
  ['\x1b', ' '],
  // 先読み（preconnect・prerender など）をさせない。埋め込んだ（data: の）見た目の指定は残る
  [/<link(?=[\s/>])/gi, '$& rel="stylesheet"'],
  [/<i?frame(?=[\s/>])/gi, '$& src="" srcdoc=""'],
  // 行き先を消し、sandbox で開けない新しいタブに向けて、押しても何も起きなくする。行き先を残すと、Ctrl を押しながらのクリックで開ける。
  // ページの中の節へのリンクと分かる書き方だけは残す。空白は HTML の決まりのものだけ（\s は 0xA0 にも当たる）、値の中に < のないもの
  // だけにする（あとの読み替えが、値の中に属性を足して引用符を閉じる）
  [
    /<(?:a|area)(?=[\s/>])(?!(?:[\t\n\f\r ]+(?!href|xlink)[\w-]{1,40}="[^"<]{0,200}"){0,8}[\t\n\f\r ]+href="#)/gi,
    '$& href="#" target="_blank"',
  ],
  // SVG の動きは、スクリプトがなくてもリンク先を替えられる
  [/<(?:set|animate)(?=[\s/>])/gi, '$& attributename=""'],
];

const CHUNK_BYTES = 1024 * 1024;

/** 大きな HTML でもほかの要求を待たせずメモリーも増やさないよう、少しずつ読み替えて送る */
function* disarmed(html: Uint8Array): Generator<Uint8Array> {
  const source = Buffer.from(html.buffer, html.byteOffset, html.byteLength);
  let hasScript = false;
  for (let start = 0; start < source.length; ) {
    const rest = source.subarray(start, start + CHUNK_BYTES);
    // タグの途中で切らない
    const lastTag = start + rest.length < source.length ? rest.lastIndexOf('<') : 0;
    const chunk = lastTag > 0 ? rest.subarray(0, lastTag) : rest;
    start += chunk.length;
    const text = chunk.toString('latin1');
    hasScript ||= /<script\b/i.test(text);
    yield Buffer.from(
      DISARMED.reduce((replaced, [tag, by]) => replaced.replaceAll(tag, by), text),
      'latin1',
    );
  }
  if (hasScript) yield Buffer.from(SCRIPTS_STOPPED);
}

/** スクリプトを動かし、外部へのリンクを新しいタブで開く表示 */
const interactive = (html: Uint8Array) => ({
  body: new Blob([html as Uint8Array<ArrayBuffer>, OPEN_LINKS_IN_NEW_TAB]),
  headers: { 'content-security-policy': INTERACTIVE_POLICY },
});

/** スクリプトを動かさず、外から何も読み込まない表示 */
function contained(html: Uint8Array) {
  const chunks = disarmed(html);
  return {
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        const { done, value } = chunks.next();
        if (done) controller.close();
        else controller.enqueue(value);
      },
    }),
    headers: {
      'content-security-policy': STATIC_POLICY,
      // リンク先の名前を、押す前に引かせない
      'x-dns-prefetch-control': 'off',
    },
  };
}

/**
 * Cache-Control は付けず、初期値の no-store のままにする。読む権限が外れたあとや、スクリプトを止めたあとに、前の応答で開かせない。
 * 正しい UTF-8 でなければ文字コードを示さず、HTML の meta とブラウザーの判定に任せる（Shift_JIS のファイルもある）
 */
export function htmlFrameResponse(html: Uint8Array, staticOnly = false): Response {
  const { body, headers } = staticOnly ? contained(html) : interactive(html);
  return new Response(body, {
    headers: {
      ...headers,
      'content-type': isUtf8(html) ? 'text/html; charset=utf-8' : 'text/html',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });
}
