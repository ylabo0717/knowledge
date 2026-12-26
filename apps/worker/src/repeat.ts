/**
 * work を、終わってから waitMs（失敗したら onError で知らせて retryMs）空けて繰り返す。前の回が終わるまで次を始めない。
 * pg-boss の定期実行は 1 分より短い間隔にできないので、もっと短く確かめたい仕事に使う。
 * 返す関数を呼ぶと繰り返しを止め、行っている回が終わったら返る
 */
export function repeat(
  work: () => Promise<void>,
  {
    waitMs,
    retryMs,
    onError,
  }: { waitMs: number; retryMs: number; onError: (error: unknown) => void },
): () => Promise<void> {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    let next = waitMs;
    try {
      await work();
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
  return () => {
    stopped = true;
    clearTimeout(timer);
    return running;
  };
}
