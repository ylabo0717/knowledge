import { describe, expect, it } from 'vitest';
import {
  arrivedAfterCheck,
  checkLineIndex,
  clearFeedCheck,
  confirmFeed,
  feedChecked,
  undoFeedCheck,
} from './feed-check';
import { forgetReading, lastRead, recordRead, setReadingOff } from './reading-marks';

/** localStorage の代わり。throwOnSet なら書くたびに容量の上限で断る */
function memoryStorage({ throwOnSet = false } = {}) {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (throwOnSet) throw new DOMException('いっぱいです', 'QuotaExceededError');
      items.set(key, value);
    },
    removeItem: (key: string) => {
      items.delete(key);
    },
  };
}

describe('前回の確認からの境目', () => {
  it('初回（確認の記録がない）は、どの項目も新しいとは言わず、線も引かない', () => {
    expect(arrivedAfterCheck(12, null)).toBe(false);
    expect(checkLineIndex([12, 11, 10], null, false)).toBeNull();
    expect(checkLineIndex([12, 11, 10], null, true)).toBeNull();
  });

  it('公開した時刻が同じ 2 件も、届いた順の番号で分ける。確認した番号の項目までが確認済み', () => {
    // 11 と 12 は同じ時刻の公開。前回は 11 まで確認した
    expect(arrivedAfterCheck(12, 11)).toBe(true);
    expect(arrivedAfterCheck(11, 11)).toBe(false);
    expect(checkLineIndex([12, 11, 10], 11, false)).toBe(1);
  });

  it('確認したあとに遅れて届いた項目（公開した時刻は前）は、届いた順で先頭に並び、新しい側に入る', () => {
    // 12 まで確認したあと、公開した時刻が 12 より前の項目が 13 として届いた
    expect(arrivedAfterCheck(13, 12)).toBe(true);
    expect(checkLineIndex([13, 12, 11], 12, false)).toBe(1);
  });

  it('確認した番号の項目が読めなくなって（非公開など）一覧から外れても、線は新しい側と確認済みの側のあいだに引く', () => {
    expect(checkLineIndex([14, 13, 11, 10], 12, false)).toBe(2);
  });

  it('先頭のページで、いちばん上から確認済みなら線は引かない（新しい更新がない）。続きのページなら上に引く', () => {
    expect(checkLineIndex([10, 9], 12, false)).toBeNull();
    expect(checkLineIndex([10, 9], 12, true)).toBe(0);
  });

  it('ページのどれもが新しければ、このページには線を引かない', () => {
    expect(checkLineIndex([14, 13], 12, false)).toBeNull();
    expect(checkLineIndex([14, 13], 12, true)).toBeNull();
    expect(checkLineIndex([], 12, true)).toBeNull();
  });
});

describe('ここまで確認と取り消し', () => {
  it('一覧の先頭の番号までを確認し、同じ利用者が次に開くとその番号を返す', () => {
    const storage = memoryStorage();
    expect(confirmFeed(storage, 'u-1', 12)).toEqual({ kind: 'confirmed', from: null, to: 12 });
    expect(feedChecked(storage, 'u-1')).toBe(12);
  });

  it('端末に残すのは利用者と番号だけで、題やノートの ID は残さない', () => {
    const storage = memoryStorage();
    confirmFeed(storage, 'u-1', 12);
    expect([...storage.items.values()].map((value) => JSON.parse(value))).toEqual([
      { userId: 'u-1', seq: 12 },
    ]);
  });

  it('取り消すと、確認する前の番号に戻す。初めての確認を取り消すと記録はなくなる', () => {
    const storage = memoryStorage();
    const first = confirmFeed(storage, 'u-1', 10);
    const second = confirmFeed(storage, 'u-1', 15);
    expect(second).toEqual({ kind: 'confirmed', from: 10, to: 15 });
    if (second.kind !== 'confirmed' || first.kind !== 'confirmed')
      throw new Error('確認できていない');

    expect(undoFeedCheck(storage, 'u-1', second)).toEqual({ kind: 'undone', checked: 10 });
    expect(feedChecked(storage, 'u-1')).toBe(10);
    expect(undoFeedCheck(storage, 'u-1', first)).toEqual({ kind: 'undone', checked: null });
    expect(feedChecked(storage, 'u-1')).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it('複数のタブ: 先まで確認したあと、前に開いたタブで確認しても境目は戻らない', () => {
    const storage = memoryStorage();
    // 新しく開いたタブ（先頭 15）で確認したあと、前から開いていたタブ（先頭 10）で確認する
    confirmFeed(storage, 'u-1', 15);
    expect(confirmFeed(storage, 'u-1', 10)).toEqual({ kind: 'already', checked: 15 });
    expect(feedChecked(storage, 'u-1')).toBe(15);
  });

  it('複数のタブ: 確認したあとにほかのタブで確認位置が変わったら、取り消してもほかのタブの確認は消さない', () => {
    const storage = memoryStorage();
    const here = confirmFeed(storage, 'u-1', 10);
    if (here.kind !== 'confirmed') throw new Error('確認できていない');
    confirmFeed(storage, 'u-1', 15);

    expect(undoFeedCheck(storage, 'u-1', here)).toEqual({ kind: 'changed', checked: 15 });
    expect(feedChecked(storage, 'u-1')).toBe(15);
  });

  it('残せなければ（容量の上限）failed で、記録は変えない', () => {
    const storage = memoryStorage({ throwOnSet: true });
    expect(confirmFeed(storage, 'u-1', 12)).toEqual({ kind: 'failed' });
    expect(feedChecked(storage, 'u-1')).toBeNull();
  });
});

describe('利用者の切り替え・ログアウト・端末で残さない設定・消す', () => {
  it('ほかの利用者には前の人の確認位置を返さず、その場で消す', () => {
    const storage = memoryStorage();
    confirmFeed(storage, 'u-1', 12);
    expect(feedChecked(storage, 'u-2')).toBeNull();
    expect(feedChecked(storage, 'u-1')).toBeNull();
  });

  it('ほかの利用者が確認すると、前の人の確認位置に替わる', () => {
    const storage = memoryStorage();
    confirmFeed(storage, 'u-1', 12);
    expect(confirmFeed(storage, 'u-2', 8)).toEqual({ kind: 'confirmed', from: null, to: 8 });
    expect(feedChecked(storage, 'u-1')).toBeNull();
  });

  it('前の人の読み位置が残っていても、いまの人の確認位置は消さない', () => {
    const storage = memoryStorage();
    recordRead(storage, 'u-1', { noteId: 'n-1', revision: 1, heading: null }, 0);
    confirmFeed(storage, 'u-2', 12);
    expect(lastRead(storage, 'u-2', 'n-1', 0)).toBeNull();
    expect(feedChecked(storage, 'u-2')).toBe(12);
  });

  it('ログアウトで消す', () => {
    const storage = memoryStorage();
    confirmFeed(storage, 'u-1', 12);
    forgetReading(storage);
    expect(feedChecked(storage, 'u-1')).toBeNull();
  });

  it('端末で残さない設定（履歴無効）にすると、いまの確認位置を消し、確認しても残さず、境目も作らない。戻せばまた残す', () => {
    const storage = memoryStorage();
    confirmFeed(storage, 'u-1', 12);
    setReadingOff(storage, true);
    expect(feedChecked(storage, 'u-1')).toBeNull();
    expect(confirmFeed(storage, 'u-1', 15)).toEqual({ kind: 'off' });
    expect(feedChecked(storage, 'u-1')).toBeNull();
    expect(checkLineIndex([15, 14], feedChecked(storage, 'u-1'), false)).toBeNull();

    setReadingOff(storage, false);
    expect(confirmFeed(storage, 'u-1', 15)).toEqual({ kind: 'confirmed', from: null, to: 15 });
  });

  it('確認位置を消せる', () => {
    const storage = memoryStorage();
    confirmFeed(storage, 'u-1', 12);
    clearFeedCheck(storage);
    expect(feedChecked(storage, 'u-1')).toBeNull();
  });

  it('壊れた記録（ほかの版の画面が書いたものなど）はないものとして扱う', () => {
    const storage = memoryStorage();
    for (const broken of ['{', 'null', '{"userId":"u-1","seq":"12"}', '{"userId":"u-1"}']) {
      storage.items.set('knowledge:feed-check', broken);
      expect(feedChecked(storage, 'u-1')).toBeNull();
    }
  });
});
