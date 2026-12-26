/** 見えているか（タブが前面にあるか）を知らせるもの。ブラウザーでは document を渡す */
export interface VisibilitySource {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/**
 * source が見えている時間が合わせて ms になったら、onReached を 1 回だけ呼ぶ。
 * 隠れている間は数えず、また見えたら続きから数える。返す関数を呼ぶと、まだ呼んでいなければ取りやめる
 */
export function afterVisibleFor(
  source: VisibilitySource,
  ms: number,
  onReached: () => void,
): () => void {
  let remaining = ms;
  /** 見えている間だけ動かすタイマーと、数え始めた時刻 */
  let running: { timer: ReturnType<typeof setTimeout>; since: number } | null = null;

  const pause = () => {
    if (running === null) return;
    clearTimeout(running.timer);
    remaining -= performance.now() - running.since;
    running = null;
  };
  const cancel = () => {
    pause();
    source.removeEventListener('visibilitychange', update);
  };
  function update() {
    if (source.visibilityState !== 'visible') return pause();
    if (running !== null) return;
    running = {
      timer: setTimeout(() => {
        cancel();
        onReached();
      }, remaining),
      since: performance.now(),
    };
  }

  source.addEventListener('visibilitychange', update);
  update();
  return cancel;
}

/** run を、すぐと、見えるようになったときと、見えている間は ms ごとに呼ぶ。返す関数を呼ぶとやめる */
export function whileVisible(source: VisibilitySource, ms: number, run: () => void): () => void {
  const runIfVisible = () => {
    if (source.visibilityState === 'visible') run();
  };
  runIfVisible();
  const timer = setInterval(runIfVisible, ms);
  source.addEventListener('visibilitychange', runIfVisible);
  return () => {
    clearInterval(timer);
    source.removeEventListener('visibilitychange', runIfVisible);
  };
}
