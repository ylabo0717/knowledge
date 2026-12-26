import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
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

  // 起動のたびに走る用意（deploy/create-bucket.sh）。ほかのテストと鍵を取り合わないよう、別のアカウントとバケットで確かめる
  it('用意し直すと、前の版の持ち主から管理者へ移して鍵を替え、そろっていれば持ち主には触らない', async () => {
    const admin = {
      AWS_ACCESS_KEY_ID: process.env.S3_ADMIN_ACCESS_KEY_ID ?? 'storage-admin',
      AWS_SECRET_ACCESS_KEY: process.env.S3_ADMIN_SECRET_ACCESS_KEY ?? 'storage-admin-secret',
    };
    const name = 'provisioning-test';
    // 呼んだ API を、sh -x が標準エラーに出すコマンドで見る
    const provision = async (secret: string) => {
      const script = fileURLToPath(new URL('../../../../deploy/create-bucket.sh', import.meta.url));
      const { stderr } = await promisify(execFile)('sh', ['-x', script], {
        env: {
          ...process.env,
          ...admin,
          S3_ENDPOINT: endpoint,
          S3_ACCESS_KEY_ID: name,
          S3_SECRET_ACCESS_KEY: secret,
          S3_BUCKET: name,
        },
      });
      return stderr;
    };
    const storage = (secretAccessKey: string) =>
      new S3ObjectStorage({
        endpoint,
        region,
        bucket: name,
        forcePathStyle: true,
        accessKeyId: name,
        secretAccessKey,
      });
    const put = (secret: string) =>
      storage(secret).put('k', new TextEncoder().encode('x'), 'text/plain');

    await provision('first-secret');
    // 管理者の鍵を分ける前の版では、API とジョブ処理のアカウントがバケットの持ち主だった
    await promisify(execFile)('curl', [
      '--silent',
      '--fail',
      '--request',
      'PATCH',
      '--aws-sigv4',
      `aws:amz:${region}:s3`,
      '--user',
      `${admin.AWS_ACCESS_KEY_ID}:${admin.AWS_SECRET_ACCESS_KEY}`,
      `${endpoint}/change-bucket-owner?bucket=${name}&owner=${name}`,
    ]);

    expect(await provision('second-secret')).toContain('change-bucket-owner');
    await put('second-secret');
    await expect(put('first-secret')).rejects.toThrow();
    const owner = new S3Client({
      endpoint,
      region,
      credentials: { accessKeyId: name, secretAccessKey: 'second-secret' },
      forcePathStyle: true,
    });
    await expect(owner.send(new DeleteBucketCommand({ Bucket: name }))).rejects.toMatchObject({
      name: 'AccessDenied',
    });

    // 持ち主を移すと権限が消える。毎回移すと、そのたびに動いている API とジョブ処理が締め出される
    expect(await provision('second-secret')).not.toContain('change-bucket-owner');
    await put('second-secret');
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
