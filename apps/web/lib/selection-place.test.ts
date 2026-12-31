import { describe, expect, it, vi } from 'vitest';
import { HANDLE_SPACE, MENU_SPACE, placeBesideSelection, visibleArea } from './selection-place';

describe('選んだ文字のそばに出す部品の位置（placeBesideSelection）', () => {
  const area = { top: 0, left: 0, right: 400, bottom: 800 };
  const size = { width: 100, height: 32 };
  const place = (top: number, bottom: number, left = 50, touch = false) =>
    placeBesideSelection({ top, bottom, left }, size, area, touch);

  it('マウスでは選択のすぐ上に、入らなければすぐ下に出す', () => {
    expect(place(300, 320)).toEqual({ top: 262, left: 50 });
    expect(place(20, 40)).toEqual({ top: 46, left: 50 });
  });

  it('指の画面では、選択のつまみの下に離して出す。入らなければ、選択の上に出る OS のメニューのさらに上に出す', () => {
    expect(place(300, 320, 50, true)).toEqual({ top: 320 + HANDLE_SPACE, left: 50 });
    expect(place(700, 760, 50, true)).toEqual({ top: 700 - MENU_SPACE - 32, left: 50 });
  });

  it('上にも下にも入らない長い選択では、見えている範囲の下の端に出す', () => {
    for (const touch of [false, true]) {
      expect(place(-500, 900, 50, touch)).toEqual({ top: 800 - 32 - 8, left: 50 });
    }
  });

  it('横にはみ出さないよう、見えている範囲の端で止める', () => {
    expect(place(300, 320, 380).left).toBe(400 - 100 - 8);
    expect(place(300, 320, 2).left).toBe(8);
  });
});

it('visualViewport を実装していない環境ではウィンドウ全体に候補を表示できる', () => {
  vi.stubGlobal('window', { innerWidth: 390, innerHeight: 844 });
  expect(visibleArea()).toEqual({ top: 0, left: 0, right: 390, bottom: 844 });
});
