/**
 * 検索語の識別子（ERR_42・v1.2・#123・404 など）。識別子は文字列の一致を優先するので、辞書の言い換えでは替えず
 * （paraphrase.ts）、おすすめとすべての語の検索（match が hybrid・all）では、識別子の続きに読める文字に接するところでは一致させない
 * （ERR_42 は ERR_420 に、v1.2 は v1.20 に一致しない）
 */

/** 識別子をつくる文字 */
export const IDENTIFIER_CHARACTER = /[A-Za-z0-9_.#-]/;

/** 識別子をつくる文字の並び */
const IDENTIFIER_RUN = new RegExp(`${IDENTIFIER_CHARACTER.source}+`, 'g');

/** 識別子は、識別子をつくる文字の並びのうち、数字を含む 2 文字以上のもの。1 文字の数字（「先頭の0が消える」の 0）は言葉の一部とみなす */
const isIdentifierRun = (run: string) => run.length >= 2 && /\d/.test(run);

/** 言葉の中の識別子を、言葉の順に返す */
export const identifiersOf = (text: string): string[] =>
  (text.match(IDENTIFIER_RUN) ?? []).filter(isIdentifierRun);

/** 語全体が 1 つの識別子か */
export const isIdentifier = (word: string): boolean => {
  const [run] = identifiersOf(word);
  return run === word;
};

/**
 * 検索の語がどれも識別子か。おすすめの検索（match が hybrid）はこのとき意味検索をせず、識別子全体の一致だけで探す
 * （識別子は文字列の一致を優先する）
 */
export const identifiersOnly = (terms: readonly string[]): boolean => terms.every(isIdentifier);

/** 正規表現で特別な意味を持つ文字を、書いたまま探すようにする（PostgreSQL の正規表現でも同じ意味になる文字だけを逃がす） */
export const escapeRegExp = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/**
 * 識別子の前に接すると、識別子の続きに読める文字。英数字と _ か、英数字と _ に続く . # -（x.ERR_42・foo-ERR_42 の ERR_42 は一致させない）
 */
const NOT_AFTER_IDENTIFIER = '(?<![A-Za-z0-9_])(?<![A-Za-z0-9_][.#-])';

/**
 * 識別子のあとに接すると、識別子の続きに読める文字。英数字と _ か、英数字と _ が続く . # -（v1.2.3・ERR_42-A は v1.2・ERR_42 に一致させない）。
 * 英数字の続かない . # -（文の終わりの「v1.2.」）は境界とみなす
 */
const NOT_BEFORE_IDENTIFIER = '(?![A-Za-z0-9_])(?![.#-][A-Za-z0-9_])';

/**
 * 語の頭と終わりの識別子の外側に置く、前後に接する文字の条件（正規表現）。頭（終わり）の識別子をつくる文字の並びが識別子でなければ、その側は空
 */
export function identifierBoundaries(term: string): { before: string; after: string } {
  const head = /^[A-Za-z0-9_.#-]+/.exec(term)?.[0] ?? '';
  const tail = /[A-Za-z0-9_.#-]+$/.exec(term)?.[0] ?? '';
  return {
    before: isIdentifierRun(head) ? NOT_AFTER_IDENTIFIER : '',
    after: isIdentifierRun(tail) ? NOT_BEFORE_IDENTIFIER : '',
  };
}

/** 語の頭か終わりが識別子か。true なら、識別子全体で照合するか、途中にも一致させるかで、語の一致が変わる */
export function hasIdentifierEdge(term: string): boolean {
  const { before, after } = identifierBoundaries(term);
  return before !== '' || after !== '';
}

/**
 * term をそのままの文字として探し、語の頭と終わりの識別子は識別子全体で一致させる正規表現（英字の大小を区別しない照合で使う）。
 * 先読みと後読みと文字の範囲だけを使うので、JavaScript の RegExp（i）でも PostgreSQL の ~* でも同じ意味になる
 */
export function wholeTermPattern(term: string): string {
  const { before, after } = identifierBoundaries(term);
  return `${before}${escapeRegExp(term)}${after}`;
}

/**
 * エラーコード（ERR_数字）。識別子全体で見つける（ERR_420・XERR_42・ERR_42A の中に ERR_42 を見つけない）。
 * 数字は 64 桁まで。検索の索引に 1 つの値として入れるので、索引に入らない長さのもので、ノートごと索引に入らなくなるのを防ぐ
 */
const ERROR_CODE = new RegExp(
  `${NOT_AFTER_IDENTIFIER}ERR_\\d{1,64}${NOT_BEFORE_IDENTIFIER}`,
  'giu',
);

/** text にあるエラーコードを、書いたままの文字と位置で、出た順にすべて返す（英字の大小は区別しない） */
export const errorCodesIn = (text: string): { text: string; at: number }[] =>
  Array.from(text.matchAll(ERROR_CODE), (m) => ({ text: m[0], at: m.index }));

/** text に、どの識別子も識別子全体で含むか（英字の大小は区別しない） */
export const hasIdentifiers = (text: string, identifiers: readonly string[]): boolean =>
  identifiers.every((identifier) => new RegExp(wholeTermPattern(identifier), 'iu').test(text));
