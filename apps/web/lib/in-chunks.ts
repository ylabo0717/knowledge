/**
 * keys の重なりを除き、max 件ずつに分けて並べて取る。取れなかった回（API の不調）のものは返さず、本文に添えるもののために本文を落とさない
 */
export async function fetchInChunks<K, V>(
  keys: readonly K[],
  max: number,
  find: (chunk: K[]) => Promise<V[]>,
): Promise<V[]> {
  const unique = [...new Set(keys)];
  const chunks: K[][] = [];
  for (let i = 0; i < unique.length; i += max) chunks.push(unique.slice(i, i + max));
  return (await Promise.all(chunks.map((chunk) => find(chunk).catch(() => [])))).flat();
}
