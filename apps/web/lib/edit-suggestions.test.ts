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
    ['https://example.com/a?b=1#c', true],
    ['HTTP://example.com/', true],
    ['https://example.com/ の 2 章', false],
    ['設計の資料', false],
    ['javascript:alert(1)', false],
    ['https://', false],
  ])('根拠が http の URL だけのときにリンクにする: %s', (evidence, linked) => {
    expect(evidenceUrl(evidence)).toBe(linked ? evidence : null);
  });
});
