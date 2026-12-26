/**
 * 呼ぶたびに読み直す関数を作る。応答は、それより後に読み始めたものの応答がまだ出ていないときだけ出す。
 * 先に読み始めたものが先に返れば、あとの応答が来るまでのつなぎとして出し、
 * 遅れて返った古い応答が新しい応答を上書きすることはない
 */
export function newestRead<R>(
  read: () => Promise<R>,
  show: (value: R) => void,
  fail: () => void,
): () => void {
  let started = 0;
  let shown = 0;
  return () => {
    const call = ++started;
    const settle = (apply: () => void) => {
      if (call < shown) return;
      shown = call;
      apply();
    };
    read().then(
      (value) => settle(() => show(value)),
      () => settle(fail),
    );
  };
}
