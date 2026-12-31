import { createHash } from 'node:crypto';

/** 本文の SHA-256（16 進）。PostgreSQL では encode(sha256(convert_to(body, 'UTF8')), 'hex') が同じ値になる */
export const bodyHash = (body: string): string => createHash('sha256').update(body).digest('hex');

/**
 * 削除していないコメントの内容を表す値。ID 順で照合する。削除して同じ文を投稿し直したときは ID、同じ時刻に同じ本文へ戻したときは版で見分ける。
 * 本文は長いことがあるので、DB の中でハッシュにしたものを受け取る
 */
export function commentVersion(
  rows: readonly { id: string; version: number; bodyHash: string }[],
): string {
  const hash = createHash('sha256');
  for (const { id, version, bodyHash } of rows.toSorted((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )) {
    hash.update(JSON.stringify([id, version, bodyHash]));
  }
  return hash.digest('hex');
}
