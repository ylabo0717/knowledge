import { createHash } from 'node:crypto';
import type { StoredComment } from '@knowledge/core';

/** 一覧は返信を親ごとにまとめるため、ID 順で照合する。削除して同じ文を投稿し直したときは ID、同じ時刻に編集したときは本文で見分ける */
export function commentVersion(
  rows: readonly Pick<StoredComment, 'id' | 'editedAt' | 'body'>[],
): string {
  const hash = createHash('sha256');
  for (const { id, editedAt, body } of rows.toSorted((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )) {
    hash.update(JSON.stringify([id, editedAt, body]));
  }
  return hash.digest('hex');
}
