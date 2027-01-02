import { newAttachmentIds } from './attachment.js';
import type { BodyRange } from './markup.js';
import type { RelationContent } from './relation.js';

/**
 * 下書きへの提案。出した側（書き手の AI・公開中の版を読んだ人・書き手が原稿の確認を頼んだ人）は下書きを変えず、「ここをこう直す」か、「この関係を付ける」（外部の AI だけ）か、
 * 読むだけの指摘（読者のほか）を 1 件ずつ預ける。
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

/**
 * 画面に出る文字を、出る順に分けたもの。原文の範囲は、TextBlock の plain の所。文字列は、画面には出るが原文とそろわない文字
 * （装飾・コード・見出し・表の中など）。null は、画面に何が出るか分からない所（番号・名前・URL・数式・画像・図など）
 */
export type ShownPart = BodyRange | string | null;

/** 本文の段落と、画面に出る文字（MarkdownRenderer.textBlocks） */
export interface BodyText {
  blocks: readonly TextBlock[];
  shown: readonly ShownPart[];
}

export interface ParsedBody extends BodyText {
  body: string;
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

/** ほかのノートとの関係を 1 つ付ける案。本文は変えない。根拠は、出したときに確かめてそろえたもの */
export interface RelationSuggestion {
  kind: 'relation';
  relation: RelationContent;
}

/**
 * 読むだけの指摘。文字だけの置き換えにできないもの（何か所かに渡る直し、記法の変更、本文全体への意見など）と、原稿の確認を頼んだ人のコメントを、書き手に伝える。
 * 下書きには入れられず、書き手は見送るか、自分で直して対応済みにする
 */
export interface RemarkSuggestion {
  kind: 'remark';
  /** 指している文。本文全体への指摘なら null */
  original: string | null;
  /** 書き直した文。空は、指している文を消すこと。文の案がなければ null */
  replacement: string | null;
}

/** 案の中身。種類ごとに別の形 */
export type SuggestionContent = TextSuggestion | RelationSuggestion | RemarkSuggestion;

/** 書き手の PC で動く AI の CLI */
export type ReviewAgent = 'claude_code' | 'codex' | 'copilot';

export type SuggestionOrigin =
  /** 書き手の外部の AI。baseVersion は、読んだ下書きのバージョン番号 */
  | { kind: 'token'; userId: string; tokenId: string; tokenName: string; baseVersion: number }
  /** 公開中の版を読んで、画面から送った人。revision は、読んだ版の番号 */
  | { kind: 'reader'; userId: string; displayName: string; disabled: boolean; revision: number }
  /** 書き手が編集画面から頼んだレビュー。userId は頼んだ人、baseVersion は、頼んだときの下書きのバージョン番号 */
  | { kind: 'review'; userId: string; agent: ReviewAgent; baseVersion: number }
  /**
   * 書き手が原稿の確認を頼んだ人。reviewId は依頼（PeerReview）、baseVersion は原稿にした下書きのバージョン番号。
   * byAgent は、本人がトークンでつないだ AI から送ったもの
   */
  | {
      kind: 'peer';
      userId: string;
      displayName: string;
      disabled: boolean;
      reviewId: string;
      baseVersion: number;
      byAgent: boolean;
    };

/**
 * 修正提案を出した側を見分けるもの。同じ人でも、手で送った案と、トークンごと・頼んだ AI ごとの案は別に扱う。
 * 原稿の確認を頼んだ人の案は依頼ごとに分ける。前の原稿で見送られた案も、頼み直された原稿にまだ当てはまるなら、また送れる
 */
export type SuggestionSender =
  | { kind: 'token'; tokenId: string }
  | { kind: 'reader'; userId: string }
  | { kind: 'review'; userId: string; agent: ReviewAgent }
  | { kind: 'peer'; reviewId: string };

export function isSameSender(a: SuggestionSender, b: SuggestionSender): boolean {
  switch (a.kind) {
    case 'token':
      return b.kind === 'token' && a.tokenId === b.tokenId;
    case 'reader':
      return b.kind === 'reader' && a.userId === b.userId;
    case 'review':
      return b.kind === 'review' && a.userId === b.userId && a.agent === b.agent;
    case 'peer':
      return b.kind === 'peer' && a.reviewId === b.reviewId;
  }
}

/** 預かる数を分けて数える側。トークンでつないだ AI と、編集画面から頼んだ AI は、同じ書き手の AI なので一緒に数える */
export const sideOf = ({ kind }: Pick<SuggestionSender, 'kind'>): 'ai' | 'reader' | 'peer' =>
  kind === 'reader' || kind === 'peer' ? kind : 'ai';

export interface Suggestion {
  id: string;
  noteId: string;
  content: SuggestionContent;
  /** 直すか付ける理由か、コメント。読者と、原稿の確認を頼んだ人は書かなくてもよく、なければ null */
  reason: string | null;
  category: SuggestionCategory | null;
  priority: SuggestionPriority | null;
  /** 根拠（参照した資料など） */
  evidence: string | null;
  /** 出した側。認証から決め、要求の本文では受け取らない */
  origin: SuggestionOrigin;
  createdAt: Date;
  status: SuggestionStatus;
  /** 閉じた人（取り下げなら、出したトークンの持ち主か、送った本人）。開いていれば null */
  closedBy: string | null;
  closedAt: Date | null;
  /** 見送ったときに、出した側への返事。declined でなければ null */
  reply: string | null;
  /** 下書きに入れたときの、書いたあとのバージョン番号。applied でなければ null */
  appliedVersion: number | null;
}

/**
 * 1 つのノートに預かる、開いている案の数。書き手が 1 件ずつ読んで決められる量にとどめる。書き手の AI・読者・原稿の確認を頼んだ人の案は分けて数え（sideOf）、
 * それぞれこの数まで預かる（読者がたくさん送っても、書き手が自分の AI に頼め、確認を頼んだ人も案を返せるようにする）
 */
export const OPEN_SUGGESTIONS_MAX = 100;

/** 1 人の読者が 1 つのノートに預けておける、開いている修正提案の数。1 人で、ほかの読者の分を使い切れないようにする */
export const OPEN_READER_SUGGESTIONS_MAX = 10;

/** 一覧で返す、閉じた修正提案の数 */
export const CLOSED_SUGGESTIONS_LISTED = 100;

/** 案で直せる段落の長さ。案は段落の全文を持ち、一覧はノートの案をまとめて読むので、長い段落でメモリーを使い切らないようにする */
export const SUGGESTION_PARAGRAPH_MAX_LENGTH = 10_000;

/** 修正提案の、直す文と入れる文の長さの上限 */
export const SUGGESTION_TEXT_MAX_LENGTH = 1000;

/**
 * 修正提案の、直す文か入れる文にできるか。改行をまたぐと引用やリストの印まで替わり、見える字がないと書き手が読んで決められない。
 * 契約の登録の入力と同じ決まり（apps/api の copied-rules.test.ts で突き合わせる）
 */
export const isSuggestedText = (text: string): boolean =>
  text.length <= SUGGESTION_TEXT_MAX_LENGTH &&
  !/[\r\n]/.test(text) &&
  /[^\s\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u.test(text);

/** 文字の向きを変える文字や印があるか。読んだとおりとは違う文を、確かめたつもりで入れさせない。契約と同じ決まり */
export const hasDirectionMarks = (text: string): boolean =>
  /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(text);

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
 * 本文の scope の中の段落に 1 か所だけある original（重なった一致も 2 か所と数える）の、指し方と、いまの位置。
 * scope は段落の途中から途中まででもよく、端で切れた文はないものとして扱う（選んだ範囲の外を直さないため）。
 * 下書きに入れるときと同じ見分け方（locate）で 1 つに決まらないものは、預かっても入れられないので断る
 */
export function targetOf(
  parsed: ParsedBody,
  scope: BodyRange,
  original: string,
): { target: TextTarget; at: number } | PlaceRefusal {
  const { body, blocks } = parsed;
  let target: TextTarget | undefined;
  for (const { heading, range } of blocks) {
    const from = Math.max(range.start, scope.start);
    const inside = body.slice(from, Math.max(from, Math.min(range.end, scope.end)));
    const found = inside.indexOf(original);
    if (found < 0) continue;
    if (target !== undefined || inside.includes(original, found + 1)) return 'text_not_unique';
    target = {
      heading,
      paragraph: body.slice(range.start, range.end),
      start: from - range.start + found,
    };
  }
  if (target === undefined) {
    const written = body.slice(scope.start, scope.end).includes(original);
    return written ? 'original_not_plain' : 'text_not_found';
  }
  return confirmed(parsed, target, original);
}

/** 下書きに入れるときと同じ見分け方（locate）で決まるなら、指し方と、いまの位置 */
function confirmed(
  parsed: ParsedBody,
  target: TextTarget,
  original: string,
): { target: TextTarget; at: number } | Exclude<PlaceRefusal, 'text_not_found'> {
  if (target.paragraph.length > SUGGESTION_PARAGRAPH_MAX_LENGTH) return 'paragraph_too_long';
  const at = locate(parsed, { target, original });
  if (typeof at === 'number') return { target, at };
  return at === 'original_not_plain' ? at : 'text_not_unique';
}

/** 画面で選んだ文と、そのすぐ前とすぐ後の、画面に出ている文字 */
export interface ReadText {
  exact: string;
  prefix: string;
  suffix: string;
}

/** 画面と原文では、行の改め方も、間に入る空白も違うので、比べるときは空白を除く */
const withoutSpaces = (text: string) => text.replace(/\s+/g, '');
/** from から先の、空白を除いて数えて n 番目の字の位置 */
function nthLetter(text: string, from: number, n: number): number {
  let at = from;
  for (let rest = n; at < text.length; at++) {
    if (!/\s/.test(text[at] ?? '') && rest-- === 0) break;
  }
  return at;
}
/** 画面に何が出るか分からない所に置く、文字ではない字 */
const UNKNOWN = '\uFFFF';
/** 画面に出るものの 1 つ（ParsedBody の shown）の、比べるための文字 */
const lettersOf = (body: string, part: ParsedBody['shown'][number]): string => {
  if (part === null) return UNKNOWN;
  return withoutSpaces(typeof part === 'string' ? part : body.slice(part.start, part.end));
};
/** 本文の先頭と末尾に置く、文字ではない字。前後が空なのは、本文の先頭か末尾のときだけにする */
const EDGE = '\uFFFE';

/**
 * 画面に出る文字をつないだもの（shown）の at にある length 字の前後が、読んだ前後と合うか。
 * 分からない所から先は比べられないので、前も後ろもすぐに分からない所なら、合うとはしない
 */
function surroundedBy(shown: string, at: number, length: number, { prefix, suffix }: ReadText) {
  const end = at + length;
  const before = shown.slice(Math.max(0, at - prefix.length), at);
  const after = shown.slice(end, end + suffix.length);
  const from = before.lastIndexOf(UNKNOWN) + 1;
  const to = after.indexOf(UNKNOWN);
  if (from > 0 && from === before.length && to === 0) return false;
  return (
    (from > 0 ? prefix.endsWith(before.slice(from)) : prefix === before) &&
    (to >= 0 ? suffix.startsWith(after.slice(0, to)) : suffix === after)
  );
}

/**
 * shown の中で、読んだ文が前後まで合う所。1 つに決まるかが分かればよいので、3 つ以上あっても、すべては返さない。
 * 同じ文のある所を 1 つずつ比べると、同じ字の続く長い本文で時間がかかりすぎるので、前後までつないだ文字で探す。
 * それで見つからないのは分からない所の近くだけなので、そこは 1 つずつ比べる
 */
function placesOf(shown: string, read: ReadText): Set<number> {
  const { exact, prefix, suffix } = read;
  const whole = prefix + exact + suffix;
  const places = new Set<number>();
  for (const at of [shown.indexOf(whole), shown.lastIndexOf(whole)]) {
    if (at >= 0) places.add(at + prefix.length);
  }
  const compare = (from: number, to: number) => {
    for (let at = Math.max(0, from); at <= to; at++) {
      if (shown.startsWith(exact, at) && surroundedBy(shown, at, exact.length, read)) {
        places.add(at);
      }
    }
  };
  for (const { index } of shown.matchAll(new RegExp(UNKNOWN, 'g'))) {
    compare(index - exact.length - suffix.length + 1, index - exact.length);
    compare(index + 1, index + prefix.length);
  }
  return places;
}

/**
 * 公開中の本文で読んだ文の、指し方と、位置。画面に出る文字の中で、前後の文字まで合う所がちょうど 1 つあり、そこが文字のまま画面に出る所で、
 * 下書きに入れるときと同じ見分け方でも 1 つに決まるときだけ預かる。どれか分からなければ、推測せずに断る
 */
export function targetOfRead(
  parsed: ParsedBody,
  { exact, prefix, suffix }: ReadText,
): { target: TextTarget; at: number } | Exclude<PlaceRefusal, 'text_not_found'> {
  const { body, blocks, shown } = parsed;
  const read = {
    exact: withoutSpaces(exact),
    prefix: prefix === '' ? EDGE : withoutSpaces(prefix),
    suffix: suffix === '' ? EDGE : withoutSpaces(suffix),
  };
  if (read.exact === '') return 'original_not_plain';
  // 空白だけの前後では、1 字も比べられない
  if (read.prefix === '' || read.suffix === '') return 'text_not_unique';
  let text = EDGE;
  /** 原文の範囲と、つないだ文字の中の位置 */
  const written: { range: BodyRange; start: number; end: number }[] = [];
  for (const part of shown) {
    const start = text.length;
    text += lettersOf(body, part);
    if (part !== null && typeof part !== 'string') {
      written.push({ range: part, start, end: text.length });
    }
  }
  text += EDGE;
  const [found, another] = placesOf(text, read);
  if (another !== undefined) return 'text_not_unique';
  if (found === undefined) return 'original_not_plain';
  const part = written.find(({ start, end }) => start <= found && found + read.exact.length <= end);
  if (part === undefined) return 'original_not_plain';
  const at = nthLetter(body, part.range.start, found - part.start);
  const block = blocks.find(({ range: { end } }) => at < end);
  if (block === undefined || !body.startsWith(exact, at)) return 'original_not_plain';
  const { heading, range: whole } = block;
  const paragraph = body.slice(whole.start, whole.end);
  return confirmed(parsed, { heading, paragraph, start: at - whole.start }, exact);
}

/**
 * 画面で選んだ文が、画面に出る文字の中にあるか。何が出るか分からない所（番号・数式など）のある本文では、そこを選んだのかもしれないので、あるとみなす
 */
export function isOnScreen({ body, shown }: ParsedBody, exact: string): boolean {
  const text = shown.map((part) => lettersOf(body, part)).join('');
  return text.includes(UNKNOWN) || text.includes(withoutSpaces(exact));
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
  if (newAttachmentIds(before.body, after.body).length > 0) return false;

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
