import { readdirSync, readFileSync } from 'node:fs';
import { schema } from '@knowledge/db';
import { getTableName, isTable } from 'drizzle-orm';
import { expect, it } from 'vitest';

/**
 * テーブルに書くのは、そのテーブルを持つ 1 つのモジュールだけにする。ほかから書くと、持ち主が守る決まり（ロックの順や一緒に書くイベント）が破れる。
 * 例外は、どのモジュールも自分の変更と同じトランザクションで書く記録と、無効にした人や端末をなくした人のログインの手段をまとめて使えなくするユーザーのモジュール
 */
const SHARED = new Map([
  ['api_tokens', new Set(['tokens', 'users'])],
  ['audit_logs', new Set(['notes', 'setting-groups', 'users', 'webhooks'])],
  ['login_codes', new Set(['login-codes', 'users'])],
  ['login_links', new Set(['login-codes', 'users'])],
  ['outbox_events', new Set(['attachments', 'comments', 'likes', 'notes', 'outbox'])],
  ['sessions', new Set(['sessions', 'users'])],
]);

const tables = new Map(
  Object.entries(schema).flatMap(([name, table]) =>
    isTable(table) ? [[name, getTableName(table)] as const] : [],
  ),
);

/** ソースが書くテーブルの、DB での名前。Drizzle の呼び出しと、そのまま書いた SQL の両方から集める */
function writtenTables(source: string): string[] {
  const [, names = ''] = source.match(/const \{([^}]*)\} = schema;/) ?? [];
  const aliases = new Map(
    [...names.matchAll(/(\w+): (\w+)/g)].map(([, name = '', alias = '']) => [alias, name]),
  );
  const calls = source.matchAll(/\b(?:db|tx)\s*\.(?:insert|update|delete)\(([^)]*)\)/g);
  const statements = source.matchAll(/\b(?:insert into|delete from|update) \$\{(\w+)\}/g);
  const raw = source.matchAll(/\b(?:insert into|delete from) (\w+)/g);
  return [
    ...[...calls, ...statements].flatMap(([code, variable = '']) => {
      const name = variable.replace(/^schema\./, '');
      // テーブルを引数で受け取る関数は、引数の型に並ぶテーブルのどれにも書くとみなす
      const [, types] = source.match(new RegExp(`\\b${name}: (typeof [\\w |]+)`)) ?? [];
      const candidates = types?.replaceAll('typeof ', '').split(' | ') ?? [name];
      return candidates.map((candidate) => {
        const table = tables.get(aliases.get(candidate) ?? candidate);
        if (table === undefined) throw new Error(`どのテーブルに書くのか分からない: ${code}`);
        return table;
      });
    }),
    ...[...raw].map(([, table = '']) => table),
  ];
}

it('テーブルに書くモジュールは、例外のほかは 1 つだけ', () => {
  const writers = new Map<string, Set<string>>();
  for (const path of readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' })) {
    if (!path.endsWith('.ts') || path.endsWith('.test.ts')) continue;
    const [module = ''] = path.split('/');
    for (const table of writtenTables(readFileSync(`${import.meta.dirname}/${path}`, 'utf8'))) {
      writers.set(table, (writers.get(table) ?? new Set()).add(module));
    }
  }
  expect(new Map([...writers].filter(([, modules]) => modules.size > 1))).toEqual(SHARED);
  // 別名で書くテーブルと、SQL をそのまま書くテーブルも数えている
  expect(writers.get('search_embedding_pending')).toEqual(new Set(['search']));
  expect(writers.get('user_active_days')).toEqual(new Set(['usage']));
});
