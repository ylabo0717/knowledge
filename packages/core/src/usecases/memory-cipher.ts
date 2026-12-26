import type { SecretCipher } from '../ports/index.js';

/** テスト用の暗号化。暗号文は「sealed:」を前に付けるだけで、付いていないものは読めない */
export const memoryCipher: SecretCipher = {
  seal: (value) => `sealed:${value}`,
  open: (sealed) => (sealed.startsWith('sealed:') ? sealed.slice(7) : null),
};
