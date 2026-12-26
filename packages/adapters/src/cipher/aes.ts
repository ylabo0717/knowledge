import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { SecretCipher } from '@knowledge/core';
import { type Env, requiredFromEnv } from '../env.js';

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** AES-256-GCM での暗号化。暗号文は「初期化ベクトル・認証タグ・本文」をつないだ base64url */
export class AesSecretCipher implements SecretCipher {
  /** key は 32 バイトの鍵 */
  constructor(private readonly key: Buffer) {}

  seal(value: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: TAG_BYTES });
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
  }

  open(sealed: string): string | null {
    const bytes = Buffer.from(sealed, 'base64url');
    const iv = bytes.subarray(0, IV_BYTES);
    const tag = bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, iv, { authTagLength: TAG_BYTES });
      decipher.setAuthTag(tag);
      const body = decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES));
      return Buffer.concat([body, decipher.final()]).toString('utf8');
    } catch {
      // 鍵が違うか、書き換えられている
      return null;
    }
  }
}

/** 管理画面で決めた秘密の値を暗号化する鍵（SETTINGS_SECRET）。API とジョブ処理で同じ値にする */
export function secretCipherFromEnv(env: Env): AesSecretCipher {
  const value = requiredFromEnv(env, 'SETTINGS_SECRET');
  if (!/^[0-9a-f]{64}$/i.test(value)) {
    throw new Error(
      'SETTINGS_SECRET は openssl rand -hex 32 で作った 64 桁の 16 進数にしてください（値はログに出しません）',
    );
  }
  return new AesSecretCipher(Buffer.from(value, 'hex'));
}
