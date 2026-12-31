import { TOKEN_REQUESTS_PER_MINUTE, tooManyRequests } from '@knowledge/contract';
import type { MiddlewareHandler } from 'hono';
import { bearerSecret, digest, isWebReaderSecret, secondsUntil } from './authenticate.js';
import type { AppDeps } from './context.js';
import { problemResponse, toProblem } from './problem.js';

const WINDOW_MS = 60_000;

/**
 * Bearer のトークンごとに要求を数え、1 分の上限を超えたら 429 で断る。画面のログイン（Cookie）は数えない。
 * 一時 URL はトークンを付けずに使うので、URL の中の秘密の値（temporaryUrlSecret が取り出す）ごとに数える。
 * 要求のたびに DB へ書かないよう、API のプロセスのメモリーで数える（API は 1 つのプロセスで動かす）。
 * トークンが使えるかは、あとの認証が確かめる。使えない値でも数えるので、DB に触れる前に断れる
 */
export function limitTokenRequests(
  deps: Pick<AppDeps, 'clock' | 'webReaderSecret'>,
  temporaryUrlSecret: (path: string) => string | null,
): MiddlewareHandler {
  /** いまの 1 分（1970 年からの分の番号）に届いた、トークンごとの回数。分が替わったら捨てるので、たまり続けない */
  let current = { minute: 0, counts: new Map<string, number>() };
  return async (c, next) => {
    const secret = temporaryUrlSecret(c.req.path) ?? bearerSecret(c.req.header('authorization'));
    // 画面サーバーは、読む人みんなの分を 1 つの秘密の値で送る
    if (secret === null || isWebReaderSecret(deps, secret)) return next();
    const minute = Math.floor(deps.clock.now().getTime() / WINDOW_MS);
    if (minute !== current.minute) current = { minute, counts: new Map() };
    const key = digest(secret).toString('base64');
    const count = (current.counts.get(key) ?? 0) + 1;
    current.counts.set(key, count);
    if (count <= TOKEN_REQUESTS_PER_MINUTE) return next();
    const res = problemResponse(toProblem(tooManyRequests));
    const nextMinute = new Date((minute + 1) * WINDOW_MS);
    res.headers.set('retry-after', String(secondsUntil(deps.clock, nextMinute)));
    return res;
  };
}
