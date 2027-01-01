import { createHash, randomBytes } from 'node:crypto';

/**
 * 依頼 1 つだけに使える秘密の値。推測できないことだけが、頼んだ書き手の PC のほかに使わせない根拠になるので、256 ビットの乱数にする。
 * 接頭辞は、漏れたときに何の値かを見分けられるように付ける
 */
export const newReviewSecret = () => `knowledge_review_${randomBytes(32).toString('base64url')}`;

/** 秘密の値は保存せず、その SHA-256（小文字の 16 進）を secret_hash に保存する */
export const hashReviewSecret = (secret: string) =>
  createHash('sha256').update(secret).digest('hex');
