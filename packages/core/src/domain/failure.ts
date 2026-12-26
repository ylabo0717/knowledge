/**
 * エラーの分類。エラーの名前と、原因をたどって見つけたコード（DB なら SQLSTATE）だけで、文は含まない。
 * DB の失敗の文には SQL の引数（ノートの本文や検索語）が入るので、ログや記録にはこれだけを残す
 */
export function errorKind(error: unknown): { name: string; code?: string } {
  const name = error instanceof Error ? error.name : typeof error;
  let cause = error;
  // 原因の連なりは輪になることがあるので、数段だけたどる
  for (let depth = 0; depth < 5 && cause instanceof Object; depth++) {
    const { code, cause: next } = cause as { code?: unknown; cause?: unknown };
    if (typeof code === 'string') return { name, code };
    cause = next;
  }
  return { name };
}

/** エラーの分類を、記録に残す 1 つの文字列にする（例: TypeError、Error 23505） */
export function failureReason(error: unknown): string {
  const { name, code } = errorKind(error);
  return code === undefined ? name : `${name} ${code}`;
}
