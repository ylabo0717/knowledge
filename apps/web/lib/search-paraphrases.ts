import {
  SEARCH_PARAPHRASE_GROUPS_MAX,
  SEARCH_PARAPHRASE_PHRASES_MAX,
  SEARCH_PARAPHRASE_PHRASES_MIN,
  SEARCH_PARAPHRASE_SEPARATORS,
  SEARCH_QUERY_MAX_LENGTH,
  searchParaphraseGroup,
  siteSettings,
} from '@knowledge/contract';
import type { z } from 'zod';
import type { Words } from '../i18n/words';

/**
 * 全体設定の言い換えの辞書（契約の searchParaphrases）を、管理画面の欄で編集する文字にする・文字から戻す。
 * 1 行に 1 組で、組の言い方を区切り（契約の SEARCH_PARAPHRASE_SEPARATORS）でつなぐ。言い方に改行と区切りは使えない（契約の searchParaphraseGroup）
 */

/** 組の言い方の区切り（どれか 1 文字）。書くときは「、」でつなぐ */
const SEPARATORS = new RegExp(`[${SEARCH_PARAPHRASE_SEPARATORS}]`);

/** 辞書を欄の文字にする */
export function paraphrasesText(groups: readonly (readonly string[])[]): string {
  return groups.map((group) => group.join('、')).join('\n');
}

/**
 * 欄の文字を辞書に戻す。空の行と、前後の空白・空の言い方は除く。組の形は契約で確かめ、合わなければ何行目か（組の数の上限なら行なし）と
 * 直し方を、画面の言語で返す
 */
export function paraphrasesFromText(
  text: string,
  t: Words<'SearchParaphrases'>,
): { groups: string[][] } | { error: string } {
  const rows = text.split(/\r?\n/).flatMap((line, index) => {
    const phrases = line
      .split(SEPARATORS)
      .map((phrase) => phrase.trim())
      .filter((phrase) => phrase !== '');
    return phrases.length === 0 ? [] : [{ line: index + 1, phrases }];
  });
  const checked = checkGroups(
    rows.map((row) => row.phrases),
    t,
  );
  if ('groups' in checked) return checked;
  const row = checked.at === undefined ? undefined : rows[checked.at];
  return {
    error:
      row === undefined ? checked.error : t('atLine', { line: row.line, error: checked.error }),
  };
}

/** 契約に合わないわけを文にする。path の長さは、辞書なら 0、組なら 1、言い方なら 2 */
function issueText(issue: z.core.$ZodIssue | undefined, t: Words<'SearchParaphrases'>): string {
  const [depth, code] = [issue?.path.length, issue?.code];
  if (depth === 0 && code === 'too_big') {
    return t('tooManyGroups', { max: SEARCH_PARAPHRASE_GROUPS_MAX });
  }
  if (depth === 1 && code === 'too_small') {
    return t('tooFewPhrases', { min: SEARCH_PARAPHRASE_PHRASES_MIN });
  }
  if (depth === 1 && code === 'too_big') {
    return t('tooManyPhrases', { max: SEARCH_PARAPHRASE_PHRASES_MAX });
  }
  if (depth === 2 && code === 'too_big') {
    return t('phraseTooLong', { max: SEARCH_QUERY_MAX_LENGTH });
  }
  if (depth === 2 && code === 'invalid_format') {
    return t('separator', { separators: [...SEARCH_PARAPHRASE_SEPARATORS].join(' ') });
  }
  return t('invalid');
}

/** 辞書の形を契約で確かめる。合わなければ、そのわけと、合わない組の位置（組の数の上限なら省く）を返す */
function checkGroups(
  groups: string[][],
  t: Words<'SearchParaphrases'>,
): { groups: string[][] } | { error: string; at?: number } {
  const parsed = siteSettings.shape.searchParaphrases.safeParse(groups);
  if (parsed.success) return { groups: parsed.data };
  const [issue] = parsed.error.issues;
  const at = issue?.path[0];
  return {
    error: issueText(issue, t),
    ...(typeof at === 'number' && { at }),
  };
}

/** 2 つの言葉を、辞書の同じ組にできるか（どちらにも区切りがなく、長すぎない） */
export const canParaphrase = (words: readonly string[]): boolean =>
  searchParaphraseGroup.safeParse(words).success;

/** 組に言葉があるか。英字の大文字と小文字は区別しない（検索の言い換えの照合と同じ） */
const hasPhrase = (group: readonly string[], word: string) =>
  group.some((phrase) => phrase.toLowerCase() === word.toLowerCase());

/** 2 つの言葉が、もう同じ組にあるか */
export const isParaphrased = (
  groups: readonly (readonly string[])[],
  [a, b]: readonly [string, string],
): boolean => groups.some((group) => hasPhrase(group, a) && hasPhrase(group, b));

/**
 * 2 つの言葉を、言い換えとして辞書に足す。どちらかを含む組があればそこに足し、なければ新しい組にする。
 * 足すと契約の上限を超えるなら、直し方を返す
 */
export function addParaphrase(
  groups: readonly (readonly string[])[],
  words: readonly [string, string],
  t: Words<'SearchParaphrases'>,
): { groups: string[][] } | { error: string } {
  const added = groups.map((group) => [...group]);
  if (isParaphrased(groups, words)) return { groups: added };
  const group = added.find((phrases) => words.some((word) => hasPhrase(phrases, word)));
  if (group === undefined) added.push([...words]);
  else group.push(...words.filter((word) => !hasPhrase(group, word)));
  return checkGroups(added, t);
}
