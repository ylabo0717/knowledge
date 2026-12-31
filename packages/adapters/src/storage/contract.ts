import type { ObjectStorage } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/**
 * ファイル保存の接続口に共通のテスト。
 * どの実装（メモリ、VersityGW、Amazon S3）も、このテストを通ること。
 */
export function describeObjectStorage(name: string, create: () => ObjectStorage) {
  describe(`ObjectStorage: ${name}`, () => {
    const body = new TextEncoder().encode('こんにちは');

    it('保存したものを取り出せる', async () => {
      const s = create();
      const key = `test/${crypto.randomUUID()}.txt`;
      await s.put(key, body, 'text/plain');
      const got = await s.get(key);
      expect(got?.contentType).toBe('text/plain');
      expect(new TextDecoder().decode(got?.body)).toBe('こんにちは');
      expect((await s.head(key))?.size).toBe(body.byteLength);
      await s.delete(key);
    });

    it('一部だけを取り出せる。始めと終わりのバイトも含む', async () => {
      const s = create();
      const key = `test/${crypto.randomUUID()}.txt`;
      await s.put(key, new TextEncoder().encode('0123456789'), 'text/plain');
      const read = async (start: number, end: number) =>
        new TextDecoder().decode((await s.get(key, { start, end }))?.body);
      expect(await read(0, 0)).toBe('0');
      expect(await read(3, 5)).toBe('345');
      expect(await read(9, 9)).toBe('9');
      await s.delete(key);
    });

    it('空のファイルも保存して取り出せる', async () => {
      const s = create();
      const key = `test/${crypto.randomUUID()}.txt`;
      await s.put(key, new Uint8Array(), 'text/plain');
      expect((await s.get(key))?.body.byteLength).toBe(0);
      expect((await s.head(key))?.size).toBe(0);
      await s.delete(key);
    });

    it('存在しないキーは null を返す', async () => {
      const s = create();
      expect(await s.get(`missing/${crypto.randomUUID()}`)).toBeNull();
      expect(await s.get(`missing/${crypto.randomUUID()}`, { start: 0, end: 1 })).toBeNull();
      expect(await s.head(`missing/${crypto.randomUUID()}`)).toBeNull();
    });

    it('削除したものは取り出せない', async () => {
      const s = create();
      const key = `test/${crypto.randomUUID()}.txt`;
      await s.put(key, body, 'text/plain');
      await s.delete(key);
      expect(await s.get(key)).toBeNull();
    });

    it('ないキーを消しても失敗しない', async () => {
      await create().delete(`missing/${crypto.randomUUID()}.txt`);
    });
  });
}
