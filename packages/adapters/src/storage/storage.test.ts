import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { describeObjectStorage } from './contract.js';
import { MemoryObjectStorage } from './memory.js';
import { S3ObjectStorage } from './s3.js';

describeObjectStorage('memory', () => new MemoryObjectStorage());

// S3_TEST_ENDPOINT が設定されている場合だけ、実際のストレージ（docker compose の VersityGW など）で検証する
const endpoint = process.env.S3_TEST_ENDPOINT;
if (endpoint) {
  const region = process.env.S3_REGION ?? 'us-east-1';
  const credentials = {
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? 'knowledge',
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? 'knowledge-secret',
  };
  const Bucket = process.env.S3_BUCKET ?? 'knowledge';
  const s3 = (bucket = Bucket) =>
    new S3ObjectStorage({ endpoint, region, bucket, forcePathStyle: true, ...credentials });
  describeObjectStorage('s3', () => s3());

  it('バケットがなければ、get はファイルがないとみなさずに失敗する', async () => {
    await expect(s3('no-such-bucket').get('k')).rejects.toThrow();
  });

  // 上の共通テストと同じ鍵で確かめるので、許しすぎても、足りなくても落ちる
  const client = new S3Client({ endpoint, region, credentials, forcePathStyle: true });
  it.each([
    ['ファイルを一覧する', () => client.send(new ListObjectsV2Command({ Bucket }))],
    ['バケットを作る', () => client.send(new CreateBucketCommand({ Bucket: 'another' }))],
    ['バケットを消す', () => client.send(new DeleteBucketCommand({ Bucket }))],
  ])('API とジョブ処理の鍵では、%sことができない', async (_, send) => {
    await expect(send()).rejects.toMatchObject({ name: 'AccessDenied' });
  });
} else {
  describe('ObjectStorage: s3', () => {
    it.skip('S3_TEST_ENDPOINT が未設定のためスキップ', () => {});
  });
}

it('ストレージが要求を受け取ったまま応答しなければ、時間の上限で失敗する', async () => {
  // 受け取った要求にも、送り直した要求にも応答しない
  const silent = createServer(() => {});
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  try {
    const storage = new S3ObjectStorage({
      endpoint: `http://127.0.0.1:${(silent.address() as AddressInfo).port}`,
      region: 'us-east-1',
      bucket: 'knowledge',
      forcePathStyle: true,
      accessKeyId: 'a',
      secretAccessKey: 'b',
      timeoutMs: 1,
    });
    await expect(storage.get('k')).rejects.toMatchObject({ name: 'TimeoutError' });
  } finally {
    silent.closeAllConnections();
    await new Promise((resolve) => silent.close(resolve));
  }
});
