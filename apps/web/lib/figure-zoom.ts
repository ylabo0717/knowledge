/**
 * 読む画面で本文の図（画像と Mermaid の図）を拡大するときの倍率。
 * 拡大・縮小・全体表示のボタンで選び、ピンチの動作に頼らない
 */

export interface Size {
  width: number;
  height: number;
}

/** 選んだ倍率。'fit' は全体表示（枠に図全体が収まる倍率。いまの枠の大きさで決まる） */
export type Zoom = 'fit' | number;

/** 拡大・縮小で進む段。いちばん大きい段で止まる */
const STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

/** 全体表示の倍率。枠（area）に図（natural）全体が収まる倍率で、小さな図を実寸より大きくはしない（ぼやけさせない） */
export function fitScale(natural: Size, area: Size): number {
  return Math.min(1, area.width / natural.width, area.height / natural.height);
}

/** 選んだ倍率を数にする。fit はいまの全体表示の倍率 */
export const scaleOf = (zoom: Zoom, fit: number): number => (zoom === 'fit' ? fit : zoom);

/** 拡大したあとの倍率。いまより大きい次の段。いちばん大きい段なら null（拡大できない） */
export function zoomIn(zoom: Zoom, fit: number): Zoom | null {
  const scale = scaleOf(zoom, fit);
  return STEPS.find((step) => step > scale) ?? null;
}

/**
 * 縮小したあとの倍率。いまより小さい前の段で、全体表示より小さくはしない（全体表示に届けば fit）。
 * 全体表示と、選んだ段が全体表示以下のとき（拡大したあとに枠が広がった）は null（縮小できない）
 */
export function zoomOut(zoom: Zoom, fit: number): Zoom | null {
  if (zoom === 'fit' || zoom <= fit) return null;
  const smaller = STEPS.findLast((step) => step < zoom);
  return smaller === undefined || smaller <= fit ? 'fit' : smaller;
}

/**
 * 倍率を変えたあとの、枠の 1 つの向き（横か縦）の送り位置。枠の真ん中に見えていた図の点を、変えたあとも真ん中に見せる。
 * 図が枠より小さいと真ん中に置くので、その分のずれを除いて図の中の位置で比べる。
 * 送れる範囲の外（負や、図の端より先）はブラウザーが端に止める
 */
export function keepCenter(
  before: { scroll: number; view: number; content: number },
  content: number,
): number {
  const offset = (size: number) => Math.max(0, (before.view - size) / 2);
  const center = (before.scroll + before.view / 2 - offset(before.content)) / before.content;
  return Math.max(0, center * content - before.view / 2 + offset(content));
}

/** 横の動きとみなす、指の最短の距離（画面の px）。押すときの指の揺れでは移らない */
const SWIPE = 48;

/** 指を from から to へ動かして離したときに、何枚先の図へ移るか。左へ払えば次（1）、右へ払えば前（-1）。縦の動きが目立つときと、短いときは移らない（0） */
export function swipeStep(
  from: { x: number; y: number },
  to: { x: number; y: number },
): -1 | 0 | 1 {
  const across = to.x - from.x;
  if (Math.abs(across) < SWIPE || Math.abs(across) < Math.abs(to.y - from.y) * 2) return 0;
  return across < 0 ? 1 : -1;
}
