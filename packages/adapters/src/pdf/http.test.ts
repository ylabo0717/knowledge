import { once } from 'node:events';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import {
  type ContentReader,
  type ContentReading,
  FileServerUnreachableError,
} from '@knowledge/core';
import { afterEach, describe, expect, it } from 'vitest';
import { ManualTimers } from '../testing/manual-timers.js';
import { retryingAtOnce, stoppedServer } from '../testing/stopped-server.js';
import { describeContentReader, describeImageShrinker } from './contract.js';
import { contentReaderFromEnv, HttpContentReader, READER_TIMEOUT_MS } from './http.js';
import { WorkerContentReader } from './pdf.js';
import { createReaderServer, SHRINK_WIDTH_HEADER } from './reader-server.js';

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const utf8 = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const throughServer = async () =>
  new HttpContentReader(
    await listen(
      createReaderServer(new WorkerContentReader(), (error) => {
        throw error;
      }),
    ),
  );
describeContentReader('別のコンテナのサーバー', throughServer);
describeImageShrinker('別のコンテナのサーバー', throughServer);

describe('createReaderServer', () => {
  /** reader で読むサーバーにつなぐ。サーバーに残った失敗は errors に入る */
  const connect = async ({ read, shrink }: Partial<WorkerContentReader>) => {
    const unused = async () => {
      throw new Error('使わない');
    };
    const reader = { read: read ?? unused, shrink: shrink ?? unused };
    const errors: unknown[] = [];
    const server = createReaderServer(reader, (error) => errors.push(error));
    const url = await listen(server);
    return { server, url, errors, client: new HttpContentReader(url) };
  };

  it('1 度に 1 件だけ読み、待っていたファイルは、前のファイルが終わってから読む', async () => {
    const started: string[] = [];
    const finish: ((reading: ContentReading | null) => void)[] = [];
    const waiters: (() => void)[] = [];
    const { server, url, client } = await connect({
      read: (bytes) =>
        new Promise((resolve) => {
          started.push(decode(bytes));
          finish.push(resolve);
          for (const wake of waiters.splice(0)) wake();
        }),
    });
    const next = async (count: number) => {
      while (started.length < count) await new Promise<void>((resolve) => waiters.push(resolve));
    };
    const first = client.read(utf8('1'), 'text/plain');
    await next(1);
    const arrived = once(server, 'request');
    const second = new HttpContentReader(url).read(utf8('2'), 'text/plain');
    await arrived;
    // 2 件目が届いたあとの要求に答えが返るまで待っても、2 件目はまだ始まらない
    expect((await fetch(url)).status).toBe(400);
    expect(started).toEqual(['1']);
    finish[0]?.(null);
    expect(await first).toBeNull();
    await next(2);
    finish[1]?.({ text: '二', pdf: null });
    expect(await second).toEqual({ text: '二', pdf: null });
  });

  it('読む仕組みの失敗は記録して、送った側でも失敗にし、次のファイルは読む', async () => {
    const { client, errors } = await connect({
      read: async (bytes) => {
        if (decode(bytes) === '起動できない') throw new Error('起動できない');
        return { text: '読めた', pdf: null };
      },
    });
    await expect(client.read(utf8('起動できない'), 'text/plain')).rejects.toThrow('500 を返した');
    expect(errors).toEqual([new Error('起動できない')]);
    expect(await client.read(utf8('次'), 'text/plain')).toEqual({ text: '読めた', pdf: null });
  });

  it('記録する上限より後ろの文字は送らない', async () => {
    const { client } = await connect({
      read: async () => ({ text: 'あ'.repeat(2_000_001), pdf: null }),
    });
    const reading = await client.read(utf8('長い'), 'text/plain');
    expect(reading).toEqual({ text: 'あ'.repeat(2_000_000), pdf: null });
  });

  it('読まない種類と、送る以外の要求は断る', async () => {
    const { url } = await connect({ read: async () => null });
    expect((await fetch(url)).status).toBe(400);
    // 写真には幅が要る。動く画像は小さくしない
    const refused: Record<string, string>[] = [
      { 'content-type': 'image/png' },
      { 'content-type': 'image/png', [SHRINK_WIDTH_HEADER]: '0' },
      { 'content-type': 'image/png', [SHRINK_WIDTH_HEADER]: '1.5' },
      { 'content-type': 'image/gif', [SHRINK_WIDTH_HEADER]: '1600' },
    ];
    for (const headers of refused) {
      expect((await fetch(url, { method: 'POST', headers, body: 'x' })).status).toBe(400);
    }
  });
});

describe('HttpContentReader', () => {
  /** listener で答える、乗っ取られているかもしれないサーバーにつなぐ */
  const connect = async (listener: RequestListener, timers?: ManualTimers) =>
    new HttpContentReader(await listen(createServer(listener)), timers);
  const read = (reader: ContentReader) => reader.read(utf8('社外秘の手順'), 'text/plain');
  const cover = { base64: 'UklGRg==', width: 480, height: 270 };

  it('読んでいる途中で接続が切れたら、読めないファイルとは分けて、途中で切れたと返す', async () => {
    const dropped = await connect((request) => request.socket.destroy());
    expect(await read(dropped)).toBe('interrupted');
    const half = await connect((request, response) => {
      response
        .writeHead(200, { 'content-length': '100' })
        .write('{', () => request.socket.destroy());
    });
    expect(await read(half)).toBe('interrupted');
  });

  it('1 件ずつ送り、読んでいるファイルでサーバーが落ちても、待っていたファイルは途中で切れたことにしない', async () => {
    const received: string[] = [];
    const reader = await connect(async (request, response) => {
      const text = decode(await buffer(request));
      received.push(text);
      // サーバーが落ちると、開いている接続はすべて切れる
      if (text === '落とす') servers.at(-1)?.closeAllConnections();
      else response.end('{"text":"読めた","pdf":null}');
    });
    const results = ['落とす', '次'].map((text) => reader.read(utf8(text), 'text/plain'));
    expect(await Promise.all(results)).toEqual(['interrupted', { text: '読めた', pdf: null }]);
    expect(received).toEqual(['落とす', '次']);
  });

  it('時間の上限までに返らなければ、待つのをやめて、途中で切れたと返す', async () => {
    const timers = new ManualTimers();
    const result = read(await connect(() => {}, timers));
    await timers.armed();
    timers.advance(READER_TIMEOUT_MS);
    expect(await result).toBe('interrupted');
  });

  it('サーバーにつながらないままなら、ファイルのせいにせず失敗にする', async () => {
    const reader = new HttpContentReader((await stoppedServer()).url, retryingAtOnce());
    await expect(read(reader)).rejects.toBeInstanceOf(FileServerUnreachableError);
  });

  it('前のファイルで落ちたサーバーが起動し直すのを待って読む', async () => {
    const { url, start } = await stoppedServer((_, response) =>
      response.end('{"text":"読めた","pdf":null}'),
    );
    const reader = new HttpContentReader(url, retryingAtOnce(start));
    expect(await read(reader)).toEqual({ text: '読めた', pdf: null });
  });

  it('ほかの状態は失敗にし、文に応答の本文を入れない', async () => {
    const reader = await connect((_, response) => response.writeHead(503).end('社外秘の手順'));
    await expect(read(reader)).rejects.toThrow(
      new Error('添付ファイルを読むサーバーが 503 を返した'),
    );
  });

  it('転送には従わない', async () => {
    const reader = await connect((_, response) =>
      response.writeHead(307, { location: 'http://127.0.0.1:9/' }).end(),
    );
    await expect(read(reader)).rejects.toThrow('fetch failed');
  });

  it('大きすぎる応答は、受け取るのをやめる', async () => {
    const reader = await connect((_, response) =>
      response.end(JSON.stringify({ text: 'a'.repeat(33 * 1024 ** 2), pdf: null })),
    );
    expect(await read(reader)).toBe('interrupted');
  });

  it.each([
    '',
    'null',
    '[]',
    '{"text":1,"pdf":null}',
    '{"text":"a"}',
    '{"text":"a","pdf":{}}',
    JSON.stringify({ text: 'a', pdf: { pageCount: 0, cover } }),
    JSON.stringify({ text: 'a', pdf: { pageCount: 2 ** 31, cover } }),
    JSON.stringify({ text: 'a', pdf: { pageCount: 1, cover: { ...cover, width: '480' } } }),
    JSON.stringify({ text: 'a', pdf: { pageCount: 1, cover: { ...cover, height: 1.5 } } }),
    JSON.stringify({ text: 'a', pdf: { pageCount: 1, cover: { ...cover, base64: null } } }),
  ])('決めた形でない応答（%s）は使わない', async (body) => {
    expect(await read(await connect((_, response) => response.end(body)))).toBe('interrupted');
  });

  it.each([
    '',
    'null',
    '[]',
    JSON.stringify({ ...cover, width: 0 }),
    JSON.stringify({ ...cover, base64: 1 }),
  ])('小さくした写真が決めた形でない応答（%s）も使わない', async (body) => {
    const shrinker = await connect((_, response) => response.end(body));
    expect(await shrinker.shrink(utf8('写真'), 'image/jpeg', 1600)).toBe('interrupted');
  });
});

describe('contentReaderFromEnv', () => {
  it('CONTENT_READER_URL があれば別のサーバーに、なければこのプロセスの中で読ませる', () => {
    expect(contentReaderFromEnv({ CONTENT_READER_URL: 'http://reader:3000' })).toBeInstanceOf(
      HttpContentReader,
    );
    expect(contentReaderFromEnv({ CONTENT_READER_URL: ' ' })).toBeInstanceOf(WorkerContentReader);
    expect(() => contentReaderFromEnv({ CONTENT_READER_URL: 'reader:3000' })).toThrow(
      'CONTENT_READER_URL',
    );
  });
});
