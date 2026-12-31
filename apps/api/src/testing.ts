import type { z } from 'zod';

/**
 * テストで「公開する」を送るときの本文。公開する人は、見ていた下書きの公開範囲と公開中の版の番号（指定した人だけのノートなら、指定した人も）を必ず添えるので、
 * 送る直前の下書きを読んでその値を入れる。
 * 下書きを読めない人（持ち主でない・ゴミ箱）の要求は、入力の検証を通して権限の扱いを確かめられるよう、既定の値を入れる
 */
export async function seenTarget(
  app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> },
  id: string,
  headers: Record<string, string>,
): Promise<string> {
  const res = await app.request(`/api/v1/notes/${id}/draft`, { headers });
  const draft = res.ok
    ? ((await res.json()) as {
        visibility: string;
        publishedRevision: number | null;
        readers: { handle: string }[];
      })
    : { visibility: 'public', publishedRevision: null, readers: [] };
  return JSON.stringify({
    visibility: draft.visibility,
    publishedRevision: draft.publishedRevision,
    readers: draft.readers.map(({ handle }) => handle),
  });
}

/**
 * 圧縮していない ZIP を読み、名前ごとの中身（UTF-8）と日時（時差のない「年-月-日T時:分:秒」）を、入っている順に返す。
 * 末尾の目次（セントラルディレクトリー）からたどるので、途中で切れた ZIP は読めずに例外になる
 */
export function readZip(bytes: ArrayBuffer): Map<string, { text: string; modified: string }> {
  const zip = Buffer.from(bytes);
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('ZIP の終わりの印がない');
  const files = new Map<string, { text: string; modified: string }>();
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const [time, date] = [zip.readUInt16LE(at + 12), zip.readUInt16LE(at + 14)];
    const two = (value: number) => String(value).padStart(2, '0');
    const day = `${1980 + (date >> 9)}-${two((date >> 5) & 15)}-${two(date & 31)}`;
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    files.set(name, {
      text: zip.toString('utf8', start, start + zip.readUInt32LE(at + 20)),
      modified: `${day}T${two(time >> 11)}:${two((time >> 5) & 63)}:${two((time & 31) * 2)}`,
    });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

export type JsonSchema = Exclude<Parameters<typeof z.fromJSONSchema>[0], boolean>;

/** GET /openapi.json に載る 1 つの操作 */
export interface Operation {
  parameters?: {
    name: string;
    in: 'path' | 'query' | 'header';
    required?: boolean;
    schema: JsonSchema;
  }[];
  requestBody?: { content: Record<string, { schema: JsonSchema }> };
  security: Record<string, string[]>[];
  responses: Record<
    string,
    {
      description?: string;
      headers?: Record<string, unknown>;
      content?: Record<string, { schema: JsonSchema }>;
    }
  >;
}

export interface Endpoint {
  /** 「GET /notes/{id}」の形 */
  name: string;
  method: string;
  path: string;
  operation: Operation;
}

/** 文書に載る操作をすべて数え上げる。テストが操作の一覧を持たず、足した操作も確かめるようにする */
export const endpointsOf = (doc: {
  paths: Record<string, Record<string, Operation>>;
}): Endpoint[] =>
  Object.entries(doc.paths).flatMap(([path, operations]) =>
    Object.entries(operations).map(([key, operation]) => {
      const method = key.toUpperCase();
      return { name: `${method} ${path}`, method, path, operation };
    }),
  );

/** 中身を見て PNG と分かる、いちばん小さい画像 */
export const png = () =>
  new File(
    [
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64',
      ),
    ],
    '図.png',
    { type: 'image/png' },
  );

/** 始まった順の名前の記録。時間ではなく、いくつ目かが始まったことを待つ */
export function startOrder() {
  const names: string[] = [];
  const waiting: { count: number; resolve: () => void }[] = [];
  return {
    names,
    add(name: string) {
      names.push(name);
      for (const { count, resolve } of waiting) if (count <= names.length) resolve();
    },
    /** 合わせて count 個が始まるまで待つ */
    reached: (count: number) =>
      new Promise<void>((resolve) => {
        if (count <= names.length) resolve();
        else waiting.push({ count, resolve });
      }),
  };
}

/** ゴミ箱へ移すテストの前提として、持ち主の確認した下書きと公開版を送る。権限の検査では読めないので初期値を使う。 */
export async function trashDraft(
  app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> },
  id: string,
  headers: Record<string, string>,
) {
  const path = `/api/v1/notes/${id}`;
  const response = await app.request(`${path}/draft`, { headers });
  const draft = response.ok
    ? ((await response.json()) as {
        version: number;
        trashScope: string;
        publishedRevision: number | null;
      })
    : { version: 0, trashScope: '0'.repeat(64), publishedRevision: null };
  return app.request(path, {
    method: 'DELETE',
    headers: {
      ...headers,
      'if-match': `"${draft.version}:${draft.publishedRevision ?? 0}:${draft.trashScope}"`,
    },
  });
}
