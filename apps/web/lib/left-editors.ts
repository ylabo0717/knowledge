/** 離れた書く画面に残った、本人が書く画面に戻らないと保存できない入力 */
export interface LeftEditor {
  /** まだ作れていないノートなら null */
  id: string | null;
  title: string;
}

const listeners = new Set<() => void>();
let left: readonly LeftEditor[] = [];

/** 離れた書く画面に残っている、保存できなかった入力。変わらなければ同じ配列を返す */
export const leftEditors = (): readonly LeftEditor[] => left;

/** 残っている入力が変わるたびに呼ぶ（lib/editor-session.ts）。どの画面でも出す知らせ（app/left-editors.tsx）から、書く画面の処理を読み込まずに済むよう分けて置く */
export function setLeftEditors(next: readonly LeftEditor[]) {
  if (JSON.stringify(next) === JSON.stringify(left)) return;
  left = next;
  for (const listener of listeners) listener();
}

/** leftEditors が変わるたびに listener を呼ぶ。やめる関数を返す */
export function watchLeftEditors(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
