/** 画面に対する縦の位置と高さ（getBoundingClientRect の top と height） */
export interface Box {
  top: number;
  height: number;
}

/**
 * 読んでいた所。本文の index 番目の要素の、上から ratio（0〜1）の高さに offset を足した所が、読む位置の線にあった
 */
export interface ReadingAnchor {
  index: number;
  ratio: number;
  offset: number;
}

/**
 * 本文の表示（文字の大きさ・行間・幅）を変える前に、読む位置の線（line）にある所を覚える。boxes は本文の要素を上から並べたもの。
 * 線を通る要素があればその中の割合を、要素の間の余白にあれば次の要素の頭からの距離を、本文より下にあれば本文の末からの距離を覚える。
 * 線が本文より上（題やブックマークの行）なら、本文を組み直しても動かないので null
 */
export function readingAnchor(boxes: Box[], line: number): ReadingAnchor | null {
  const first = boxes[0];
  if (first === undefined || line < first.top) return null;
  for (const [index, box] of boxes.entries()) {
    if (line < box.top) return { index, ratio: 0, offset: line - box.top };
    if (line < box.top + box.height) {
      return { index, ratio: (line - box.top) / box.height, offset: 0 };
    }
  }
  const index = boxes.length - 1;
  const last = boxes[index] as Box;
  return { index, ratio: 1, offset: line - (last.top + last.height) };
}

/** 表示を変えたあとの、覚えた要素の位置（box）から、覚えた所を線（line）へ戻すためにページを送る量（下へ正） */
export function anchorShift(box: Box, anchor: ReadingAnchor, line: number): number {
  return box.top + anchor.ratio * box.height + anchor.offset - line;
}
