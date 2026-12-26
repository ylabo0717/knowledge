import { describe, expect, it } from 'vitest';
import { anchorShift, type Box, type ReadingAnchor, readingAnchor } from './reading-position';

/** 本文の段落など。top は画面の上からの位置 */
const box = (top: number, height: number) => ({ top, height });

/** 覚えた所。覚えなければ（null）テストを落とす */
function anchorAt(boxes: Box[], line: number): ReadingAnchor {
  const anchor = readingAnchor(boxes, line);
  if (anchor === null) throw new Error('読む位置を覚えなかった');
  return anchor;
}

describe('表示を変えても読んでいた所を同じ高さに残す（readingAnchor と anchorShift）', () => {
  it('線を通る段落の、線の位置の割合を覚え、変えたあとの段落で同じ割合の所を線に戻す', () => {
    const anchor = anchorAt([box(0, 100), box(120, 200), box(340, 100)], 220);
    expect(anchor).toEqual({ index: 1, ratio: 0.5, offset: 0 });
    // 文字を大きくして段落が 400 の高さになり、上の段落も伸びて 200 から始まる。半分の所（400）を線（220）へ戻すには 180 送る
    expect(anchorShift(box(200, 400), anchor, 220)).toBe(180);
  });

  it('線が段落の間の余白にあれば、次の段落の頭からの距離を保つ', () => {
    const anchor = anchorAt([box(0, 100), box(140, 100)], 120);
    expect(anchor).toEqual({ index: 1, ratio: 0, offset: -20 });
    expect(anchorShift(box(170, 130), anchor, 120)).toBe(30);
  });

  it('線が本文より下（コメントの欄など）にあれば、本文の末からの距離を保つ', () => {
    const anchor = anchorAt([box(0, 100), box(120, 100)], 300);
    expect(anchor).toEqual({ index: 1, ratio: 1, offset: 80 });
    // 本文が縮んで末が 220 から 180 に上がった。線の所に同じものを見せるには 40 戻す
    expect(anchorShift(box(100, 80), anchor, 300)).toBe(-40);
  });

  it('線が本文より上（題やブックマークの行）なら、本文を変えても動かないので何も覚えない', () => {
    expect(readingAnchor([box(100, 50)], 80)).toBeNull();
  });

  it('本文が空なら何も覚えない', () => {
    expect(readingAnchor([], 80)).toBeNull();
  });

  it('高さのない要素（空の段落）を通っても割れない', () => {
    const anchor = anchorAt([box(0, 0), box(0, 100)], 0);
    expect(Number.isFinite(anchorShift(box(10, 0), anchor, 0))).toBe(true);
  });
});
