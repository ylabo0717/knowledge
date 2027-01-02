/** 中身が、形の名前ごとの形の並びになっている項目。名前は利用者に見せる項目の名前なので、落とさない */
const NAMED = new Set(['properties', '$defs']);

/**
 * ツールの入出力の形（JSON Schema）から、ほかの所で分かることのくり返しを除く。一覧はつなぐたびに送り、AI が読むため。
 * 除くもの: 形の種類（format）があるときの長い正規表現、JSON の整数がもともと持つ範囲、MCP の既定と同じ書式の版。
 * 応答の形では、知らない項目を断る印も除く（あとから項目を足しても、前の一覧を持つクライアントが応答を断らない）。
 *
 * 引数の形では、長さの決まった並び（zod の tuple）の、続きを断る印（items: false）を、要素の形に言い換える。
 * VS Code の Copilot は、配列の items が false のツールを選ぶと会話の送信ごと断り、Codex は要素を文字列だと AI に伝える。
 * 長さは zod が付ける maxItems が抑え、どちらも位置ごとの形（prefixItems）を読まないので、items にも同じ形を書く。
 * 引数の確かめには、変える前の形（zod）を使うので、受け付ける引数は変わらない
 */
export function compactSchema<T>(schema: T, io: 'input' | 'output'): T {
  const compact = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(compact);
    if (typeof value !== 'object' || value === null) return value;
    const entries = Object.entries(value)
      .filter(
        ([key, each]) =>
          !(
            key === '$schema' ||
            (key === 'pattern' && 'format' in value) ||
            (key === 'minimum' && each === Number.MIN_SAFE_INTEGER) ||
            (key === 'maximum' && each === Number.MAX_SAFE_INTEGER) ||
            (io === 'output' && key === 'additionalProperties' && each === false)
          ),
      )
      .map(([key, each]) => {
        if (io === 'input' && key === 'items' && each === false && 'prefixItems' in value)
          return [key, { anyOf: compact(value.prefixItems) }];
        return [key, NAMED.has(key) ? mapValues(each, compact) : compact(each)];
      });
    return Object.fromEntries(entries);
  };
  return compact(schema) as T;
}

const mapValues = (named: object, change: (value: unknown) => unknown) =>
  Object.fromEntries(Object.entries(named).map(([name, value]) => [name, change(value)]));
