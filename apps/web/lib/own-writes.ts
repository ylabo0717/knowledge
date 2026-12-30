/**
 * 書く画面で確定した保存・公開を、「戻る」で開く画面（一覧・読む画面など）に合わせるための覚え書き（app/reread-after-writing.tsx）。
 * Next.js は前の画面を隠して残すので、戻っただけでは書く前の題・印・本文が出て、作ったばかりのノートは一覧にない。
 * 保存のたびに読み直すと重いので、書いたことだけを覚え、戻ったときにまとめて 1 回読み直す
 */
let written = false;
const listeners = new Set<() => void>();

/**
 * 書いたものが確定した。書く画面をもう離れていれば（onScreen が false）、移った先の画面にすぐ知らせる。
 * 書く画面の中にいるかを呼ぶ側が知らなければ false にする（聞く側が、打っている画面は読み直さずに残す）
 */
export function rememberWrite(onScreen: boolean): void {
  written = true;
  if (!onScreen) for (const listener of listeners) listener();
}

/** 前に聞いてから、確定したものがあるか */
export function takeWrites(): boolean {
  const had = written;
  written = false;
  return had;
}

/** 書く画面を離れたあとに確定したら listener を呼ぶ */
export function watchLateWrites(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
