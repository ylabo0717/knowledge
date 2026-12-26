import { createHash } from 'node:crypto';
import type { IdempotencyKey } from '@knowledge/core';

/**
 * 要求の Idempotency-Key を、中核に渡す形にする。付いていなければ null。content は要求の中身（既定値を当てたあと）で、
 * 同じ鍵の要求が同じ中身かをこの指紋で比べる。指紋は DB に残るので、並びや形を変えると先の要求と比べられなくなる
 */
export function idempotencyOf(
  key: string | undefined,
  content: readonly unknown[],
): IdempotencyKey | null {
  if (key === undefined) return null;
  const fingerprint = createHash('sha256').update(JSON.stringify(content)).digest('base64url');
  return { key, fingerprint };
}
