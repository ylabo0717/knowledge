import { describe, expect, it } from 'vitest';
import { fitScale, keepCenter, scaleOf, zoomIn, zoomOut } from './figure-zoom';

describe('図の拡大の倍率', () => {
  it('全体表示は、拡大の枠に図全体が収まる倍率にする', () => {
    expect(fitScale({ width: 1600, height: 1000 }, { width: 400, height: 500 })).toBe(0.25);
    expect(fitScale({ width: 1000, height: 2000 }, { width: 800, height: 500 })).toBe(0.25);
  });

  it('枠より小さな図は、全体表示でも実寸より大きくしない（ぼやけさせない）', () => {
    expect(fitScale({ width: 64, height: 32 }, { width: 400, height: 500 })).toBe(1);
  });

  it('全体表示の倍率と、選んだ倍率をそのまま使う', () => {
    expect(scaleOf('fit', 0.3)).toBe(0.3);
    expect(scaleOf(2, 0.3)).toBe(2);
  });

  it('拡大は、いまの倍率より大きい次の段へ進め、4 倍で止まる', () => {
    expect(zoomIn('fit', 0.3)).toBe(0.5);
    expect(zoomIn('fit', 0.1)).toBe(0.25);
    expect(zoomIn('fit', 1)).toBe(1.5);
    expect(zoomIn(1.5, 0.3)).toBe(2);
    expect(zoomIn(4, 0.3)).toBeNull();
  });

  it('縮小は、いまの倍率より小さい前の段へ戻し、全体表示より小さくはしない', () => {
    expect(zoomOut(2, 0.3)).toBe(1.5);
    expect(zoomOut(0.5, 0.3)).toBe('fit');
    expect(zoomOut(1.5, 1)).toBe('fit');
    expect(zoomOut('fit', 0.3)).toBeNull();
  });

  it('拡大したあとに枠が広がり、選んだ倍率が全体表示に追い越されたら、縮小しない（押しても図を大きくしない）', () => {
    // 縦に長い図を 25% に拡大したあと、端末を横に倒して全体表示が 60% になった
    expect(zoomOut(0.25, 0.6)).toBeNull();
    expect(zoomOut(0.5, 0.6)).toBeNull();
    // 全体表示とちょうど同じ倍率でも、縮小しても大きさは変わらないので押せなくする
    expect(zoomOut(0.5, 0.5)).toBeNull();
  });

  it('拡大と縮小を繰り返すと、全体表示に戻る', () => {
    let zoom = zoomIn('fit', 0.2);
    zoom = zoom === null ? null : zoomIn(zoom, 0.2);
    zoom = zoom === null ? null : zoomOut(zoom, 0.2);
    zoom = zoom === null ? null : zoomOut(zoom, 0.2);
    expect(zoom).toBe('fit');
  });
});

describe('倍率を変えたときに見ている所を保つ', () => {
  it('枠の真ん中に見えていた図の点を、倍率を変えたあとも真ん中に見せる', () => {
    // 幅 400 の枠で幅 1000 の図の 300〜700 を見ている（真ん中は図の 500 = 半分）。図が 2000 になれば 800〜1200 を見せる
    expect(keepCenter({ scroll: 300, view: 400, content: 1000 }, 2000)).toBe(800);
    // 図の 1/4 の所（250）を真ん中に見ていれば、2 倍にしても 1/4 の所（500）を真ん中に見せる
    expect(keepCenter({ scroll: 50, view: 400, content: 1000 }, 2000)).toBe(300);
  });

  it('枠より小さく真ん中に置いた図は、図の真ん中を保つ', () => {
    // 幅 200 の図を幅 400 の枠の真ん中に置いていた。幅 800 になったら、図の真ん中（400）を枠の真ん中に見せる
    expect(keepCenter({ scroll: 0, view: 400, content: 200 }, 800)).toBe(200);
    // 縮めて枠に収まるなら送らない
    expect(keepCenter({ scroll: 300, view: 400, content: 1000 }, 300)).toBe(0);
  });
});
