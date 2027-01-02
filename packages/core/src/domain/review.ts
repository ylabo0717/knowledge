import type { BodyRange } from './markup.js';
import type { ReviewAgent, SuggestionCategory } from './suggestion.js';

/**
 * 書き手が編集画面から、自分の PC で動く AI の CLI に頼んだ、下書きのレビュー。状態を持つのはこの 1 行だけで、画面も PC の側も覚えない。
 * PC の側には、この依頼だけに使える秘密の値を渡し、頼んだ範囲の文を読むことと、結果を 1 回届けることだけを許す
 */
export interface Review {
  id: string;
  noteId: string;
  /** 頼んだ人 */
  requesterId: string;
  agent: ReviewAgent;
  /** 見てほしいこと。空なら、どれに絞るかを AI に任せる */
  focus: ReviewFocus[];
  /** 書き手からの指示。なければ null */
  instruction: string | null;
  /** 頼んだときの下書きのバージョン番号 */
  baseVersion: number;
  /** 頼んだ範囲。改行を LF にそろえて数える（画面が持つ本文の位置）。全文なら null */
  scope: BodyRange | null;
  createdAt: Date;
  /** ここから先は、読むことも結果を届けることもできない */
  expiresAt: Date;
  /** 保存されている状態。いまの状態は reviewStateAt で読む */
  state: ReviewState;
}

export type ReviewFocus = Extract<
  SuggestionCategory,
  'typo' | 'readability' | 'beginner' | 'accuracy'
>;

/** 結果を届けられなかったわけ。書き手が次にすることが違うものを分ける */
export type ReviewFailure =
  /** PC に CLI がない */
  | 'cli_not_found'
  /** CLI がログインしていない */
  | 'signed_out'
  /** 契約の使える量を使い切った */
  | 'usage_limit'
  | 'timed_out'
  /** CLI の答えを、指摘として読めない */
  | 'invalid_output'
  | 'failed';

/** running から一度だけ進み、そのあとは変わらない */
export type ReviewState =
  | { kind: 'running' }
  /**
   * 結果が届いた。suggested は、書き手が決められる案として一覧に出したもの、refused は出さなかったもの
   * （頼んだ範囲にない文、もうある案と同じもの、預かれる数を超えたもの）の数。足すと、届いた指摘の数になる
   */
  | { kind: 'done'; at: Date; suggested: number; refused: number }
  | { kind: 'failed'; at: Date; failure: ReviewFailure }
  /** 書き手が取り消したか、同じノートで頼み直した */
  | { kind: 'canceled'; at: Date };

/** 依頼のいまの状態。expired は、結果が届かないまま期限が切れたもの。時刻から決まるので保存しない */
export type CurrentReviewState = ReviewState | { kind: 'expired' };

/**
 * 頼んでから結果を受け取れる時間。PC の側は 10 分で CLI を止めるので、立ち上がりと送り直しの分を足す。
 * 本文の写しと秘密の値が使える時間でもあるので、必要より長くしない
 */
export const REVIEW_TTL_MS = 15 * 60 * 1000;

/**
 * 期限の切れた依頼を、消さずに残しておく時間。期限の前に届いた結果は、長い本文では登録に数十秒かかることがある。
 * すぐに消すと、登録している間に毎時の掃除が来たときに、届いた結果を捨てる
 */
export const REVIEW_KEEP_EXPIRED_MS = 60 * 60 * 1000;

export const reviewStateAt = (
  { state, expiresAt }: Pick<Review, 'state' | 'expiresAt'>,
  now: Date,
): CurrentReviewState =>
  state.kind === 'running' && now >= expiresAt ? { kind: 'expired' } : state;

export const withLf = (text: string) => text.replace(/\r\n/g, '\n');

/** 改行を LF にそろえて数えた位置の、原文の添字。下書きには、API から CRLF の改行が入ることがある */
function indexAt(body: string, position: number): number {
  let index = position;
  for (const { index: line } of body.matchAll(/\r\n/g)) {
    if (line >= index) break;
    index += 1;
  }
  return index;
}

/** 頼んだ範囲の、原文での範囲 */
export const scopeIn = (body: string, scope: BodyRange | null): BodyRange =>
  scope === null
    ? { start: 0, end: body.length }
    : { start: indexAt(body, scope.start), end: indexAt(body, scope.end) };

/** AI に渡す原稿。頼んだ範囲の文だけで、前後の文は入れない。改行は LF にそろえる */
export function manuscriptOf(body: string, scope: BodyRange | null): string {
  const { start, end } = scopeIn(body, scope);
  return withLf(body.slice(start, end));
}

const isInsidePair = (text: string, at: number) =>
  /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(at - 1, at + 1));

/** レビューを頼める範囲か。本文の中にあり、空白でない字を含み、2 つ分の字（絵文字など）の途中で切れていないもの */
export function isReviewable(body: string, scope: BodyRange | null): boolean {
  if (scope !== null) {
    const text = withLf(body);
    const { start, end } = scope;
    if (start < 0 || end > text.length || start >= end) return false;
    if (isInsidePair(text, start) || isInsidePair(text, end)) return false;
  }
  return /\S/.test(manuscriptOf(body, scope));
}
