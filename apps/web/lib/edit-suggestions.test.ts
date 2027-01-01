import { describe, expect, it } from 'vitest';
import { aroundOriginal, evidenceUrl } from './edit-suggestions';

const content = (before: string, after: string) => ({
  kind: 'text' as const,
  headingText: null,
  paragraph: `${before}直す${after}`,
  start: before.length,
  original: '直す',
  replacement: '直した',
});

describe('修正提案の見せ方', () => {
  it('直す文の前後 40 文字までを出し、切ったほうにだけ「…」を付ける', () => {
    expect(aroundOriginal(content('', ''))).toEqual({ before: '', after: '' });
    const fits = 'あ'.repeat(40);
    expect(aroundOriginal(content(fits, fits))).toEqual({ before: fits, after: fits });
    expect(aroundOriginal(content(`い${fits}`, fits))).toEqual({
      before: `…${fits}`,
      after: fits,
    });
    expect(aroundOriginal(content(fits, `${fits}い`))).toEqual({
      before: fits,
      after: `${fits}…`,
    });
  });

  it('切るときに、2 つ分の字を割らない', () => {
    const emoji = '🍣'.repeat(41);
    expect(aroundOriginal(content(emoji, emoji))).toEqual({
      before: `…${'🍣'.repeat(40)}`,
      after: `${'🍣'.repeat(40)}…`,
    });
  });

  it.each([
    ['https://example.com/a?b=1#c', 'https://example.com/a?b=1#c'],
    ['HTTP://example.com/', 'http://example.com/'],
    // 見た目は example.com の中に見えて、実際には違うホストを開く
    ['https://evil.example\\@example.com/', 'https://evil.example/@example.com/'],
    ['https://example.com/ の 2 章', null],
    ['設計の資料', null],
    ['javascript:alert(1)', null],
    ['https://', null],
  ])('根拠が http の URL だけのときに、実際に開く形のリンクにする: %s', (evidence, url) => {
    expect(evidenceUrl(evidence)).toBe(url);
  });
});
