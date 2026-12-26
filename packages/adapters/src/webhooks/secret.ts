import { randomBytes } from 'node:crypto';

/** 署名に使う秘密の値の接頭辞。続きは、鍵（HMAC-SHA256）のバイト列の Base64（Standard Webhooks の形） */
const PREFIX = 'whsec_';

/** 256 ビットの乱数の鍵。推測できないことだけが、ほかの人に知らせを偽らせない根拠になる */
export const newWebhookSecret = (): string => PREFIX + randomBytes(32).toString('base64');

/** 秘密の値から、署名に使う鍵を取り出す */
export const webhookKey = (secret: string): Buffer =>
  Buffer.from(secret.slice(PREFIX.length), 'base64');
