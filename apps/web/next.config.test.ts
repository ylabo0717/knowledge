import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Telemetry } from 'next/dist/telemetry/storage';
import { describe, expect, it, onTestFinished } from 'vitest';
import nextConfig from './next.config';

describe('Next.js から開発元への通信', () => {
  it('ビルドと開発用のサーバーを動かした人の環境を、利用統計として送らせない', () => {
    const distDir = mkdtempSync(join(tmpdir(), 'next-telemetry-'));
    onTestFinished(() => rmSync(distDir, { recursive: true }));
    expect(new Telemetry({ distDir }).isEnabled).toBe(false);
  });

  it('使っている版の脆弱性を、ビルドのたびに黙って問い合わせさせない', () => {
    expect(nextConfig.experimental?.agentUpgrade).toBe(false);
  });
});

describe('画面の応答ヘッダー', () => {
  it('投稿された HTML が開いたタブから、ノートを読んでいるタブを触らせない', async () => {
    const [pages] = (await nextConfig.headers?.()) ?? [];
    expect(pages?.headers).toContainEqual({
      key: 'Cross-Origin-Opener-Policy',
      value: 'same-origin',
    });
  });

  it('画面には、このサービスの外のスクリプト・画像・通信と、動画のほかの枠を読み込ませず、ほかのサイトの枠にも入れさせない', async () => {
    const [pages] = (await nextConfig.headers?.()) ?? [];
    // 投稿された HTML と図のエディターは、それぞれ専用の CSP を付ける
    expect(pages?.source).toBe('/((?!html/|drawio/).*)');
    const headers = new Map(pages?.headers.map(({ key, value }) => [key, value]));
    // connect-src は書かず、default-src で止める
    expect(headers.get('Content-Security-Policy')?.split('; ')).toEqual([
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' blob: data:",
      "font-src 'self'",
      "frame-src 'self' https://www.youtube-nocookie.com https://*.sharepoint.com https://login.microsoftonline.com",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]);
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('Referrer-Policy')).toBe('same-origin');
  });

  it('図のエディターの翻訳や図形を、オリジンを持たない枠から読める', async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const editor = rules.find(({ source }) => source === '/drawio/:path*');
    const headers = new Map(editor?.headers.map(({ key, value }) => [key, value]));
    expect(headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(headers.has('Content-Security-Policy')).toBe(false);
  });
});
