import type { Logger } from '@logtape/logtape';

/**
 * どこでも受けなかった失敗を logger に書いて止まる。API とジョブ処理の入口で一度だけ、setupLogger() のあとに呼ぶ。
 * 任せると Node.js が、値（接続文字列や行の中身）ごと、1 件 1 行の JSON でない形で標準エラーに書く。
 * index.ts は画面のブラウザーと Edge でも読むので、Node.js だけにあるものを使うこの関数は分ける
 */
export function logUncaught(logger: Logger): void {
  process.once('uncaughtException', (error) => {
    logger.fatal('受けていない失敗が起きたので止まる', { error });
    process.exit(1);
  });
}
