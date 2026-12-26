import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { ByteSpan, ObjectStorage, StoredObject } from '@knowledge/core';
import { type Env, httpUrlFromEnv, requiredFromEnv } from '../env.js';

export interface S3StorageConfig {
  bucket: string;
  region: string;
  /** VersityGW などの S3 互換ストレージの URL。Amazon S3 なら省略 */
  endpoint?: string;
  forcePathStyle?: boolean;
  accessKeyId?: string;
  secretAccessKey?: string;
  /** 1 回の要求で、ストレージが黙ったままでいられる時間の上限（ミリ秒） */
  timeoutMs?: number;
}

/** 省いたときの timeoutMs。SDK の既定は上限なしで、つながったまま黙ると、添付の取得もジョブも終わらない。SDK は 3 回まで試す */
const TIMEOUT_MS = 30_000;

/**
 * 環境変数（S3_BUCKET・S3_REGION・S3_ENDPOINT・S3_FORCE_PATH_STYLE・S3_ACCESS_KEY_ID・S3_SECRET_ACCESS_KEY）の設定。
 * API とジョブ処理が同じ読み方をする。Amazon S3 なら S3_ENDPOINT と鍵を空にして、実行環境の資格情報（IAM ロールなど）を使う。
 * 許すのは、オブジェクトの GetObject・PutObject・DeleteObject だけでよい（VersityGW では deploy/create-bucket.sh が用意する）。
 * Amazon S3 では、バケットの ListBucket も許す。ないと、ないファイルを読んだときに 404 でなく 403 が返り、障害とみなす
 */
export function s3ConfigFromEnv(env: Env): S3StorageConfig {
  return {
    bucket: requiredFromEnv(env, 'S3_BUCKET'),
    region: requiredFromEnv(env, 'S3_REGION'),
    endpoint: env.S3_ENDPOINT ? httpUrlFromEnv(env, 'S3_ENDPOINT') : undefined,
    forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
    accessKeyId: env.S3_ACCESS_KEY_ID || undefined,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY || undefined,
  };
}

/**
 * S3 の標準的な操作だけを使う実装。
 * オンプレの S3 互換ストレージ（VersityGW）と Amazon S3 を、設定だけで切り替える。
 */
export class S3ObjectStorage implements ObjectStorage {
  private readonly client: S3Client;

  constructor(private readonly config: S3StorageConfig) {
    const timeoutMs = config.timeoutMs ?? TIMEOUT_MS;
    this.client = new S3Client({
      region: config.region,
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
      forcePathStyle: config.forcePathStyle ?? false,
      requestHandler: { connectionTimeout: timeoutMs, socketTimeout: timeoutMs },
      ...(config.accessKeyId && config.secretAccessKey
        ? {
            credentials: {
              accessKeyId: config.accessKeyId,
              secretAccessKey: config.secretAccessKey,
            },
          }
        : {}),
    });
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
    return { key, size: body.byteLength, contentType };
  }

  async get(key: string, span?: ByteSpan) {
    try {
      const res = await this.client.send(
        new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          ...(span ? { Range: `bytes=${span.start}-${span.end}` } : {}),
        }),
      );
      if (!res.Body) return null;
      return {
        body: await res.Body.transformToByteArray(),
        contentType: res.ContentType ?? 'application/octet-stream',
      };
    } catch (e) {
      if (e instanceof NoSuchKey) return null;
      throw e;
    }
  }

  async head(key: string): Promise<StoredObject | null> {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      return {
        key,
        size: res.ContentLength ?? 0,
        contentType: res.ContentType ?? 'application/octet-stream',
      };
    } catch (e) {
      if (e instanceof NotFound || e instanceof NoSuchKey) return null;
      throw e;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
  }
}
