import { FEED_CHECK_KEY, isReadingOff } from './reading-marks';

/**
 * フィードの「ここまで確認」。一覧をどこまで確認したかを、
 * フィードに届いた順の番号（GET /feed の seq）で、同じ端末の localStorage にだけ残す。公開した日時ではなく届いた順の番号で
 * 分けるので、同じ時刻の公開も、確認したあとに遅れて届いた公開（公開した日時は前）も、確認済みと取り違えない。
 * 残すのは利用者と番号だけで、題やノートの ID は残さない（確認したあとに読めなくなった項目を、記録から出すことはない）。
 * 一覧の確認で、記事を読んだこと（読み位置・閲覧の記録）にはしない。端末に残すのは 1 人分だけで、ほかの人が使うと前の人の分を消す。
 * ログアウトと端末で残さない設定で消える（reading-marks.ts）
 */

type FeedCheckStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * 項目が前回の確認より後に届いたか。前回の確認との境目はこれだけで決める。
 * checked は確認した番号で、その番号の項目までが確認済み。null（初回・端末で残さない設定）なら、どの項目も新しいとは言わない
 */
export function arrivedAfterCheck(seq: number, checked: number | null): boolean {
  return checked !== null && seq > checked;
}

/**
 * フィードの 1 ページ（seqs は項目の届いた順の番号を、一覧の並びの届いた新しい順に）で、前回の確認位置の線を上に引く項目の位置。
 * 線は、前回の確認より後に届いた項目と、確認済みの項目のあいだに引く。確認した番号の項目が一覧にない（読めなくなった）ときも同じ。
 * 先頭のページ（continued でない）のいちばん上から確認済みなら、新しい更新がないので引かない。続きのページなら上に引く。
 * ページのどれもが新しいか、確認の記録がなければ null
 */
export function checkLineIndex(
  seqs: readonly number[],
  checked: number | null,
  continued: boolean,
): number | null {
  if (checked === null) return null;
  const index = seqs.findIndex((seq) => !arrivedAfterCheck(seq, checked));
  if (index === -1 || (index === 0 && !continued)) return null;
  return index;
}

/**
 * userId の人が確認した番号。記録がない・壊れている・端末で残さない設定・使えないストレージなら null。
 * ほかの人の記録が残っていれば（利用者が替わった）その場で消して null
 */
export function feedChecked(storage: FeedCheckStorage, userId: string): number | null {
  if (isReadingOff(storage)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(storage.getItem(FEED_CHECK_KEY) ?? 'null');
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { userId: owner, seq } = parsed as Record<string, unknown>;
  if (owner !== userId) {
    clearFeedCheck(storage);
    return null;
  }
  return typeof seq === 'number' && Number.isInteger(seq) ? seq : null;
}

/** 確認した番号を残す。null なら記録を消す。残せなければ false */
function store(storage: FeedCheckStorage, userId: string, seq: number | null): boolean {
  try {
    if (seq === null) storage.removeItem(FEED_CHECK_KEY);
    else storage.setItem(FEED_CHECK_KEY, JSON.stringify({ userId, seq }));
    return true;
  } catch {
    return false;
  }
}

/**
 * 「ここまで確認」の結果。confirmed は from（前の番号。初めてなら null）から to に進めた（取り消しに使う）。
 * already はすでに checked まで確認済み（ほかのタブで先まで確認した）で、境目を戻さない。
 * off は端末で残さない設定。failed は残せなかった（容量の上限など）
 */
export type FeedConfirm =
  | { kind: 'confirmed'; from: number | null; to: number }
  | { kind: 'already'; checked: number }
  | { kind: 'off' }
  | { kind: 'failed' };

/**
 * 一覧の先頭の項目の番号（top）までを確認したことにする。top は開いたときに並べた先頭の番号で、そのあとに届いた項目は含めない。
 * 境目は進めるだけで、前に開いたタブで押しても戻さない
 */
export function confirmFeed(storage: FeedCheckStorage, userId: string, top: number): FeedConfirm {
  if (isReadingOff(storage)) return { kind: 'off' };
  const from = feedChecked(storage, userId);
  if (from !== null && from >= top) return { kind: 'already', checked: from };
  return store(storage, userId, top) ? { kind: 'confirmed', from, to: top } : { kind: 'failed' };
}

/**
 * 「ここまで確認」の取り消しの結果。checked は取り消したあとの確認した番号。
 * changed は、確認したあとにほかのタブで確認位置が変わっていたので、取り消さなかった（ほかのタブの確認を消さない）
 */
export type FeedUndo =
  | { kind: 'undone'; checked: number | null }
  | { kind: 'changed'; checked: number | null }
  | { kind: 'failed' };

/** confirmFeed で進めた確認を取り消し、前の番号に戻す。確認したあとに記録が変わっていれば何もしない */
export function undoFeedCheck(
  storage: FeedCheckStorage,
  userId: string,
  confirmed: { from: number | null; to: number },
): FeedUndo {
  const checked = feedChecked(storage, userId);
  if (checked !== confirmed.to) return { kind: 'changed', checked };
  return store(storage, userId, confirmed.from)
    ? { kind: 'undone', checked: confirmed.from }
    : { kind: 'failed' };
}

/** この端末のフィードの確認位置を消す */
export function clearFeedCheck(storage: Pick<Storage, 'removeItem'>): void {
  try {
    storage.removeItem(FEED_CHECK_KEY);
  } catch {
    // 使えないストレージには、もともと残っていない
  }
}
