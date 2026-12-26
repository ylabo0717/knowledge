import { FILE_MAX_MIB_LIMIT, MIB } from '@knowledge/contract';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

/**
 * 画面（表示専用の層）。業務ロジックは持たず、API サーバーを呼ぶだけ。
 * 公開ノートの本文は「ノート ID＋バージョン番号」で共有のキャッシュに載せる（lib/public-note-html.ts）。
 */

const isDev = process.env.NODE_ENV === 'development';

// 'unsafe-inline' は、Next.js が描画のデータをインラインの script で送るので許す。nonce にすると全ページが動的な描画になり、タグ単位のキャッシュと合わない。
// Next.js の実験機能 experimental.sri は、インラインの script を許さないので画面が動かない（16.4 で確認）
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * 図のエディター（draw.io、public/drawio/）の CSP。sandbox に allow-same-origin を付けないので、このサービスのオリジンを持たず、
 * 開いた図に仕込まれたスクリプトが動いても、Cookie・API・親の画面に触れない。
 * 新しいタブを開くと、その URL に乗せて図の中身を外へ送れるので、allow-popups も付けない
 */
const diagramEditorPolicy = [
  'sandbox allow-scripts allow-modals allow-downloads',
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

const nextConfig: NextConfig = {
  output: 'standalone',
  transpilePackages: ['@knowledge/contract', '@knowledge/logger'],
  cacheComponents: true,
  poweredByHeader: false,
  experimental: {
    // proxy（/api/v1 の中継）が溜める本文の上限。既定の 10 MB を超えた分は切り捨てられるので、
    // ビルドのときに決まるので、管理者が決められるいちばん大きいファイルの上限（fileMaxMib）に、multipart の区切りとヘッダーの分（1 MiB）を足す
    proxyClientMaxBodySize: (FILE_MAX_MIB_LIMIT + 1) * MIB,
  },
  async headers() {
    return [
      {
        // /html は投稿された HTML で、API が専用の CSP を付ける。/drawio は下の専用の CSP
        source: '/((?!html/|drawio/).*)',
        headers: [
          { key: 'Content-Security-Policy', value: contentSecurityPolicy },
          // 投稿された HTML が window.open で開いたタブに、このタブへの参照（opener）を渡さない
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
      {
        source: '/drawio/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: diagramEditorPolicy },
          // 枠の中はオリジンを持たないので、公開している自分のファイル（翻訳・図形）も許しがないと fetch で読めない
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          // パスに版が入っているので、同じ URL の中身は変わらない
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
    ];
  },
};

export default createNextIntlPlugin('./i18n/request.ts')(nextConfig);
