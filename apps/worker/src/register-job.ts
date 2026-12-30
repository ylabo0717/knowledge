import { getLogger } from '@knowledge/logger';
import type { PgBoss, Queue } from 'pg-boss';

type QueueOptions = Pick<Queue, 'policy' | 'retryLimit' | 'heartbeatSeconds' | 'expireInSeconds'>;

/**
 * 重ねて動かしたくないジョブのキューの設定。
 * - exclusive：待っているか動いているジョブを 1 つに限る。前の回が終わる前に次の定期実行が来ても、プロセスを 2 つ動かしても重ならない
 * - heartbeatSeconds：動かしているプロセスが落ちたら、動いているはずのまま残ったジョブを、この秒数で失敗にする。
 *   なければ、expireInSeconds まで次のジョブを塞ぐ。動いている間は、この半分の間隔で pg-boss が生存を記録する
 * - expireInSeconds：1 回の上限。過ぎると失敗になり、次の回が重なって動く。添付を 10 件ずつ読むか変換する回は、
 *   どの 1 件も時間の上限まで掛かると 100 分になるので、それより長くする。
 *   落ちたプロセスは heartbeatSeconds が見つけるので、短く終わるほかのジョブも同じ長さでよい
 * - retryLimit：失敗してもすぐには再試行しない。推論や変換のサーバーが止まっていれば再試行しても失敗し、残りは次の定期実行が続けるため
 */
export const ONE_AT_A_TIME = {
  policy: 'exclusive',
  retryLimit: 0,
  heartbeatSeconds: 30,
  expireInSeconds: 2 * 60 * 60,
} as const satisfies QueueOptions;

/**
 * プロセスを止めるときに、動いているジョブが終わるのを待つ時間の上限（ミリ秒）。ジョブはいまの 1 件を終えたら（埋め込みは途中でもやめて）返るので、ふだんは数秒で済む。
 * コンテナを止める側の待ち時間（deploy/compose.yaml の worker の stop_grace_period）は、これより長くする
 */
export const STOP_LIMIT_MS = 60_000;

/**
 * キューを作り、ジョブの中身を登録する。ジョブの失敗は pg-boss が DB に書くだけなので、原因をログにも書く。
 * 前の版が違う設定で作ったキューは、消して作り直す（pg-boss は policy をあとから変えられず、createQueue はあるキューの設定を変えない）。
 * 一緒に消えるジョブは、何をするかをほかの表から決める定期実行だけなので、次の回が同じ仕事をする
 */
export async function registerJob(
  boss: PgBoss,
  name: string,
  handle: () => Promise<void>,
  options: QueueOptions = {},
): Promise<void> {
  const existing = await boss.getQueue(name);
  const wanted = Object.entries(options) as [keyof QueueOptions, unknown][];
  if (existing !== null && wanted.some(([key, value]) => existing[key] !== value)) {
    await boss.deleteQueue(name);
  }
  await boss.createQueue(name, options);
  await boss.work(name, async () => {
    try {
      await handle();
    } catch (error) {
      getLogger(['worker']).error('ジョブ {name} が失敗した', { name, error });
      throw error;
    }
  });
}
