import { describe, expect, it } from 'vitest';
import { EDIT_POSITION_LIMIT, readEditPosition, saveEditPosition } from './edit-position';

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
  };
}

const body = '# 手順書\n\n1. 申請する\n2. 確かめる\n';
const position = { anchor: 12, head: 15, top: 320 };

describe('編集位置', () => {
  it('同じ利用者が同じノートを同じ本文で開けば、離れたときの位置を返す', () => {
    const storage = memoryStorage();
    saveEditPosition(storage, 'u-1', 'n-1', body, position);
    expect(readEditPosition(storage, 'u-1', 'n-1', body)).toEqual(position);
  });

  it('本文が違えば（ほかの端末で書き換えた、保存できなかった）古い位置は返さない', () => {
    const storage = memoryStorage();
    saveEditPosition(storage, 'u-1', 'n-1', body, position);
    expect(readEditPosition(storage, 'u-1', 'n-1', `${body}3. 終える\n`)).toBeNull();
    expect(readEditPosition(storage, 'u-1', 'n-1', body.replace('申請', '提出'))).toBeNull();
  });

  it('ほかの利用者や、ほかのノートには返さない', () => {
    const storage = memoryStorage();
    saveEditPosition(storage, 'u-1', 'n-1', body, position);
    expect(readEditPosition(storage, 'u-2', 'n-1', body)).toBeNull();
    expect(readEditPosition(storage, 'u-1', 'n-2', body)).toBeNull();
  });

  it('本文そのものは残さない', () => {
    const storage = memoryStorage();
    saveEditPosition(storage, 'u-1', 'n-1', body, position);
    for (const value of storage.items.values()) {
      expect(value).not.toContain('手順書');
      expect(value).not.toContain('申請');
    }
  });

  it('同じノートは最後に離れたときの位置だけを残し、利用者ごとに新しいほうから決まった数のノートだけを残す', () => {
    const storage = memoryStorage();
    saveEditPosition(storage, 'u-1', 'n-0', body, position);
    saveEditPosition(storage, 'u-1', 'n-0', body, { anchor: 3, head: 3, top: 0 });
    expect(readEditPosition(storage, 'u-1', 'n-0', body)).toEqual({ anchor: 3, head: 3, top: 0 });
    for (let i = 1; i <= EDIT_POSITION_LIMIT; i++) {
      saveEditPosition(storage, 'u-1', `n-${i}`, body, position);
    }
    expect(readEditPosition(storage, 'u-1', 'n-0', body)).toBeNull();
    expect(readEditPosition(storage, 'u-1', 'n-1', body)).toEqual(position);
    expect(readEditPosition(storage, 'u-1', `n-${EDIT_POSITION_LIMIT}`, body)).toEqual(position);
  });

  it('残したものが壊れていれば何も返さず、次に離れたときに書き直す', () => {
    const storage = memoryStorage();
    saveEditPosition(storage, 'u-1', 'n-1', body, position);
    for (const key of storage.items.keys()) storage.items.set(key, '{壊れた');
    expect(readEditPosition(storage, 'u-1', 'n-1', body)).toBeNull();
    saveEditPosition(storage, 'u-1', 'n-1', body, position);
    expect(readEditPosition(storage, 'u-1', 'n-1', body)).toEqual(position);
    for (const key of storage.items.keys()) {
      storage.items.set(key, JSON.stringify([{ noteId: 'n-1', anchor: '12' }]));
    }
    expect(readEditPosition(storage, 'u-1', 'n-1', body)).toBeNull();
  });

  it('カーソルが画面より上や下にあっても、その位置を返す', () => {
    const storage = memoryStorage();
    for (const top of [-480, 2400]) {
      saveEditPosition(storage, 'u-1', 'n-1', body, { ...position, top });
      expect(readEditPosition(storage, 'u-1', 'n-1', body)).toEqual({ ...position, top });
    }
  });

  it('カーソルが先頭のまま離れたら、続きはないので前に残した位置も消す', () => {
    const storage = memoryStorage();
    saveEditPosition(storage, 'u-1', 'n-1', body, position);
    saveEditPosition(storage, 'u-1', 'n-1', body, { anchor: 0, head: 0, top: -480 });
    expect(readEditPosition(storage, 'u-1', 'n-1', body)).toBeNull();
  });

  it('本文に収まらない位置や、文字の間でない位置は返さない', () => {
    const storage = memoryStorage();
    saveEditPosition(storage, 'u-1', 'n-1', body, position);
    const [stored] = JSON.parse([...storage.items.values()][0] ?? '[]');
    for (const broken of [{ head: body.length + 1 }, { anchor: 1.5 }]) {
      for (const key of storage.items.keys()) {
        storage.items.set(key, JSON.stringify([{ ...stored, ...broken }]));
      }
      expect(readEditPosition(storage, 'u-1', 'n-1', body)).toBeNull();
    }
  });

  it('残せなくても（容量の上限）書く画面を止めない', () => {
    const storage = memoryStorage({ throwOnSet: true });
    expect(() => saveEditPosition(storage, 'u-1', 'n-1', body, position)).not.toThrow();
    expect(readEditPosition(storage, 'u-1', 'n-1', body)).toBeNull();
  });
});
