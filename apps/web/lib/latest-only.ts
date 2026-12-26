/**
 * 最後に選んだ値だけを、1 本ずつ送る関数を作る。送っている間に呼ばれた値は、前の送信が返ってから送り、
 * それまでにさらに呼ばれていれば送らない。並べて送ると、後から届いた古い値で上書きされることがあるため。
 * 返す Promise は、その呼び出しが最後のままなら送った結果に、あとから呼ばれていれば undefined になる
 */
export function latestOnly<T, R>(
  send: (value: T) => Promise<R>,
): (value: T) => Promise<R | undefined> {
  let queue: Promise<unknown> = Promise.resolve();
  let latest = 0;
  return (value) => {
    const call = ++latest;
    const result = queue.then(async () => {
      if (call !== latest) return undefined;
      const sent = await send(value);
      return call === latest ? sent : undefined;
    });
    queue = result.catch(() => undefined);
    return result;
  };
}
