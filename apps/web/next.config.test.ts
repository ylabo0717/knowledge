import { describe, expect, it } from 'vitest';
import nextConfig from './next.config';

describe('画面の応答ヘッダー', () => {
  it('投稿された HTML が開いたタブから、ノートを読んでいるタブを触らせない', async () => {
    const [pages] = (await nextConfig.headers?.()) ?? [];
    expect(pages?.headers).toContainEqual({
      key: 'Cross-Origin-Opener-Policy',
      value: 'same-origin',
    });
  });

  it('画面には、このサービスの外のスクリプト・画像・通信・枠を読み込ませず、ほかのサイトの枠にも入れさせない', async () => {
    const [pages] = (await nextConfig.headers?.()) ?? [];
    // 投稿された HTML と図のエディターは、それぞれ専用の CSP を付ける
    expect(pages?.source).toBe('/((?!html/|drawio/).*)');
    const headers = new Map(pages?.headers.map(({ key, value }) => [key, value]));
    // connect-src と frame-src は書かず、default-src で止める
    expect(headers.get('Content-Security-Policy')?.split('; ')).toEqual([
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' blob: data:",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]);
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('Referrer-Policy')).toBe('same-origin');
  });

  it('図のエディターには、このサービスのオリジンを持たせず、外部との通信も許さない', async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const editor = rules.find(({ source }) => source === '/drawio/:path*');
    const policy = editor?.headers.find(({ key }) => key === 'Content-Security-Policy')?.value;
    const directives = new Map(
      policy?.split('; ').map((directive) => {
        const [name, ...values] = directive.split(' ');
        return [name, values];
      }),
    );
    expect(directives.get('sandbox')).toContain('allow-scripts');
    expect(directives.get('sandbox')).not.toContain('allow-same-origin');
    expect(directives.get('sandbox')).not.toContain('allow-popups');
    expect(directives.get('script-src')).toEqual(["'self'"]);
    expect(directives.get('connect-src')).toEqual(["'self'"]);
    expect(directives.get('frame-ancestors')).toEqual(["'self'"]);
  });
});
