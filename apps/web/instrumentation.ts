import { getLogger, setupLogger } from '@knowledge/logger';
import type { Instrumentation } from 'next';

/** サーバー（Node.js・Edge）の起動時に一度だけ呼ばれる */
export function register() {
  setupLogger();
}

/**
 * 画面サーバーでの描画の失敗。digest は、利用者に見せるエラーの画面と突き合わせる番号。
 * 実際のパスにはノートの ID や検索語が入るので、経路の型だけを書く
 */
export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  getLogger(['web', 'request']).error('画面サーバーのエラー', {
    method: request.method,
    route: context.routePath,
    type: context.routeType,
    digest: (error as { digest?: string }).digest,
    error,
  });
};
