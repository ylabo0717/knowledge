import { describe, expect, it } from 'vitest';
import { AVATAR_TONES, avatarInitial, avatarTone, centerSquare } from './avatar';

describe('avatarInitial', () => {
  it('名前の最初の 1 文字。英字は大文字、前の空白は除く', () => {
    expect(avatarInitial('佐藤 アリス')).toBe('佐');
    expect(avatarInitial('  bob')).toBe('B');
  });

  it('絵文字や結合文字も 1 文字として扱い、空なら ?', () => {
    expect(avatarInitial('👩‍💻 開発')).toBe('👩‍💻');
    expect(avatarInitial('が')).toBe('が');
    expect(avatarInitial('')).toBe('?');
  });
});

describe('avatarTone', () => {
  it('同じ ID なら同じ色で、1〜AVATAR_TONES のどれか', () => {
    const ids = Array.from({ length: 50 }, (_, i) => `01a2${i}-user`);
    const tones = ids.map(avatarTone);
    expect(tones).toEqual(ids.map(avatarTone));
    expect(new Set(tones).size).toBe(AVATAR_TONES);
    for (const tone of tones) expect(tone >= 1 && tone <= AVATAR_TONES).toBe(true);
  });
});

describe('centerSquare', () => {
  it('短い辺を一辺に、真ん中の正方形を切り出す範囲', () => {
    expect(centerSquare(400, 300)).toEqual({ x: 50, y: 0, size: 300 });
    expect(centerSquare(300, 401)).toEqual({ x: 0, y: 50, size: 300 });
    expect(centerSquare(256, 256)).toEqual({ x: 0, y: 0, size: 256 });
  });
});
