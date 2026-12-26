import { describe, expect, it } from 'vitest';
import {
  clearReads,
  forgetReading,
  isReadingOff,
  lastRead,
  READ_LIMIT,
  READING_KEY,
  READING_TTL_MS,
  readingEnded,
  recentReads,
  recordRead,
  resumeOffer,
  setReadingOff,
} from './reading-marks';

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

const DAY = 24 * 60 * 60 * 1000;
const now = Date.UTC(2026, 11, 17);
const section = { noteId: 'n-1', revision: 3, heading: '再取込の判断表' };

describe('直近の読み位置', () => {
  it('同じ利用者が同じノートを開けば、最後に読んだ版と節を返す', () => {
    const storage = memoryStorage();
    recordRead(storage, 'u-1', section, now);
    expect(lastRead(storage, 'u-1', 'n-1', now + DAY)).toEqual({ ...section, at: now });
    expect(lastRead(storage, 'u-1', 'n-2', now + DAY)).toBeNull();
  });

  it('節がない（見出しより上）ときは、同じ版なら前に読んだ節を残し、版が変わればその版だけを残す', () => {
    const storage = memoryStorage();
    recordRead(storage, 'u-1', section, now);
    recordRead(storage, 'u-1', { ...section, heading: null }, now + 1);
    expect(lastRead(storage, 'u-1', 'n-1', now + 1)).toEqual({ ...section, at: now + 1 });
    recordRead(storage, 'u-1', { noteId: 'n-1', revision: 4, heading: null }, now + 2);
    expect(lastRead(storage, 'u-1', 'n-1', now + 2)).toEqual({
      noteId: 'n-1',
      revision: 4,
      heading: null,
      at: now + 2,
    });
  });

  it('上限を超えたら、古く読んだノートから消す', () => {
    const storage = memoryStorage();
    for (let i = 0; i <= READ_LIMIT; i++) {
      recordRead(storage, 'u-1', { ...section, noteId: `n-${i}` }, now + i);
    }
    expect(lastRead(storage, 'u-1', 'n-0', now + READ_LIMIT)).toBeNull();
    expect(lastRead(storage, 'u-1', 'n-1', now + READ_LIMIT)).not.toBeNull();
  });

  it('期限を過ぎた記録は返さない', () => {
    const storage = memoryStorage();
    recordRead(storage, 'u-1', section, now);
    expect(lastRead(storage, 'u-1', 'n-1', now + READING_TTL_MS)).not.toBeNull();
    expect(lastRead(storage, 'u-1', 'n-1', now + READING_TTL_MS + 1)).toBeNull();
  });

  it('読んだ位置の記録を消せる', () => {
    const storage = memoryStorage();
    recordRead(storage, 'u-1', section, now);
    clearReads(storage, 'u-1');
    expect(lastRead(storage, 'u-1', 'n-1', now)).toBeNull();
  });

  it('残せなくても（容量の上限）読むことは止めない', () => {
    expect(() =>
      recordRead(memoryStorage({ throwOnSet: true }), 'u-1', section, now),
    ).not.toThrow();
  });
});

describe('最近読んだノート（ヘッダーの検索）', () => {
  it('読んだ新しい順に、ノートごとの最後の読み位置を返す', () => {
    const storage = memoryStorage();
    recordRead(storage, 'u-1', section, now);
    recordRead(storage, 'u-1', { noteId: 'n-2', revision: 1, heading: null }, now + 1);
    recordRead(storage, 'u-1', { ...section, heading: '後片付け' }, now + 2);
    expect(recentReads(storage, 'u-1', now + 3).map((read) => [read.noteId, read.at])).toEqual([
      ['n-1', now + 2],
      ['n-2', now + 1],
    ]);
  });

  it('期限を過ぎたものと、ほかの人の記録は返さない', () => {
    const storage = memoryStorage();
    recordRead(storage, 'u-1', section, now);
    expect(recentReads(storage, 'u-1', now + READING_TTL_MS + 1)).toEqual([]);
    recordRead(storage, 'u-1', section, now);
    expect(recentReads(storage, 'u-2', now)).toEqual([]);
  });

  it('端末で残さない設定なら何も返さず、記録を作らない', () => {
    const storage = memoryStorage();
    setReadingOff(storage, true);
    expect(recentReads(storage, 'u-1', now)).toEqual([]);
    expect(storage.items.has(READING_KEY)).toBe(false);
  });
});

describe('利用者の切り替え・ログアウト・保存禁止', () => {
  it('ほかの利用者には前の人の記録を返さず、その場で消す', () => {
    const storage = memoryStorage();
    recordRead(storage, 'u-1', section, now);
    expect(lastRead(storage, 'u-2', 'n-1', now)).toBeNull();
    expect(storage.items.has(READING_KEY)).toBe(false);
    expect(lastRead(storage, 'u-1', 'n-1', now)).toBeNull();
  });

  it('ログアウトで記録を消す', () => {
    const storage = memoryStorage();
    recordRead(storage, 'u-1', section, now);
    forgetReading(storage);
    expect(lastRead(storage, 'u-1', 'n-1', now)).toBeNull();
  });

  it('保存しない設定にすると、記録を消し、それからは残さない。戻せばまた残す', () => {
    const storage = memoryStorage();
    recordRead(storage, 'u-1', section, now);
    setReadingOff(storage, true);
    expect(isReadingOff(storage)).toBe(true);
    expect(lastRead(storage, 'u-1', 'n-1', now)).toBeNull();
    recordRead(storage, 'u-1', section, now);
    expect(storage.items.has(READING_KEY)).toBe(false);
    // 設定は端末のもので、ログアウトしても残る
    forgetReading(storage);
    expect(isReadingOff(storage)).toBe(true);
    setReadingOff(storage, false);
    recordRead(storage, 'u-1', section, now);
    expect(lastRead(storage, 'u-1', 'n-1', now)).not.toBeNull();
  });

  it('壊れた記録（ほかの版の画面が書いたものなど）は空として扱う', () => {
    const storage = memoryStorage();
    storage.items.set(READING_KEY, '{"userId":"u-1","reads":[{"noteId":1}]}');
    expect(lastRead(storage, 'u-1', 'n-1', now)).toBeNull();
    storage.items.set(READING_KEY, '{');
    expect(recentReads(storage, 'u-1', now)).toEqual([]);
  });
});

describe('別のタブでの記録の変化（storage イベント）', () => {
  const change = (key: string | null, newValue: string | null) => ({ key, newValue });

  it('別のタブでログアウトして記録が消えたら、この人の記録は終わり、開いていた画面はもう残さない', () => {
    expect(readingEnded(change(READING_KEY, null), 'u-1')).toBe(true);
    // localStorage をまるごと消したとき
    expect(readingEnded(change(null, null), 'u-1')).toBe(true);
  });

  it('ほかの人の記録に替わったら終わり。同じ人が別のタブで書き直しただけなら続ける', () => {
    const storage = memoryStorage();
    recordRead(storage, 'u-2', section, now);
    expect(readingEnded(change(READING_KEY, storage.getItem(READING_KEY)), 'u-1')).toBe(true);
    expect(readingEnded(change(READING_KEY, storage.getItem(READING_KEY)), 'u-2')).toBe(false);
    clearReads(storage, 'u-2');
    expect(readingEnded(change(READING_KEY, storage.getItem(READING_KEY)), 'u-2')).toBe(false);
  });

  it('壊れた記録に替わったら終わり。ほかの名前の変化は関わらない', () => {
    expect(readingEnded(change(READING_KEY, '{'), 'u-1')).toBe(true);
    expect(readingEnded(change('knowledge:body-layout', null), 'u-1')).toBe(false);
  });
});

describe('続きからの案内', () => {
  const note = {
    id: 'n-1',
    revision: 3,
    headings: [
      { depth: 2, anchor: '手順', text: '手順' },
      { depth: 2, anchor: '再取込の判断表', text: '再取込の判断表' },
    ],
  };

  it('記録がなければ案内しない。同じ版で節のない記録も案内しない', () => {
    expect(resumeOffer(null, note)).toBeNull();
    expect(resumeOffer({ ...section, heading: null, at: now }, note)).toBeNull();
  });

  it('同じ版でその節があれば、続きから読める節として返す（移るかは読む人が選ぶ）', () => {
    expect(resumeOffer({ ...section, at: now }, note)).toEqual({
      updatedFrom: null,
      read: { kind: 'same', heading: '再取込の判断表' },
    });
  });

  it('前回読んだ版から更新されていれば、その版を返し、旧位置は同じ節と決めつけない', () => {
    const offer = resumeOffer({ ...section, revision: 2, at: now }, note);
    expect(offer?.updatedFrom).toBe(2);
    expect(offer?.read).toMatchObject({ kind: 'revised', from: 2, to: 3 });
    expect(resumeOffer({ noteId: 'n-1', revision: 2, heading: null, at: now }, note)).toEqual({
      updatedFrom: 2,
      read: null,
    });
    expect(
      resumeOffer({ ...section, revision: 2, heading: '消えた節', at: now }, note)?.read,
    ).toMatchObject({ kind: 'missing' });
  });
});
