import { type FileBody, PIECE_BYTES } from '@knowledge/core';
import { streamOf } from './stream.js';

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
  'サーバーの設定でこの HTML のスクリプトを停止しているため、グラフやボタンが動作しないことがあります。',
  'Scripts in this HTML are turned off by the server settings, so some charts and buttons may not work.',
]
  .join('<br>')
  .replace(/[^\0-\x7f]/gu, (char) => `&#${char.codePointAt(0)};`)}</p>
`;

/** HTML の決まりの空白。\s は 0xA0 にも当たるので使わない */
const SPACES = '[\\t\\n\\f\\r ]*';

/**
 * CSP は読み込みを止めるが、その前の接続は止めないので、開くか押すだけで外へ届くタグがある。どれで届くかは Chromium で 1 つずつ測った。
 * 同じ名前の属性は先に書いたものだけが効くので、タグの初めに属性を足して打ち消す。どの文字コードでも当たるよう、1 バイトを 1 文字として読む。
 * 行き先（href）だけは、どのタグでも消す。Firefox では数式（MathML）のどの要素も、知らない名前の要素まで、href を書けばリンクになる
 */
const DISARMED: [RegExp | string, string][] = [
  // ESC。ISO-2022-JP では、文字の切り替えをはさんでタグの名前を分けて書ける
  ['\x1b', ' '],
  // 先読み（preconnect・prerender など）をさせない。埋め込んだ（data: の）見た目の指定は残る
  [/<link(?=[\s/>])/gi, '$& rel="stylesheet"'],
  [/<i?frame(?=[\s/>])/gi, '$& src="" srcdoc=""'],
  // 行き先を残すと、Ctrl を押しながらのクリックで開ける。ページの中の節（#…）と、埋め込んだ（data: の）画像と見た目の指定だけは残す。
  // data: の SVG へのリンクも残るが、Firefox と Chromium は data: のページを枠の外で開かず、枠の中は画面の CSP が止める。
  // f を文字の参照にすると、属性の名前では読み替えられず href でなくなり、文の中では f と表示される。
  // <style> や <xmp> の中では参照が読まれず、文字がそのまま変わる。属性の名前が href にならない [href= と |href=、外へは出ない %23（CSS に
  // 埋め込んだ SVG の #）は残す。[ のあとに空白を置いた [ href= や content: "href=…" は、タグの中ではリンクになる書き方と見分けられないので変わる。
  // まだ続くタグの途中（$）で値が分からなければ、消す側に倒す
  ...['f', 'F'].map((f): [RegExp, string] => [
    new RegExp(
      `(?<=(?<![[|])[Hh][Rr][Ee])${f}(?=${SPACES}(?:=(?!${SPACES}["']?(?:#|%23|data:(?:image/|text/css)))|$))`,
      'g',
    ),
    `&#${f.charCodeAt(0)};`,
  ]),
  // SVG の動きは、スクリプトがなくてもリンク先を替えられる
  [/<(?:set|animate)(?=[\s/>])/gi, '$& attributename=""'],
];

type Pieces = FileBody['pieces'];

const latin1 = (bytes: Uint8Array) =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');

/** ほかの要求を待たせずメモリーも増やさないよう、届いた分ずつ読み替えて送る */
async function* disarmed(html: Pieces): AsyncGenerator<Uint8Array> {
  let hasScript = false;
  const disarm = (text: string) => {
    hasScript ||= /<script\b/i.test(text);
    return Buffer.from(
      DISARMED.reduce((replaced, [tag, by]) => replaced.replaceAll(tag, by), text),
      'latin1',
    );
  };
  /** 続きが次の分にあるかもしれないタグ */
  let cut = '';
  for await (const piece of html()) {
    const text = cut + latin1(piece);
    // タグの途中で切らない。長すぎるタグ（名前は初めにある）だけは、ためずに送る（href の名前と、その前の 1 文字は分けない）
    const lastTag = text.lastIndexOf('<');
    const whole = lastTag < 0 || (lastTag === 0 && text.length >= PIECE_BYTES);
    const end = whole ? text.search(/[[|]?h?r?e?$/i) : lastTag;
    cut = text.slice(end);
    if (end > 0) yield disarm(text.slice(0, end));
  }
  if (cut !== '') yield disarm(cut);
  if (hasScript) yield Buffer.from(SCRIPTS_STOPPED);
}

/** 外部へのリンクを新しいタブで開くスクリプトを足す */
async function* withLinks(html: Pieces): AsyncGenerator<Uint8Array> {
  yield* html();
  yield Buffer.from(OPEN_LINKS_IN_NEW_TAB);
}

/** スクリプトを動かし、外部へのリンクを新しいタブで開く表示 */
const interactive = ({ size, pieces }: FileBody) => ({
  body: withLinks(pieces),
  headers: {
    'content-length': `${size + Buffer.byteLength(OPEN_LINKS_IN_NEW_TAB)}`,
    'content-security-policy': INTERACTIVE_POLICY,
  },
});

/** スクリプトを動かさず、外から何も読み込まない表示 */
const contained = (html: Pieces) => ({
  body: disarmed(html),
  headers: {
    'content-security-policy': STATIC_POLICY,
    // リンク先の名前を、押す前に引かせない
    'x-dns-prefetch-control': 'off',
  },
});

async function isUtf8(html: Pieces): Promise<boolean> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  /** UTF-8 として読めるか。piece を渡さなければ、文字の途中で終わっていないか */
  const reads = (piece?: Uint8Array) => {
    try {
      decoder.decode(piece, { stream: piece !== undefined });
      return true;
    } catch {
      return false;
    }
  };
  for await (const piece of html()) if (!reads(piece)) return false;
  return reads();
}

/**
 * Cache-Control は付けず、初期値の no-store のままにする。読む権限が外れたあとや、スクリプトを止めたあとに、前の応答で開かせない。
 * 正しい UTF-8 でなければ文字コードを示さず、HTML の meta とブラウザーの判定に任せる（Shift_JIS のファイルもある）。
 * 文字コードは送る前に示すので、終わりまで 1 度読んで確かめてから、先頭から読み直して送る
 */
export async function htmlFrameResponse(html: FileBody, staticOnly = false): Promise<Response> {
  const { body, headers } = staticOnly ? contained(html.pieces) : interactive(html);
  const utf8 = await isUtf8(html.pieces);
  return new Response(streamOf(body), {
    headers: {
      ...headers,
      'content-type': utf8 ? 'text/html; charset=utf-8' : 'text/html',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });
}
