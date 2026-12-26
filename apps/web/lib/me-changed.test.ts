import { describe, expect, it } from 'vitest';
import { announceMeChanged, onMeChanged } from './me-changed';

describe('自分の情報が変わった知らせ', () => {
  it('知らせると聞いている人を呼び、やめたあとは呼ばない', () => {
    let calls = 0;
    const stop = onMeChanged(() => {
      calls += 1;
    });
    announceMeChanged();
    expect(calls).toBe(1);
    stop();
    announceMeChanged();
    expect(calls).toBe(1);
  });
});
