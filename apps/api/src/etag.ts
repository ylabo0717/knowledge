import type { Context } from 'hono';

/** ブラウザーに置かせるが、使うたびにこのサーバーへ確かめさせる。読む権限が外れたら、すぐに見えなくなる */
export const REVALIDATE = 'private, no-cache';

/** ブラウザーがもう持っているものの印（If-None-Match の ETag の中身）。なければ null */
export const cachedTag = (c: Context): string | null =>
  c.req.header('if-none-match')?.match(/^(?:W\/)?"([^"]+)"$/)?.[1] ?? null;
