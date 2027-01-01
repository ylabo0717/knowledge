import { useEffect, useMemo, useState } from 'react';

/** 確定する前の確認の成り行き。失敗したら retry で確かめ直せる */
export type Check<T> =
  | { kind: 'pending' }
  | { kind: 'failed'; message?: string; retry: () => void }
  | { kind: 'ready'; value: T };

/** run が替わるたびに確かめる。run が null なら、確かめるものがないので undefined */
export function useCheck<T>(
  run: (() => Promise<{ value: T } | { message: string }>) | null,
): Check<T> | undefined {
  const [attempt, setAttempt] = useState(0);
  // 本文を戻したときや再試行でも、前の確認結果で一瞬でも確定できてはいけない。
  const request = useMemo(() => ({ run, retry: () => setAttempt(attempt + 1) }), [run, attempt]);
  const [answer, setAnswer] = useState<{ request: typeof request; check: Check<T> } | null>(null);
  useEffect(() => {
    const { run, retry } = request;
    if (!run) return;
    let current = true;
    const stop = () => {
      current = false;
      clearTimeout(timer);
    };
    const finish = (check: Check<T>) => {
      if (!current) return;
      stop();
      setAnswer({ request, check });
    };
    // 通信が終わらなくても再試行できるようにし、期限を過ぎて届いた応答は捨てる。
    const timer = setTimeout(() => finish({ kind: 'failed', retry }), 30_000);
    void run()
      .then((result) => {
        if ('value' in result) finish({ kind: 'ready', value: result.value });
        else finish({ kind: 'failed', message: result.message, retry });
      })
      .catch(() => finish({ kind: 'failed', retry }));
    return stop;
  }, [request]);
  if (!run) return;
  return answer?.request === request ? answer.check : { kind: 'pending' };
}
