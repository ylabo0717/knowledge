import { describe, expect, it } from 'vitest';
import { emailDomain, normalizeEmail, parseAddressList } from './session.js';

describe('normalizeEmail', () => {
  it('前後の空白を除き、全角を半角にし、小文字にする', () => {
    expect(normalizeEmail(' Ａlice@Example.CO.JP　')).toBe('alice@example.co.jp');
  });
});

describe('emailDomain', () => {
  it('ふつうの形のアドレスなら @ の後ろを返す。@ がないか、前か後ろが空なら null', () => {
    expect(emailDomain('alice@example.co.jp')).toBe('example.co.jp');
    expect(emailDomain('a.b_c%d+e-f@mail-1.example.co.jp')).toBe('mail-1.example.co.jp');
    expect(emailDomain('alice')).toBeNull();
    expect(emailDomain('@example.co.jp')).toBeNull();
    expect(emailDomain('alice@')).toBeNull();
  });

  it('宛先を分ける記号・空白・引用・2 つ目の @ があれば null（送信でほかの宛先に分かれないように）', () => {
    for (const email of [
      'a@evil.example,x@example.co.jp',
      'a@evil.example;x@example.co.jp',
      'a@evil.example x@example.co.jp',
      '<a@evil.example>x@example.co.jp',
      '"a@b"@example.co.jp',
      'a(b)@example.co.jp',
      'a@b@example.co.jp',
      'alice@localhost',
      'alice@.example.co.jp',
      'alice@example..co.jp',
    ]) {
      expect(emailDomain(email), email).toBeNull();
    }
  });
});

describe('parseAddressList', () => {
  it('カンマで区切り、normalizeEmail と同じくまとめる。空の項目と未設定は空', () => {
    expect([
      ...parseAddressList(' Alice@Example.com ,ｂob@example.com，carol@example.com,, '),
    ]).toEqual(['alice@example.com', 'bob@example.com', 'carol@example.com']);
    expect(parseAddressList(undefined).size).toBe(0);
    expect(parseAddressList('').size).toBe(0);
  });
});
