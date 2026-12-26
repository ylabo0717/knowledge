import type { ByteSpan, ObjectStorage, StoredObject } from '@knowledge/core';

/** テストと開発用の、メモリ上のファイル保存 */
export class MemoryObjectStorage implements ObjectStorage {
  private readonly objects = new Map<string, { body: Uint8Array; contentType: string }>();

  async put(key: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    this.objects.set(key, { body: body.slice(), contentType });
    return { key, size: body.byteLength, contentType };
  }

  async get(key: string, span?: ByteSpan) {
    const o = this.objects.get(key);
    return o
      ? {
          body: span ? o.body.slice(span.start, span.end + 1) : o.body.slice(),
          contentType: o.contentType,
        }
      : null;
  }

  async head(key: string): Promise<StoredObject | null> {
    const o = this.objects.get(key);
    return o ? { key, size: o.body.byteLength, contentType: o.contentType } : null;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}
