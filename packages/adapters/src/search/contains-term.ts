import { type SQL, type SQLWrapper, sql } from 'drizzle-orm';

/**
 * どれかの列が、語（NFC）をそのまま含むか。英字の大文字と小文字、列の文字が濁点を分けて書いてあるかは区別しない。
 * likequery（pg_bigm）が語の % _ \ を逃がす。検索の索引を作っていない、数の少ない行を探すときに使う
 */
export function containsTerm(columns: readonly SQLWrapper[], term: string): SQL {
  const pattern = sql`likequery(lower(${term}::text))`;
  return sql`(${sql.join(
    columns.map((column) => sql`lower(normalize(${column}, NFC)) like ${pattern}`),
    sql` or `,
  )})`;
}
