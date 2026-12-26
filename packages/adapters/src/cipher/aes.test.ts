import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AesSecretCipher, secretCipherFromEnv } from './aes.js';

describe('AesSecretCipher', () => {
  it('同じ鍵なら元に戻る。同じ値でも暗号文は毎回違い、元の値を含まない', () => {
    const key = randomBytes(32);
    const cipher = new AesSecretCipher(key);
    const sealed = cipher.seal('パスワード p@ss');
    expect(new AesSecretCipher(key).open(sealed)).toBe('パスワード p@ss');
    expect(cipher.seal('パスワード p@ss')).not.toBe(sealed);
    expect(Buffer.from(sealed, 'base64url').toString()).not.toContain('p@ss');
  });

  it('別の鍵、書き換えた暗号文、短すぎる値は読めない', () => {
    const cipher = new AesSecretCipher(randomBytes(32));
    const sealed = cipher.seal('secret');
    const changed = Buffer.from(sealed, 'base64url');
    changed.writeUInt8(changed.readUInt8(changed.length - 1) ^ 1, changed.length - 1);
    expect(new AesSecretCipher(randomBytes(32)).open(sealed)).toBeNull();
    expect(cipher.open(changed.toString('base64url'))).toBeNull();
    expect(cipher.open('')).toBeNull();
  });
});

describe('secretCipherFromEnv', () => {
  it('64 桁の 16 進数だけを受け取り、だめなら値を書かずに変数の名前を知らせる', () => {
    expect(secretCipherFromEnv({ SETTINGS_SECRET: 'a'.repeat(64) }).open('x')).toBeNull();
    expect(() => secretCipherFromEnv({})).toThrow('SETTINGS_SECRET が設定されていません');
    expect(() => secretCipherFromEnv({ SETTINGS_SECRET: 'himitsu' })).toThrow(
      /^SETTINGS_SECRET は(?!.*himitsu)/,
    );
  });
});
