import { tagKey, tagName } from '@knowledge/contract';
import type { TagCount } from './api';

/** トップとタグのページに並べる人気のタグの数 */
export const POPULAR_TAG_LIMIT = 10;
/** 狭い画面（スマホ）で並べる人気のタグの数。「すべてのタグ」と合わせてほぼ 1 行に収め、最初のノートを下げない。続きは「すべてのタグ」で見る */
export const POPULAR_TAG_PHONE_LIMIT = 3;

/** 人気のタグの 1 つ。selected はいま絞り込んでいるタグ */
export interface TagBarItem extends TagCount {
  selected: boolean;
  /** 狭い画面では出さない */
  wideOnly?: boolean;
}

/**
 * 人気のタグの並び。tags は GET /tags の数の多い順のまま受け取り、上から limit 個を出す。
 * current（URL に書いたままのタグ）を渡すと、大文字と小文字などの表記の違いによらず見分けて印を付け、上位に入らなければ最後に足す。
 * phoneLimit を渡すと、それを超えた分を狭い画面では出さない（選んだタグは外せるよう、いつも出す）
 */
export function tagBar(
  tags: readonly TagCount[],
  { limit, phoneLimit, current }: { limit: number; phoneLimit?: number; current?: string },
): TagBarItem[] {
  const selected = current === undefined ? undefined : tagKey(current);
  const items = tags.slice(0, limit).map((tag, i) => {
    const isSelected = tagKey(tag.name) === selected;
    return {
      ...tag,
      selected: isSelected,
      ...(phoneLimit !== undefined && { wideOnly: i >= phoneLimit && !isSelected }),
    };
  });
  if (selected === undefined || items.some((item) => item.selected)) return items;
  const rest = tags.find((tag) => tagKey(tag.name) === selected);
  return rest === undefined ? items : [...items, { ...rest, selected: true }];
}

/**
 * URL に書いたままのタグ（tag）を、画面で見せる表記にする。tags（GET /tags）に同じタグがあれば、集めて見せる表記（読む人の一覧でいちばん多いもの）、
 * なければ（まだ使われていない）URL の表記をそろえたもの
 */
export function sharedTagName(tags: readonly TagCount[], tag: string): string {
  const key = tagKey(tag);
  return tags.find(({ name }) => tagKey(name) === key)?.name ?? tagName(tag);
}
