import { identifierBoundaries, wholeTermPattern } from '@knowledge/core';
import { type SQL, type SQLWrapper, sql } from 'drizzle-orm';

/**
 * どれかの列が、語（NFC）をそのまま含むか。英字の大文字と小文字、列の文字が濁点を分けて書いてあるかは区別しない。
 * likequery（pg_bigm）が語の % _ \ を逃がす。wholeIdentifiers なら、語の頭と終わりの識別子は識別子全体で照合する（検索の索引の termIn と同じ）。
 * 検索の索引を作っていない、数の少ない行を探すときに使う
 */
export function containsTerm(
  columns: readonly SQLWrapper[],
  term: string,
  wholeIdentifiers = false,
): SQL {
  const { before, after } = identifierBoundaries(term);
  const whole = wholeIdentifiers && (before !== '' || after !== '');
  const contains = (column: SQLWrapper) =>
    whole
      ? sql`normalize(${column}, NFC) ~* ${wholeTermPattern(term)}`
      : sql`lower(normalize(${column}, NFC)) like likequery(lower(${term}::text))`;
  return sql`(${sql.join(columns.map(contains), sql` or `)})`;
}
