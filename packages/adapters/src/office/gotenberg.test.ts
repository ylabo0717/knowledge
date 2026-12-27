import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FileServerUnreachableError } from '@knowledge/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ManualTimers } from '../testing/manual-timers.js';
import { retryingAtOnce, stoppedServer } from '../testing/stopped-server.js';
import {
  GotenbergOfficeConverter,
  OFFICE_CONVERT_TIMEOUT_MS,
  officeConverterUrlFromEnv,
} from './gotenberg.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const bytes = new TextEncoder().encode('社外秘の手順');

/** 偽物の変換のサーバー。受け取った要求を requests に残し、reply の状態と本文を返す（hang なら返さず、drop なら接続を切り、drop-body なら本文の途中で切る） */
let server: Server;
let url: string;
let requests: { path: string; locale: unknown; files: { name: string; bytes: Uint8Array }[] }[];
let reply: { status: number; body: string } | 'hang' | 'drop' | 'drop-body';

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const form = await new Response(Buffer.concat(chunks), {
      headers: { 'content-type': req.headers['content-type'] ?? '' },
    }).formData();
    const files = form.getAll('files').filter((file) => file instanceof File);
    requests.push({
      path: `${req.method} ${req.url}`,
      locale: form.get('locale'),
      files: await Promise.all(
        files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
      ),
    });
    if (reply === 'drop') req.socket.destroy();
    else if (reply === 'drop-body') {
      res.writeHead(200, { 'content-length': '100' }).write('%PDF', () => req.socket.destroy());
    } else if (reply !== 'hang') res.writeHead(reply.status).end(reply.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  requests = [];
  reply = { status: 200, body: '%PDF-1.7' };
});

describe('GotenbergOfficeConverter', () => {
  it('中身を、種類に合う拡張子の名前と日本語の地域の指定で送り、返ってきた PDF を返す', async () => {
    const converter = new GotenbergOfficeConverter(`${url}/`);
    expect(await converter.toPdf(bytes, DOCX)).toEqual({
      kind: 'converted',
      pdf: new TextEncoder().encode('%PDF-1.7'),
    });
    await converter.toPdf(bytes, 'application/vnd.ms-powerpoint');
    const path = 'POST /forms/libreoffice/convert';
    expect(requests).toEqual([
      { path, locale: 'ja-JP', files: [{ name: 'file.docx', bytes }] },
      { path, locale: 'ja-JP', files: [{ name: 'file.ppt', bytes }] },
    ]);
  });

  it('PDF が大きさの上限を超えたら、受け取るのをやめて、変換できないファイルとして返す', async () => {
    const limited = (max: number) => new GotenbergOfficeConverter(url, undefined, max);
    expect(await limited(7).toPdf(bytes, DOCX)).toEqual({ kind: 'unconvertible' });
    expect(await limited(8).toPdf(bytes, DOCX)).toMatchObject({ kind: 'converted' });
  });

  it.each([400, 422, 500])('%i は変換できないファイルとして返す', async (status) => {
    reply = { status, body: 'だめ' };
    expect(await new GotenbergOfficeConverter(url).toPdf(bytes, DOCX)).toEqual({
      kind: 'unconvertible',
    });
  });

  it.each([429, 503])(
    '%i はサーバーの不調として失敗にし、文に応答の本文を入れない',
    async (status) => {
      reply = { status, body: '社外秘の手順' };
      const failed = new GotenbergOfficeConverter(url).toPdf(bytes, DOCX);
      await expect(failed).rejects.toThrow(
        new Error(`Office ファイルの変換のサーバーが ${status} を返した`),
      );
    },
  );

  it.each(['drop', 'drop-body'] as const)(
    '送ったあとに接続が切れたら（%s）、変換できないファイルとは分けて、途中で切れたと返す',
    async (how) => {
      reply = how;
      expect(await new GotenbergOfficeConverter(url).toPdf(bytes, DOCX)).toEqual({
        kind: 'interrupted',
      });
    },
  );

  it('サーバーにつながらないままなら失敗にする', async () => {
    const converter = new GotenbergOfficeConverter((await stoppedServer()).url, retryingAtOnce());
    await expect(converter.toPdf(bytes, DOCX)).rejects.toBeInstanceOf(FileServerUnreachableError);
  });

  it('前のファイルで落ちたサーバーが起動し直すのを待って変換する', async () => {
    const { url: down, start } = await stoppedServer((_, response) => response.end('%PDF'));
    const converter = new GotenbergOfficeConverter(down, retryingAtOnce(start));
    expect(await converter.toPdf(bytes, DOCX)).toMatchObject({ kind: 'converted' });
  });

  it('時間の上限までに返らなければ、要求をやめて、途中で切れたと返す', async () => {
    reply = 'hang';
    const timers = new ManualTimers();
    const result = new GotenbergOfficeConverter(url, timers).toPdf(bytes, DOCX);
    await timers.armed();
    timers.advance(OFFICE_CONVERT_TIMEOUT_MS);
    expect(await result).toEqual({ kind: 'interrupted' });
  });
});

describe('officeConverterUrlFromEnv', () => {
  it('OFFICE_CONVERTER_URL を返し、なければ例外にする', () => {
    expect(officeConverterUrlFromEnv({ OFFICE_CONVERTER_URL: 'http://gotenberg:3000' })).toBe(
      'http://gotenberg:3000',
    );
    expect(() => officeConverterUrlFromEnv({})).toThrow('OFFICE_CONVERTER_URL');
  });
});
