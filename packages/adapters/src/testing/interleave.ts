/**
 * repository.findById を、読む前に other を 1 度だけ挟むものに差し替える。書いたあとに読み直す実装では、
 * 書き込みが確定してから応答を作るまでの間にほかの画面の書き込みが入る。
 * 挟めるのは findById を通した読み直しだけで、実装の中で直接 SQL を発行して読み直すものは見つからない
 */
export function interleaveOnFindById<T>(
  repository: { findById: (id: string) => Promise<T> },
  other: () => Promise<unknown>,
): void {
  const findById = repository.findById.bind(repository);
  let pending: (() => Promise<unknown>) | null = other;
  repository.findById = async (id) => {
    const run = pending;
    pending = null;
    await run?.();
    return findById(id);
  };
}
