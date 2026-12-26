import 'server-only';

/**
 * API サーバーのオリジン（例: http://localhost:8787）。画面のサーバー側だけが読む。
 * 起動するときの環境変数 API_URL で決める（ビルドに焼き込まない）
 */
export function apiOrigin(): string {
  return process.env.API_URL ?? 'http://localhost:8787';
}
