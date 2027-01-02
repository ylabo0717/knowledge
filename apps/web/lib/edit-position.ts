import { fingerprintOf } from './fingerprint';

/**
 * 書く画面の編集位置（カーソルと、そのときの画面の中でのカーソルの高さ）を同じ端末の localStorage に残し、次に開いたときに戻す。
 * 利用者・ノート・本文で照合し、離れたときと同じ本文のときだけ戻す。
 * 本文が違えば（ほかの端末で書き換えた、最後の保存が届かなかった）古い位置を当てはめず、先頭から開く。
 * 本文そのものは残さず、照合に使う指紋だけを残す。バージョン番号で照合しないのは、離れるときの保存（keepalive）は結果を受け取れず、番号が分からないため
 */

/** 書く画面の URL に付けると、前に離れた位置ではなく本文の末尾から開く */
export const AT_END = '#end';

export interface EditPosition {
  /** 選択の起点と終点（本文の文字の位置）。同じならカーソル */
  anchor: number;
  head: number;
  /**
   * 離れたとき、カーソルの行が画面（ウィンドウ）の上端から何 px 下にあったか。画面の外なら負や画面の高さを超える値。
   * ページの縦の位置そのものではなくカーソルからの高さで残すのは、開いた直後のエディターは見ていない行の高さを
   * 見積もっているだけで、同じ縦の位置に送っても同じところが見えるとは限らないため
   */
  top: number;
}

/** 利用者ごとに位置を残すノートの数。新しく離れたものから残し、あふれた古いものは消す */
export const EDIT_POSITION_LIMIT = 50;

interface StoredPosition extends EditPosition {
  noteId: string;
  /** 離れたときの本文の指紋（fingerprintOf） */
  fingerprint: string;
}

const keyOf = (userId: string) => `knowledge:edit-positions:${userId}`;

const isPosition = (value: unknown): value is StoredPosition => {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.noteId === 'string' &&
    typeof v.fingerprint === 'string' &&
    [v.anchor, v.head].every((n) => typeof n === 'number' && n >= 0) &&
    typeof v.top === 'number' &&
    Number.isFinite(v.top)
  );
};

/** 利用者の残した位置。新しく離れた順。壊れていれば（ほかの版の画面が書いたものなど）空 */
function storedPositions(storage: Pick<Storage, 'getItem'>, userId: string): StoredPosition[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(keyOf(userId)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isPosition) : [];
  } catch {
    return [];
  }
}

/** userId の人が noteId のノートを markdown の本文で開いたときに戻す位置。残した本文と違えば null */
export function readEditPosition(
  storage: Pick<Storage, 'getItem'>,
  userId: string,
  noteId: string,
  markdown: string,
): EditPosition | null {
  const found = storedPositions(storage, userId).find((p) => p.noteId === noteId);
  if (found === undefined || found.fingerprint !== fingerprintOf(markdown)) return null;
  // 指紋が同じなら本文に収まるはずだが、残したものが壊れていても書く画面を止めないよう確かめる
  const fits = (at: number) => Number.isInteger(at) && at <= markdown.length;
  if (!fits(found.anchor) || !fits(found.head)) return null;
  return { anchor: found.anchor, head: found.head, top: found.top };
}

/**
 * userId の人が noteId のノートを markdown の本文で離れたときの位置を残す。残せなければ（容量の上限など）何もしない。
 * カーソルが先頭のまま離れたときは続きがないので残さず、前に残した位置も消す（次は先頭から、エディターに入らずに開く）
 */
export function saveEditPosition(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  userId: string,
  noteId: string,
  markdown: string,
  position: EditPosition,
): void {
  const others = storedPositions(storage, userId).filter((p) => p.noteId !== noteId);
  const atStart = position.anchor === 0 && position.head === 0;
  const next = atStart
    ? others
    : [{ noteId, fingerprint: fingerprintOf(markdown), ...position }, ...others];
  try {
    storage.setItem(keyOf(userId), JSON.stringify(next.slice(0, EDIT_POSITION_LIMIT)));
  } catch {
    // 位置を残せなくても、書くことは続けられる
  }
}
