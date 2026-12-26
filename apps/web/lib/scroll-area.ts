/**
 * 読む画面の本文で、本文の幅に収まらず横に送る領域（表・コード・数式）の決まり
 */

/** 横に隠れた続きのある側。start は左（送ったあと）、end は右 */
export type Side = 'start' | 'end';

/** 拡大した画面で幅が端数になっても、続きがあると見なさない差 */
const EPSILON = 1;

/** 領域の左右のどちらに、見えていない続きがあるか */
export function hiddenSides(area: {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
}): Side[] {
  const sides: Side[] = [];
  if (area.scrollLeft >= EPSILON) sides.push('start');
  if (area.scrollWidth - area.clientWidth - area.scrollLeft >= EPSILON) sides.push('end');
  return sides;
}

/** 固定した先頭列が取ってよい、見える幅の割合。残りの 6 割で、ほかの列を送って読む */
const PINNED_SHARE = 0.4;

/**
 * 横に送る表で、先頭列を左に固定するか。本文の行の先頭のセル（labels）がどれも文字を持ち（項目名の列と言える）、
 * 先頭列の幅が見える幅（viewWidth）の 4 割までのときだけ固定する。幅の大きい先頭列を固定すると、ほかの列を読む場所がなくなる
 */
export function pinsFirstColumn(table: {
  viewWidth: number;
  firstColumnWidth: number;
  labels: readonly string[];
}): boolean {
  return (
    table.labels.length > 0 &&
    table.labels.every((label) => label.trim() !== '') &&
    table.firstColumnWidth <= table.viewWidth * PINNED_SHARE
  );
}
