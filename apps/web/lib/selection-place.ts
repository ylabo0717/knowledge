/**
 * 選んだ文字のそばに出す部品（書く画面の書式のツールバー、読む画面の「コメント」）の置き方。
 * 指で操作する画面では、OS のメニュー（選択の上）と選択のつまみ（選択の下）を隠さない所に置く
 */

/** 指で操作する画面で、選択の下に出る選択のつまみを避けて、部品を離して置く幅（px） */
export const HANDLE_SPACE = 32;

/**
 * 部品を出せる範囲。スマートフォンではソフトウェアキーボードが出てもページの高さ（innerHeight）が縮まないので、
 * 見えている範囲（visualViewport）に出し、キーボードの下に隠さない
 */
export function visibleArea(): { top: number; left: number; right: number; bottom: number } {
  const viewport = window.visualViewport;
  if (viewport === null) {
    return { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight };
  }
  return {
    top: viewport.offsetTop,
    left: viewport.offsetLeft,
    right: viewport.offsetLeft + viewport.width,
    bottom: viewport.offsetTop + viewport.height,
  };
}

/** 指で操作する画面で、選択の上に出る OS のメニュー（コピーなど）を避けて、部品を離して置く幅（px） */
export const MENU_SPACE = 72;
/** マウスで操作する画面で、選択と部品の間を空ける幅（px）。ポインターを選択から部品へ動かしやすい近さにする */
const GAP = 6;
/** 見えている範囲の端から空ける幅（px） */
const EDGE = 8;

/**
 * 選択（selection。先頭の行の左上と、最後の行の下）のそばに、size の大きさの部品を置く左上の位置。
 * マウスでは選択の上、入らなければ下。指の画面では選択の下、入らなければ上。どちらにも入らない長い選択では、見えている範囲（area）の下の端
 */
export function placeBesideSelection(
  selection: { top: number; bottom: number; left: number },
  size: { width: number; height: number },
  area: { top: number; left: number; right: number; bottom: number },
  touch: boolean,
): { top: number; left: number } {
  const above = selection.top - (touch ? MENU_SPACE : GAP) - size.height;
  const below = selection.bottom + (touch ? HANDLE_SPACE : GAP);
  const top = (touch ? [below, above] : [above, below]).find(
    (y) => y >= area.top && y + size.height <= area.bottom,
  );
  return {
    top: top ?? area.bottom - size.height - EDGE,
    left: Math.max(area.left + EDGE, Math.min(selection.left, area.right - size.width - EDGE)),
  };
}
