import type { AuthorCount, TagCount } from './api';
import { matchingTags } from './header-search';
import { type NoteWords, tagParam } from './note-display';

/**
 * 検索の結果のページの、書いた人とタグの欄の候補。
 * 候補を選ぶと、いまの条件に足す（ヘッダーの検索の候補は人のページ・タグのページへ移る）。
 * value は欄が送る値（書いた人はユーザー名、タグは URL に載せる形の名前）、label は欄に出す名前、count はその人・タグの読めるノートの数
 */
export interface FilterOption {
  value: string;
  label: string;
  count: number;
}

/** 書いた人の候補の名前。同じ表示名や同じ姓の人を見分けられるよう、表示名と @ユーザー名を並べる */
export function authorLabel(user: Pick<AuthorCount, 'displayName' | 'handle'>): string {
  return `${user.displayName} @${user.handle}`;
}

/**
 * 書いた人の候補（GET /authors）。表示名かユーザー名に q を含む人を、送る値をユーザー名にして返す（確定はユーザー名で行う）。
 * 前後の空白を除いて空なら、API を呼ばずに空（API は空の q を断る）
 */
export async function authorOptions(
  q: string,
  read: (q: string) => Promise<AuthorCount[]>,
): Promise<FilterOption[]> {
  const text = q.trim();
  if (text === '') return [];
  return (await read(text)).map((author) => ({
    value: author.handle,
    label: authorLabel(author),
    count: author.count,
  }));
}

/**
 * タグの候補。タグの一覧（GET /tags）を、ヘッダーの検索の候補と同じく名前で絞る。入力が空なら一覧を読まずに空。
 * 送る値は tagParam（# で始まるタグも、検索の結果のページで同じタグを指す）
 */
export async function tagOptions(
  q: string,
  read: () => Promise<TagCount[]>,
  limit: number,
): Promise<FilterOption[]> {
  if (q.trim() === '') return [];
  return matchingTags(await read(), q, limit).map((tag) => ({
    value: tagParam(tag.name),
    label: tag.name,
    count: tag.count,
  }));
}

/**
 * 絞っている書いた人（URL の author）の名前。その人がいれば候補と同じ名前、無効になった人なら既存の表示と同じく「利用を終了したユーザー」、
 * いなければ（打ったユーザー名が違う）@ユーザー名
 */
export function conditionAuthorLabel(
  handle: string,
  user: Pick<AuthorCount, 'displayName' | 'handle' | 'disabled'> | null,
  { authorName }: Pick<NoteWords, 'authorName'>,
): string {
  if (user === null) return `@${handle}`;
  return user.disabled ? authorName(user) : authorLabel(user);
}
