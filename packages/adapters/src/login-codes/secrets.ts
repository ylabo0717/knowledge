import { createHash, randomBytes, randomInt } from 'node:crypto';

/** ログインのコードと秘密の値の作り方と、保存するハッシュ値。メモリーと PostgreSQL の実装で共有する */

/** 6 桁の数字のコード。先頭の 0 も含めて 000000〜999999 が同じ確からしさで出る */
export const newLoginCode = () => String(randomInt(1_000_000)).padStart(6, '0');

/** 256 ビットの乱数の秘密の値。推測できないことだけが、コードを頼んだブラウザーのほかにコードを使わせない根拠になる */
export const newChallenge = () => randomBytes(32).toString('base64url');

/** 保存するハッシュ値（SHA-256、小文字の 16 進） */
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
