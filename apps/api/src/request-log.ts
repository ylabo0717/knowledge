import { randomUUID } from 'node:crypto';
import { getLogger, withContext } from '@knowledge/logger';
import { getMeter } from '@knowledge/metrics';
import type { MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';

const logger = getLogger(['api', 'request']);

/** oRPC の手続きは Hono の経路ではないので、当たった手続きのパスの型を route で受け取る */
export interface RequestLogEnv {
  Variables: { route?: string };
}

/**
 * 要求ごとに ID を作り、処理の間に書いたログのすべてと応答の x-request-id に付け、終わりに 1 行書く。同じ内容を計測（http.server.request.duration）にも記録する。
 * だれがどのノートを読んだかが残らないよう、利用者も、ID や検索語の入る実際のパスも書かない
 */
export function requestLog(): MiddlewareHandler<RequestLogEnv> {
  // 名前・属性・区切りは OpenTelemetry の HTTP の決まり
  const duration = getMeter().createHistogram('http.server.request.duration', {
    description: '要求 1 つの時間',
    unit: 's',
    advice: {
      explicitBucketBoundaries: [
        0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10,
      ],
    },
  });
  return (c, next) => {
    const requestId = randomUUID();
    const start = performance.now();
    return withContext({ requestId }, async () => {
      await next();
      c.header('x-request-id', requestId);
      // 当たった経路には前段の共通の処理（/* など）も並ぶので、いちばん詳しいものを採る
      const route =
        c.get('route') ??
        matchedRoutes(c).reduce((a, b) => (b.path.length > a.path.length ? b : a)).path;
      const ms = performance.now() - start;
      duration.record(ms / 1000, {
        'http.request.method': c.req.method,
        'http.route': route,
        'http.response.status_code': c.res.status,
      });
      logger.info('{method} {route} {status}', {
        method: c.req.method,
        route,
        status: c.res.status,
        ms: Math.round(ms * 10) / 10,
      });
    });
  };
}
