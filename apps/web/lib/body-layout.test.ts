import { describe, expect, it } from 'vitest';
import { readBodyLayout, saveBodyLayout } from './body-layout';

/** localStorage の代わり */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  };
}

describe('本文とプレビューの並べ方（readBodyLayout と saveBodyLayout）', () => {
  it('選んでいなければタブで切り替える', () => {
    expect(readBodyLayout(memoryStorage(), 'u1')).toBe('tabs');
  });

  it('選んだ並べ方を同じ人が次に開いたときに読む。ほかの人には効かない', () => {
    const storage = memoryStorage();
    saveBodyLayout(storage, 'u1', 'side');
    expect(readBodyLayout(storage, 'u1')).toBe('side');
    expect(readBodyLayout(storage, 'u2')).toBe('tabs');
    saveBodyLayout(storage, 'u1', 'tabs');
    expect(readBodyLayout(storage, 'u1')).toBe('tabs');
  });

  it('知らない値が残っていればタブにする', () => {
    const storage = memoryStorage();
    storage.setItem('knowledge:body-layout:u1', 'grid');
    expect(readBodyLayout(storage, 'u1')).toBe('tabs');
  });

  it('並べ方を残せなくても（容量の上限など）投げない', () => {
    const storage = memoryStorage();
    storage.setItem = () => {
      throw new DOMException('いっぱいです', 'QuotaExceededError');
    };
    expect(() => saveBodyLayout(storage, 'u1', 'side')).not.toThrow();
  });
});
