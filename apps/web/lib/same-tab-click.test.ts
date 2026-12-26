import { describe, expect, it } from 'vitest';
import { opensInThisTab } from './same-tab-click';

const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };

describe('このタブのまま移るクリック', () => {
  it('修飾キーのない左ボタンのクリック（Enter でのクリックも）は、このタブのまま移る', () => {
    expect(opensInThisTab(plain)).toBe(true);
  });

  it('修飾キー付きや左ボタン以外は、新しいタブやウィンドウで開くので、このタブは移らない', () => {
    for (const key of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const) {
      expect(opensInThisTab({ ...plain, [key]: true })).toBe(false);
    }
    expect(opensInThisTab({ ...plain, button: 1 })).toBe(false);
  });
});
