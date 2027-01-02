import {
  NOTE_TAGS_MAX,
  noteTag,
  tagKey,
  tagKeyText,
  tagName,
  toStorableText,
} from '@knowledge/contract';
import { inConversion } from './ime';

/**
 * 書く画面のタグの欄で打った文字を、付けるタグにする。読点・カンマ・改行・タブで区切り、先頭の # と ＃ は外す（ハッシュタグの癖で打っても付くように）。
 * 先頭が # か ＃ のときだけ、空白の後の # と ＃ でも区切る（「GitHub Copilot」「Issue #36」は 1 個の名前）。
 * 小文字だけで打った語は、使われているタグ（known）に同じタグがあれば、その表記で付ける。大文字を打った表記は、選んで打ったものなので変えない。
 * known が届く前に付けたタグも、あとからそろえない（勝手に変わって、未公開の変更ができるため）。
 * 付いているものと同じタグ（大文字と小文字だけの違いも）は重ねず、NOTE_TAGS_MAX を超える分と API が受け付けないもの（noteTag）は入力欄に残す。
 * 付けると保存が 400 になり続けるため（保存できない文字は、その文字だけを取り除いて付ける）
 */
export function addTags(
  current: readonly string[],
  typed: string,
  known: readonly string[] = [],
): { tags: string[]; remaining: string[]; invalid: boolean } {
  const tags = [...current];
  const seen = new Set(current.map(tagKey));
  const remaining: string[] = [];
  let invalid = false;
  const parts = toStorableText(typed)
    .split(/[,，、\r\n\t]+/)
    .flatMap((part) => (/^\s*[#＃]/.test(part) ? part.split(/\s(?=[#＃])/) : [part]));
  for (const part of parts) {
    const name = tagName(part).replace(/^[#\s]+/, '');
    const key = tagKey(name);
    if (!name || seen.has(key)) continue;
    seen.add(key);
    const valid = noteTag.safeParse(name).success;
    if (!valid || tags.length >= NOTE_TAGS_MAX) {
      remaining.push(name);
      if (!valid) invalid = true;
      continue;
    }
    const shared = name === tagKeyText(key) ? known.find((tag) => tagKey(tag) === key) : undefined;
    tags.push(shared ?? name);
  }
  return { tags, remaining, invalid };
}

/** 何も打っていない欄の下に並べる候補の数。重ねて出すので、本文を隠しすぎないよう 2 行ほどに収める */
const TAG_SUGGESTION_LIMIT = 8;

/** 自分が付けてきたタグ（own、付けた数の多い順）のうち、まだ付けていないものを、上から候補の数だけ返す。大文字と小文字だけが違うタグも、付けたものとみなす */
export function tagSuggestions(own: readonly string[], added: readonly string[]): string[] {
  const keys = new Set(added.map(tagKey));
  return own.filter((tag) => !keys.has(tagKey(tag))).slice(0, TAG_SUGGESTION_LIMIT);
}

/** 打っている途中に区切りの文字を打ったか。打ったら、そこまでをタグにする */
export const endsWithSeparator = (typed: string): boolean => /[,，、]$/.test(typed);

/**
 * 改行かタブの入った文字（表の列や箇条書き）を貼り付けたら、欄の選んだところに入れた、すぐにタグにする文字。
 * 1 行の欄にそのまま貼り付けると、ブラウザーが改行を除くか空白に変えて、どこで区切るかが分からなくなる。どちらも入っていなければ、ブラウザーに任せる（null）
 */
export function pastedTags(
  field: Pick<HTMLInputElement, 'value' | 'selectionStart' | 'selectionEnd'>,
  pasted: string,
): string | null {
  if (!/[\r\n\t]/.test(pasted)) return null;
  const { value, selectionStart, selectionEnd } = field;
  return `${value.slice(0, selectionStart ?? undefined)}${pasted}${value.slice(selectionEnd ?? value.length)}`;
}

/**
 * 打った文字をタグにする Enter か。日本語の変換（IME）の中の Enter と、変換を確定した Enter はタグにしない。
 * inConversion は Enter のときだけ見る（Android の画面のキーボードは、変換していなくても Backspace などに 229 を付けることがある）
 */
export const entersTag = (key: { key: string; isComposing: boolean; keyCode: number }): boolean =>
  key.key === 'Enter' && !inConversion(key);
