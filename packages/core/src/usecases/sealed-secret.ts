import type { SecretCipher } from '../ports/index.js';

/** 暗号化して保存した秘密の値を読む。なければ空の文字。暗号化の鍵が変わって読めなければ null */
export const openSecret = (cipher: SecretCipher, sealed: string | null | undefined) =>
  sealed ? cipher.open(sealed) : '';

/** いま使う秘密の値を読む。読めなければ、直し方を書いて投げる。name は秘密の値の名前 */
export function openSecretOrThrow(cipher: SecretCipher, sealed: string | null, name: string) {
  const secret = openSecret(cipher, sealed);
  if (secret === null) {
    throw new Error(
      `保存した${name}を復号できません。SETTINGS_SECRET を元に戻すか、管理画面で入れ直してください`,
    );
  }
  return secret;
}

/** 設定を使うのに、秘密の値を打つ必要があるか。none: 要らない、optional: 打たなければ保存したものを使う、required: 打たないと断られる */
export type SecretNeed = 'none' | 'optional' | 'required';
