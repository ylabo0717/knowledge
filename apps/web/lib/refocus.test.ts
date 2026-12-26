import { describe, expect, it } from 'vitest';
import { createRefocus } from './refocus';

describe('作り直されたボタンへフォーカスを戻す（createRefocus）', () => {
  it('頼んだボタンが作り直されたら、1 度だけ戻す', () => {
    const refocus = createRefocus();
    refocus.want('a');
    refocus.gone('a');
    expect(refocus.take('b')).toBe(false);
    expect(refocus.take('a')).toBe(true);
    expect(refocus.take('a')).toBe(false);
  });

  it('消えたのと同じ描画で作り直されなければ（ほかのページへ移った行）忘れ、あとで出ても戻さない', async () => {
    const refocus = createRefocus();
    refocus.want('a');
    refocus.gone('a');
    await Promise.resolve();
    expect(refocus.take('a')).toBe(false);
  });

  it('ほかのボタンが消えても忘れない', async () => {
    const refocus = createRefocus();
    refocus.want('a');
    refocus.gone('b');
    await Promise.resolve();
    expect(refocus.take('a')).toBe(true);
  });
});
