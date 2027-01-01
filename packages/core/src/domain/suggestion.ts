import { attachmentIdsIn } from './attachment.js';
import type { BodyRange } from './markup.js';

/**
 * 下書きへの修正提案。出した側（書き手の外部の AI）は本文を変えず、「ここをこう直す」を 1 件ずつ預ける。
 * 下書きに入れるかは、書き手が画面で 1 件ずつ決める
 */

/** 預けた修正提案の状態。open から一度だけ進み、そのあとは変わらない */
export type SuggestionStatus = 'open' | SuggestionOutcome;

/** 閉じ方。applied は下書きに入れた、declined は見送った、handled は書き手が別の形で直した、withdrawn は出した側が取り下げた */
export type SuggestionOutcome = 'applied' | 'declined' | 'handled' | 'withdrawn';

export type SuggestionCategory =
  'typo' | 'readability' | 'beginner' | 'accuracy' | 'consistency' | 'link' | 'other';

export type SuggestionPriority = 'high' | 'medium' | 'low';

/**
 * 本文の段落（見出し・表・コード・脚注の定義などは含めない）。原文の一部を、文字として書き換えてよい所を決めるのに使う。
 * 位置はどれも、本文の原文の添字
 */
export interface TextBlock {
  /** すぐ上の最上位の見出しの文字。最初の見出しより前か、見出しに文字がなければ null */
  heading: string | null;
  range: BodyRange;
  /** 原文の文字と画面の文字が 1 対 1 に対応する所（原文の順）。装飾・リンク・コードなどの中は含めず、行と記法で分ける */
  plain: readonly BodyRange[];
}

/** 本文と、その段落（MarkdownRenderer.textBlocks） */
export interface ParsedBody {
  body: string;
  blocks: readonly TextBlock[];
}

/** 直す文がある所。版が進んでも同じ所を見分けられるよう、位置ではなく、見出しと段落の全文で指す */
export interface TextTarget {
  /** 段落のすぐ上の見出しの文字（TextBlock の heading） */
  heading: string | null;
  /** 段落の原文 */
  paragraph: string;
  /** 段落の原文の中の、直す文の始まり */
  start: number;
}

/** 段落の中の文を 1 か所、別の文に替える案 */
export interface TextSuggestion {
  kind: 'text';
  target: TextTarget;
  original: string;
  replacement: string;
}

/** 案の中身。種類ごとに別の形 */
export type SuggestionContent = TextSuggestion;

export interface Suggestion {
  id: string;
  noteId: string;
  content: SuggestionContent;
  /** 直す理由 */
  reason: string;
  category: SuggestionCategory | null;
  priority: SuggestionPriority | null;
  /** 根拠（参照した資料など） */
  evidence: string | null;
  /** 出した側。認証から決め、要求の本文では受け取らない */
  origin: { kind: 'token'; userId: string; tokenId: string; tokenName: string };
  /** 出した側が読んだ下書きのバージョン番号 */
  baseVersion: number;
  createdAt: Date;
  status: SuggestionStatus;
  /** 閉じた人（取り下げなら、トークンの持ち主）。開いていれば null */
  closedBy: string | null;
  closedAt: Date | null;
  /** 下書きに入れたときの、書いたあとのバージョン番号。applied でなければ null */
  appliedVersion: number | null;
}

/** 1 つのノートに預かる、開いている修正提案の数。書き手が 1 件ずつ読んで決められる量にとどめる */
export const OPEN_SUGGESTIONS_MAX = 100;

/** 一覧で返す、閉じた修正提案の数 */
export const CLOSED_SUGGESTIONS_LISTED = 100;

/** 案で直せる段落の長さ。案は段落の全文を持ち、一覧はノートの案をまとめて読むので、長い段落でメモリーを使い切らないようにする */
export const SUGGESTION_PARAGRAPH_MAX_LENGTH = 10_000;

/** 案を預からない、直す文の理由 */
export type PlaceRefusal =
  | 'text_not_found'
  | 'text_not_unique'
  /** 文はあるが、段落の文字のまま画面に出る所ではない（見出し・表・コード・リンク・装飾の中など） */
  | 'original_not_plain'
  | 'paragraph_too_long';

/** いまの下書きで、案の指す所を見分けられない理由 */
export type LocateRefusal =
  /** 見出しも原文も同じ段落が、もうない */
  | 'changed'
  /** 見出しも原文も同じ段落が、2 つ以上ある */
  | 'ambiguous'
  | 'original_not_plain';

const isPlain = ({ plain }: TextBlock, start: number, text: string) =>
  plain.some((range) => range.start <= start && start + text.length <= range.end);

/**
 * 案の指す文の、いまの本文での位置。見出しも原文もまったく同じ段落がちょうど 1 つあるときだけ決める。
 * 段落が少しでも変わったか、どれか分からなければ、別の所を書き換えないよう断る
 */
export function locate(
  { body, blocks }: ParsedBody,
  { target, original }: Pick<TextSuggestion, 'target' | 'original'>,
): number | LocateRefusal {
  const { heading, paragraph, start } = target;
  const same = blocks.filter(
    ({ heading: above, range }) =>
      above === heading &&
      range.end - range.start === paragraph.length &&
      body.startsWith(paragraph, range.start),
  );
  const [block, another] = same;
  if (block === undefined) return 'changed';
  if (another !== undefined) return 'ambiguous';
  const at = block.range.start + start;
  return isPlain(block, at, original) ? at : 'original_not_plain';
}

/**
 * 本文の section の中の段落に 1 か所だけある original（重なった一致も 2 か所と数える）の、指し方と、いまの位置。
 * 下書きに入れるときと同じ見分け方（locate）で 1 つに決まらないものは、預かっても入れられないので断る
 */
export function targetOf(
  parsed: ParsedBody,
  section: BodyRange,
  original: string,
): { target: TextTarget; at: number } | PlaceRefusal {
  const { body, blocks } = parsed;
  let target: TextTarget | undefined;
  for (const { heading, range } of blocks) {
    if (range.start < section.start || range.start >= section.end) continue;
    const paragraph = body.slice(range.start, range.end);
    const start = paragraph.indexOf(original);
    if (start < 0) continue;
    if (target !== undefined || paragraph.includes(original, start + 1)) return 'text_not_unique';
    target = { heading, paragraph, start };
  }
  if (target === undefined) {
    const written = body.slice(section.start, section.end).includes(original);
    return written ? 'original_not_plain' : 'text_not_found';
  }
  if (target.paragraph.length > SUGGESTION_PARAGRAPH_MAX_LENGTH) return 'paragraph_too_long';
  const at = locate(parsed, { target, original });
  if (typeof at === 'number') return { target, at };
  return at === 'original_not_plain' ? at : 'text_not_unique';
}

/** start にある original を replacement に替えた本文 */
export const withReplacement = (
  body: string,
  start: number,
  { original, replacement }: Pick<TextSuggestion, 'original' | 'replacement'>,
): string => body.slice(0, start) + replacement + body.slice(start + original.length);

/**
 * before の start にある文を替えた after が、その文の文字だけを変えたか。
 * 入れた文が記法になる（リンク・番号・強調・リストの印など）と、画面では別のものが増えたり、ほかの文字の意味が変わったりする。
 * ほかの段落・見出し・この段落のほかの文字が元のままで、入れた文がそのまま画面に出るときだけ true
 */
export function replacesTextOnly(
  before: ParsedBody,
  after: ParsedBody,
  start: number,
  { original, replacement }: Pick<TextSuggestion, 'original' | 'replacement'>,
): boolean {
  // 入れた人がファイルを書き入れたことになり、その人のほかのファイルをノートの読者が読めてしまう
  const files = new Set(attachmentIdsIn(before.body));
  if (attachmentIdsIn(after.body).some((id) => !files.has(id))) return false;

  const end = start + original.length;
  const moved = (at: number) => (at >= end ? at + replacement.length - original.length : at);
  const sameRange = (old: BodyRange, now: BodyRange | undefined) =>
    now !== undefined && now.start === moved(old.start) && now.end === moved(old.end);
  return (
    before.blocks.length === after.blocks.length &&
    before.blocks.every((old, i) => {
      const now = after.blocks[i];
      return (
        now !== undefined &&
        now.heading === old.heading &&
        sameRange(old.range, now.range) &&
        now.plain.length === old.plain.length &&
        old.plain.every((range, j) => sameRange(range, now.plain[j]))
      );
    })
  );
}

const sameTarget = (a: TextTarget, b: TextTarget) =>
  a.heading === b.heading && a.paragraph === b.paragraph && a.start === b.start;

/** 同じ所を同じ文に替える案か */
export const sameSuggestion = (a: SuggestionContent, b: SuggestionContent): boolean =>
  a.original === b.original && a.replacement === b.replacement && sameTarget(a.target, b.target);
