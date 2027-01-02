/**
 * work を、終わってから waitMs（失敗したら onError で知らせて retryMs）空けて繰り返す。前の回が終わるまで次を始めない。
 * 外の返事を待つ仕事のように次の回を待たせたくないものは、work がその約束を並べて返す。失敗すれば onError で知らせる（次の回は遅らせない）。
 * pg-boss の定期実行は 1 分より短い間隔にできないので、もっと短く確かめたい仕事に使う。
 * 返す関数を呼ぶと繰り返しを止め、行っている回と、待たせずに続けている仕事が終わったら返る
 */
export function repeat(
  work: () => Promise<readonly Promise<void>[] | void>,
  {
    waitMs,
    retryMs,
    onError,
  }: { waitMs: number; retryMs: number; onError: (error: unknown) => void },
): () => Promise<void> {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ongoing = new Set<Promise<void>>();
  const run = async () => {
    let next = waitMs;
    try {
      for (const job of (await work()) ?? []) {
        const settled = job.catch(onError).then(() => {
          ongoing.delete(settled);
        });
        ongoing.add(settled);
      }
    } catch (error) {
      onError(error);
      next = retryMs;
    }
    if (stopped) return;
    timer = setTimeout(() => {
      running = run();
    }, next);
  };
  let running = run();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
    await Promise.all(ongoing);
  };
}
