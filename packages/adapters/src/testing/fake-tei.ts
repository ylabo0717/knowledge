import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fakeEmbedding } from './fake-embedder.js';

/** 偽物の TEI が受け取った /embed の要求の本文 */
export interface FakeTeiRequest {
  inputs: string[];
  normalize?: boolean;
  truncate?: boolean;
}

/** 偽物の TEI の返し方。location は転送先。hang なら応答を返さない（テストが止めるまで待たせる） */
export type FakeTeiReply = { status: number; body: unknown; location?: string } | 'hang';

/** 1 回の要求で受け付ける入力の数。TEI の --max-client-batch-size の既定と同じ */
export const FAKE_TEI_MAX_BATCH = 32;

/**
 * TEI（text-embeddings-inference）の POST /embed と GET /info をまねる HTTP サーバー。既定では fakeEmbedding で埋め込み、
 * TEI と同じく 1 回に FAKE_TEI_MAX_BATCH 件を超える入力は 413 で断る。reply を差し替えると、失敗や壊れた応答を返せる。
 * TEI の実装の共通テストと、本物のアプリでの動作の確認（verify-knowledge の scripts/fake-tei.mts）に使う
 */
export class FakeTei {
  readonly requests: FakeTeiRequest[] = [];
  reply: (request: FakeTeiRequest) => FakeTeiReply;
  /** GET /info の応答。null なら 404 */
  info: { model_id: string; model_sha: string | null } | null = null;
  /** GET /info を転送する先。null なら転送しない */
  infoLocation: string | null = null;

  private constructor(
    private readonly server: Server,
    readonly dimensions: number,
  ) {
    this.reply = (request) =>
      request.inputs.length > FAKE_TEI_MAX_BATCH
        ? { status: 413, body: { error: 'batch size too large', error_type: 'Validation' } }
        : { status: 200, body: request.inputs.map((input) => fakeEmbedding(input, dimensions)) };
  }

  /** 127.0.0.1 の port（0 なら空いているもの）で待ち受ける */
  static async start({ port = 0, dimensions = 512 } = {}): Promise<FakeTei> {
    const server = createServer();
    const tei = new FakeTei(server, dimensions);
    server.on('request', async (req, res) => {
      if (req.method === 'GET' && req.url === '/info' && tei.infoLocation !== null) {
        res.writeHead(307, { location: tei.infoLocation }).end();
        return;
      }
      if (req.method === 'GET' && req.url === '/info' && tei.info !== null) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(tei.info));
        return;
      }
      if (req.method !== 'POST' || req.url !== '/embed') {
        res.writeHead(404).end();
        return;
      }
      const request = JSON.parse(await bodyOf(req)) as FakeTeiRequest;
      tei.requests.push(request);
      const reply = tei.reply(request);
      if (reply === 'hang') return;
      res.writeHead(reply.status, {
        'content-type': 'application/json',
        ...(reply.location !== undefined && { location: reply.location }),
      });
      res.end(JSON.stringify(reply.body));
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    return tei;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** 待たせている応答も切って止める */
  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
