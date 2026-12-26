import type { Server } from 'node:http';

/**
 * 受けている要求に応え終えるのを待つ時間の上限（ミリ秒）。重い本文の公開でも十数秒なので、それより長くする。
 * コンテナを止める側の待ち時間（deploy/compose.yaml の api の stop_grace_period）は、これより長くする
 */
export const DRAIN_LIMIT_MS = 30_000;

/**
 * 新しい接続を断り、受けている要求に応え終えたら true を返す。上限まで待っても終わらなければ、残りの接続を切って false を返す
 */
export function drain(server: Server): Promise<boolean> {
  return new Promise((resolve) => {
    const limit = setTimeout(() => {
      resolve(false);
      server.closeAllConnections();
    }, DRAIN_LIMIT_MS);
    // 応え終えた接続を、次の要求を待つ時間（既定は 5 秒）だけ残さず、すぐ閉じる
    server.keepAliveTimeout = 1;
    server.close(() => {
      clearTimeout(limit);
      resolve(true);
    });
  });
}
