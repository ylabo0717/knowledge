/**
 * タグ。題と同じくノートの項目として付け、公開するとほかの人に見える。
 * 付けた人が書いた表記（name）のまま見せ、同じタグかどうかは鍵（key）で比べる。
 * このパッケージは外部の製品（DB、検索、ストレージ、認証など）を一切 import しない。
 */

declare const tagKeyBrand: unique symbol;

/**
 * 同じタグかを比べる鍵。大文字と小文字だけが違う表記は同じ鍵になる。
 * 表記との比べ間違いを型で止めるため、string としては使えない型にする。中身の文字列が要るのは、DB に渡すときと並べるときだけ（tagKeyText）
 */
export type TagKey = { readonly [tagKeyBrand]: never };

/** 見せる表記と、比べる鍵 */
export interface Tag {
  key: TagKey;
  name: string;
}

/**
 * タグの表記をそろえる。全角と半角をそろえ（NFKC）、前後の空白を除き、続いた空白を 1 つにする。大文字と小文字は付けた人のまま残す。
 * 改行・タブ・制御文字は空白と同じに扱う（貼り付けた文字に混ざっていても断らず、見えない文字だけが違うタグも作らせない）。
 * 契約の tagName に写している（apps/api の copied-rules.test.ts で突き合わせる）
 */
export function tagName(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim();
}

/** 表記（そろえる前のものでもよい）の、比べる鍵 */
export function tagKey(name: string): TagKey {
  return tagName(name).toLowerCase() as unknown as TagKey;
}

/** 鍵の中身。DB に渡すとき、文字コードの順に並べるとき、見せる表記がほかにないときに使う */
export const tagKeyText = (key: TagKey): string => key as unknown as string;

/** 書かれた文字の指すタグ */
export const tagOf = (text: string): Tag => ({ key: tagKey(text), name: tagName(text) });

/** ノートに付けるタグの表記をそろえ、同じタグになるものは最初の 1 つの表記だけを付けた順に残す */
export function uniqueTagNames(names: readonly string[]): string[] {
  const tags = names.map(tagOf);
  return tags
    .filter(({ key }, index) => tags.findIndex((other) => other.key === key) === index)
    .map(({ name }) => name);
}

/** mine のうち、others にもあるタグ。表記と順は mine のもの */
export function sharedTagNames(mine: readonly string[], others: readonly string[]): string[] {
  const keys = new Set(others.map(tagKey));
  return mine.filter((name) => keys.has(tagKey(name)));
}

/** タグの表記 1 つと、その表記で付いたノートの数。同じタグでも表記が違えば分かれる */
export interface TagNameCount extends Tag {
  count: number;
}

/** タグを集めて見せるときの、表記と、そのタグが付いたノートの数 */
export interface TagCount {
  name: string;
  count: number;
}

/**
 * 表記ごとの数を、タグごとに 1 つにまとめる。見せる表記は、いちばん多くのノートに付いたもの。
 * 同じ数なら文字コードの順で先のもの（大文字が先）にし、読むたびに変わらないようにする
 */
export function mergeTagNames(counts: readonly TagNameCount[]): TagNameCount[] {
  // 同じ表記の行が分かれていれば、足してから比べる
  const byName = new Map<string, TagNameCount>();
  for (const one of counts) {
    byName.set(one.name, { ...one, count: one.count + (byName.get(one.name)?.count ?? 0) });
  }
  const merged = new Map<TagKey, { total: number; most: TagNameCount }>();
  for (const one of byName.values()) {
    const known = merged.get(one.key);
    merged.set(one.key, {
      total: (known?.total ?? 0) + one.count,
      most: known === undefined || shownBefore(one, known.most) ? one : known.most,
    });
  }
  return [...merged.values()].map(({ total, most }) => ({ ...most, count: total }));
}

const shownBefore = (a: TagNameCount, b: TagNameCount): boolean =>
  a.count === b.count ? a.name < b.name : a.count > b.count;
