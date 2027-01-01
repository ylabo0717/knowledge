import { type NextRequest, NextResponse } from 'next/server';
import { apiOrigin } from './lib/api-origin';

/** 中継の区間だけで意味を持つヘッダー。API サーバーへは送らない（expect は Node の fetch が受け付けない） */
const hopByHop = ['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'expect'];

/**
 * 図のエディター（draw.io、public/drawio/）の CSP。sandbox に allow-same-origin を付けないので、このサービスのオリジンを持たず、
 * 開いた図に仕込まれたスクリプトが動いても、Cookie・認証済みの API の応答・親の画面を読めない。
 * 新しいタブを開くと、その URL に乗せて図の中身を外へ送れるので、allow-popups も付けない
 */
function diagramEditorPolicy() {
  // WebKit はオリジンを持たない枠からの翻訳の取得を 'self' では許さない。前段の内側の URL ではなく公開先を指定する。
  const origin = new URL(process.env.WEB_ORIGIN ?? 'http://localhost:3000').origin;
  return [
    'sandbox allow-scripts allow-modals allow-downloads',
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self' data:",
    `connect-src 'self' ${origin}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
  ].join('; ');
}

/**
 * ブラウザーからの /api/v1・/files・/avatars・/link-cards・/html と、AI エージェントからの /mcp を API サーバーへ中継する。
 * /drawio は中継せず、図のエディターに CSP を付ける。
 * next.config の rewrites と headers はビルド時に決まるので、起動時の API_URL と WEB_ORIGIN をここで読む。
 * NextResponse.rewrite は応答の x-middleware-rewrite に中継先の URL を書くので使わず、自分で取ってきて返す
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname === '/drawio' || pathname.startsWith('/drawio/')) {
    return NextResponse.next({ headers: { 'Content-Security-Policy': diagramEditorPolicy() } });
  }
  const headers = new Headers(request.headers);
  for (const name of hopByHop) headers.delete(name);
  const res = await fetch(new URL(`${pathname}${search}`, apiOrigin()), {
    method: request.method,
    headers,
    // Next.js は proxy へ渡す本文を上限（proxyClientMaxBodySize）まで溜めているので、読み切って渡す
    body: request.body ? await request.arrayBuffer() : null,
    redirect: 'manual',
    // ブラウザーが途中でやめたら、API も読むのをやめられるようにする。書き込みは、離れたあとも届ける
    // 自分の ZIP は選択した ID を渡すため POST にしているが、読み出しなので中断してよい。
    signal:
      request.method === 'GET' || (request.method === 'POST' && pathname === '/api/v1/me/notes.zip')
        ? request.signal
        : null,
  });
  const resHeaders = new Headers(res.headers);
  // fetch は圧縮をほどいて本文を渡すので、圧縮した応答では圧縮と長さのヘッダーが本文と合わなくなる
  if (resHeaders.has('content-encoding')) {
    resHeaders.delete('content-encoding');
    resHeaders.delete('content-length');
  }
  // Next.js は proxy の応答の相対の行き先を読めず 500 にする。絶対の URL で渡すと、同じホストなら相対に戻して返す
  const location = res.headers.get('location');
  if (location !== null) resHeaders.set('location', new URL(location, request.url).href);
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: resHeaders,
  });
}

export const config = {
  // /api/v1 は lib/api.ts の API_PREFIX と同じ。/files は本文に貼った添付ファイルの本体。/avatars は人のアイコンの画像。/link-cards は外のサイトのリンクのカードの画像。
  // /html は投稿された HTML を枠の中で表示する応答。
  // /mcp は、本番では前段の Caddy が API へ直接渡すので、ここを通るのは前段のない手元の起動だけ
  // matcher はビルド時に読むので、定数を参照できない
  matcher: [
    '/api/v1/:path*',
    '/files/:path*',
    '/avatars/:path*',
    '/link-cards/:path*',
    '/html/:path*',
    '/mcp',
    '/drawio/:path*',
  ],
};
