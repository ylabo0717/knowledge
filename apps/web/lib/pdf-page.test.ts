import { describe, expect, it } from 'vitest';
import { PDF_PAGE_LIMIT, pageAt, readPdfPage, savePdfPage } from './pdf-page';

/** sessionStorage の代わり（getItem と setItem と removeItem だけ） */
function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

describe('PDF の読んでいるページ', () => {
  it('上端が線より上にある最後のページを、読んでいるページにする（1 から数える）', () => {
    const tops = [-1200, -400, 150, 900];
    expect(pageAt(tops, 200)).toBe(3);
    expect(pageAt(tops, 100)).toBe(2);
  });

  it('最初のページの上端がまだ線より下なら、1 ページ目', () => {
    expect(pageAt([300, 1100], 200)).toBe(1);
    expect(pageAt([], 200)).toBe(1);
  });
});

describe('PDF のページ位置を残す', () => {
  it('残したページを、同じ添付を開き直したときに返す', () => {
    const storage = memoryStorage();
    savePdfPage(storage, 'a', 4);
    savePdfPage(storage, 'b', 2);
    expect(readPdfPage(storage, 'a')).toBe(4);
    expect(readPdfPage(storage, 'b')).toBe(2);
    expect(readPdfPage(storage, 'c')).toBeNull();
  });

  it('1 ページ目で離れたら、前に残したページも消す（次は初めから開く）', () => {
    const storage = memoryStorage();
    savePdfPage(storage, 'a', 4);
    savePdfPage(storage, 'a', 1);
    expect(readPdfPage(storage, 'a')).toBeNull();
  });

  it('新しく残したものから上限まで残し、あふれた古いものは消す', () => {
    const storage = memoryStorage();
    for (let i = 0; i <= PDF_PAGE_LIMIT; i++) savePdfPage(storage, `id-${i}`, 2);
    // いちど開き直したものは新しくなる
    savePdfPage(storage, 'id-1', 3);
    savePdfPage(storage, 'extra', 2);
    expect(readPdfPage(storage, 'id-0')).toBeNull();
    expect(readPdfPage(storage, 'id-2')).toBeNull();
    expect(readPdfPage(storage, 'id-1')).toBe(3);
    expect(readPdfPage(storage, `id-${PDF_PAGE_LIMIT}`)).toBe(2);
  });

  it('壊れた中身や、ページの番号でない値は使わない', () => {
    expect(readPdfPage(memoryStorage({ 'knowledge:pdf-pages': '{' }), 'a')).toBeNull();
    const odd = JSON.stringify([
      { id: 'a', page: 0 },
      { id: 'b', page: 2.5 },
      { id: 'c', page: '3' },
    ]);
    const storage = memoryStorage({ 'knowledge:pdf-pages': odd });
    expect(['a', 'b', 'c'].map((id) => readPdfPage(storage, id))).toEqual([null, null, null]);
  });

  it('残せなくても（容量の上限など）例外にしない', () => {
    const full = {
      ...memoryStorage(),
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(() => savePdfPage(full, 'a', 3)).not.toThrow();
  });
});
