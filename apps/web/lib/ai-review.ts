import type { ReviewTrouble } from './ai-review-bridge';
import type { Review } from './api';

/** 編集画面から、自分の PC の AI にレビューを頼む手順と、頼んだあとの見せ方（app/notes/note-review.tsx） */

/** 本文で選んだ文。位置は、本文のエディターの文字の位置（改行を LF にそろえた UTF-16 の単位で、API の scope と同じ） */
export interface PickedText {
  from: number;
  to: number;
  text: string;
}

/**
 * 保存が済んだ下書きのレビューを頼む。target が null なら全文。
 * 保存できていなければ unsaved、選んだ文が選んだ所になければ moved、見せていない秘密情報の警告（warning）があれば secrets を返し、頼まない。
 * moved のときに全文に替えると、選んでいない文まで AI に送ってしまう。秘密情報は保存のときに調べるので、押したあとに見つかることがある。
 * 待つ間に要らなくなったら（wanted）、頼まずに、頼んだあとなら取り消して、null を返す。まだ AI には渡していない
 */
export async function askReview<T>({
  target,
  warned,
  save,
  wanted,
  draft,
  start,
  cancel,
}: {
  target: PickedText | null;
  /** 押したときに見せていた、秘密情報の警告。なければ null */
  warned: string | null;
  save: () => Promise<boolean>;
  wanted: () => boolean;
  /** いまの下書き。保存していない入力があるか、ほかの人が書いていれば null */
  draft: () => { version: number; text: string; warning: string | null } | null;
  start: (version: number, scope: Review['scope']) => Promise<T>;
  /** start の答えの依頼を取り消す。届かなくても、期限が来れば使えなくなる */
  cancel: (asked: T) => Promise<unknown>;
}): Promise<T | 'unsaved' | 'moved' | 'secrets' | null> {
  const saved = await save();
  if (!wanted()) return null;
  const now = saved ? draft() : null;
  if (now === null) return 'unsaved';
  if (target !== null && (!target.text || now.text.slice(target.from, target.to) !== target.text))
    return 'moved';
  if (now.warning !== null && now.warning !== warned) return 'secrets';
  const asked = await start(now.version, target && { start: target.from, end: target.to });
  if (wanted()) return asked;
  await cancel(asked).catch(() => {});
  return null;
}

/**
 * 頼んだレビューを連携プログラムに渡し、渡せなかったわけを返す。渡せなかった依頼は、だれも結果を届けないので取り消す。
 * 取り消しが届かなくても、期限が来れば使えなくなる
 */
export async function handOver({
  ask,
  cancel,
}: {
  ask: () => Promise<{ ok: true } | { ok: false; trouble: ReviewTrouble } | null>;
  cancel: () => Promise<unknown>;
}): Promise<ReviewTrouble | null> {
  const answer = await ask();
  if (answer === null || answer.ok) return null;
  await cancel().catch(() => {});
  return answer.trouble;
}

/**
 * 失敗した依頼をやり直すときの対象。頼んだときと同じ範囲にし、選んだ文だけのつもりで全文を頼ませない。
 * 選んだときの文（picked）が分からなければ、いまその範囲にある文にする。見せてから頼むので、違っていれば選び直せる
 */
export function retryTarget(
  scope: Review['scope'],
  picked: PickedText | null,
  text: string,
): PickedText | null {
  if (scope === null) return null;
  const { start: from, end: to } = scope;
  return picked?.from === from && picked.to === to
    ? picked
    : { from, to, text: text.slice(from, to) };
}

/** 頼んだ内容 */
export type AskedReview = Pick<Review, 'agent' | 'focus' | 'instruction' | 'scope' | 'baseVersion'>;

const contentOf = ({ agent, focus, instruction, scope, baseVersion }: AskedReview) =>
  JSON.stringify([agent, focus, instruction, scope && [scope.start, scope.end], baseVersion]);

/**
 * 頼んだのに PC に渡していない依頼（asked）を、サーバーが受け付けて動かしているか。だれも結果を届けないので、取り消す。
 * known は、頼む前に知っていた依頼と、そのあと応答が届いた依頼。ほかの画面から頼んだものを取り消さないよう、内容も比べる
 */
export const isUndelivered = (
  review: Review,
  asked: AskedReview,
  known: readonly (string | null)[],
): boolean =>
  review.state.kind === 'running' &&
  !known.includes(review.id) &&
  contentOf(review) === contentOf(asked);

/** いちばん新しい依頼と、その結果を知らせるか */
export interface FollowedReview {
  review: Review;
  told: boolean;
}

/** 依頼が進む順。結果は、期限のあとに届くこともある */
const progress = ({ kind }: Review['state']) =>
  kind === 'running' ? 0 : kind === 'expired' ? 1 : 2;

/**
 * 読んだ依頼に合わせる。応答は前後して届くので、古い依頼と、前の状態は受け取らない。
 * まだ動いていれば now をそのまま返す。くり返し読むたびに、編集画面を描き直さないため
 * 画面を離れていた間の結果も知らせるが、ずっと前のものは、開くたびに知らせない。
 * read が null なら、依頼がない。動いていた依頼は、期限が過ぎてしばらくすると消えるので、期限切れとみなす
 */
export function followReview(
  now: FollowedReview | null,
  read: Review | null,
  time: number,
): FollowedReview | null {
  if (read === null) {
    return now?.review.state.kind === 'running' && time >= Date.parse(now.review.expiresAt)
      ? { ...now, review: { ...now.review, state: { kind: 'expired' } } }
      : now;
  }
  const same = now?.review.id === read.id;
  if (
    now !== null &&
    (same
      ? progress(read.state) < progress(now.review.state)
      : read.createdAt < now.review.createdAt)
  )
    return now;
  if (same && read.state.kind === 'running') return now;
  const told =
    (same && now.told) || read.state.kind === 'running' || time < Date.parse(read.expiresAt);
  return { review: read, told };
}

export type ReviewOutcome =
  | { kind: 'running' }
  | { kind: 'done'; suggested: number; refused: number }
  | {
      kind: 'failed';
      why: ReviewTrouble | Extract<Review['state'], { kind: 'failed' }>['failure'];
    };

/** 画面に出す結果。出すものがなければ null。trouble は、連携プログラムに渡せなかった依頼とわけ */
export function reviewOutcome(
  { review: { id, state }, told }: FollowedReview,
  trouble: { id: string; trouble: ReviewTrouble } | null,
): ReviewOutcome | null {
  const undelivered =
    trouble?.id === id ? ({ kind: 'failed', why: trouble.trouble } as const) : null;
  if (state.kind === 'running') return undelivered ?? { kind: 'running' };
  if (!told) return null;
  if (state.kind === 'done')
    return { kind: 'done', suggested: state.suggested, refused: state.refused };
  if (state.kind === 'failed') return { kind: 'failed', why: state.failure };
  if (state.kind === 'expired') return undelivered ?? { kind: 'failed', why: 'timed_out' };
  return undelivered;
}
