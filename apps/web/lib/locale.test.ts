import { describe, expect, it } from 'vitest';
import { chosenLocale, localeCookie, screenLocale } from './locale';

describe('画面の言語', () => {
  it('選んだ言語を、ブラウザーの言語より先に使う', () => {
    expect(screenLocale('en', 'ja')).toBe('en');
    expect(screenLocale('ja', 'en-US,en;q=0.9')).toBe('ja');
  });

  it.each([
    ['en-US,en;q=0.9,ja;q=0.8', 'en'],
    ['ja,en-US;q=0.9,en;q=0.8', 'ja'],
    ['en;q=0.5, ja;q=0.9', 'ja'],
    ['fr-FR,fr;q=0.9,en;q=0.8', 'en'],
    ['EN-gb', 'en'],
    ['en;q=0,ja;q=0.1', 'ja'],
    ['en;q=0', 'ja'],
    ['fr', 'ja'],
    ['*', 'ja'],
    ['', 'ja'],
    [null, 'ja'],
  ])(
    '選んでいなければブラウザーの言語、出せる言語がなければ日本語（%s → %s）',
    (header, expected) => {
      expect(screenLocale(undefined, header)).toBe(expected);
    },
  );

  it('知らない言語の Cookie は、選んでいないのと同じにする', () => {
    expect(chosenLocale('fr')).toBeUndefined();
    expect(screenLocale('fr', 'en')).toBe('en');
  });

  it('Cookie はどの画面でも読めるようにして 1 年残し、HTTPS なら Secure を付ける', () => {
    expect(localeCookie('en', true)).toBe(
      'knowledge-locale=en; Path=/; Max-Age=31536000; SameSite=Lax; Secure',
    );
    expect(localeCookie('ja', false)).toBe(
      'knowledge-locale=ja; Path=/; Max-Age=31536000; SameSite=Lax',
    );
  });
});
