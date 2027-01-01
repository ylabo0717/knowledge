import { type ChildProcess, spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * Claude Desktop が起動する中継（public/claude-desktop/server.mjs）を、Claude Desktop と同じように別のプログラムとして動かす。
 * 本物の /mcp との突き合わせは apps/api/src/mcp.test.ts にある。ここでは、うまくいかないときに何が返るかを確かめる
 */
const script = `${import.meta.dirname}/../public/claude-desktop/server.mjs`;
const token = 'kn_secret-value';
/** だれも待ち受けていない接続先。空いたポートとして OS が割り当てることのない、1024 より小さい番号を使う */
const nowhere = 'http://127.0.0.1:2/mcp';

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

type Handler = (request: IncomingMessage, response: ServerResponse, body: string) => void;

/** knowledge の代わりに、決めた答えを返すサーバー */
async function serve(handler: Handler) {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    handler(request, response, body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` };
}

function start(url: string, secret = token, locale = 'ja') {
  const child: ChildProcess = spawn(process.execPath, [script], {
    env: {
      NODE_ENV: 'production',
      KNOWLEDGE_MCP_URL: url,
      KNOWLEDGE_TOKEN: secret,
      KNOWLEDGE_LOCALE: locale,
    },
  });
  closers.push(() => child.kill());
  let errors = '';
  child.stderr?.on('data', (chunk) => {
    errors += chunk;
  });
  const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
  const lines = createInterface({ input: child.stdout as NodeJS.ReadableStream })[
    Symbol.asyncIterator
  ]();
  return {
    send: (message: unknown) =>
      child.stdin?.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`),
    /** 次に標準出力へ出た 1 行 */
    next: async () => JSON.parse((await lines.next()).value ?? ''),
    end: () => child.stdin?.end(),
    /** 標準入力を閉じ、終わるまでに出た残りの行 */
    rest: async () => {
      child.stdin?.end();
      const rest: unknown[] = [];
      for (let line = await lines.next(); !line.done; line = await lines.next()) {
        rest.push(JSON.parse(line.value));
      }
      return rest;
    },
    exited: async () => ({ code: await exited, errors }),
  };
}

const json = (response: ServerResponse, body: unknown, status = 200) =>
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
const call = (id: number) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name: 'get_me', arguments: {} },
});

describe('Claude Desktop からの中継', () => {
  it('トークンをヘッダーで渡し、initialize で決まった仕様の版をそのあとの要求に付ける', async () => {
    const seen: [string | undefined, unknown, unknown][] = [];
    const { url } = await serve(({ headers }, response, body) => {
      const { id, method } = JSON.parse(body);
      seen.push([headers.authorization, method, headers['mcp-protocol-version']]);
      if (id === undefined) return response.writeHead(202).end();
      json(response, { jsonrpc: '2.0', id, result: { protocolVersion: '2025-11-25' } });
    });
    const relay = start(url);
    relay.send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} });
    await relay.next();
    relay.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    relay.send(call(1));
    // 返事を求めない知らせには何も返らず、次の要求の返事が届く
    expect(await relay.next()).toMatchObject({ id: 1 });
    expect(seen).toHaveLength(3);
    expect(seen).toContainEqual([`Bearer ${token}`, 'initialize', undefined]);
    expect(seen).toContainEqual([`Bearer ${token}`, 'notifications/initialized', '2025-11-25']);
    expect(seen).toContainEqual([`Bearer ${token}`, 'tools/call', '2025-11-25']);
  });

  it('少しずつ届く返事（SSE）を、途中の知らせも含めて 1 行ずつ渡す', async () => {
    const { url } = await serve((_, response) => {
      const progress = {
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: { progress: 1 },
      };
      const text = `event: message\ndata: ${JSON.stringify(progress)}\n\n: 空の行\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { text: '日本語\n改行' } })}\n\n`;
      const bytes = Buffer.from(text);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      // 文字の途中で切れても、つなげて読む
      const middle = bytes.indexOf('日') + 1;
      response.write(bytes.subarray(0, middle), () => response.end(bytes.subarray(middle)));
    });
    const relay = start(url);
    relay.send(call(1));
    expect(await relay.next()).toMatchObject({ method: 'notifications/progress' });
    expect(await relay.next()).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { text: '日本語\n改行' },
    });
  });

  it('つながらないときと、トークンが使えないときを、違う理由で伝える', async () => {
    const offline = start(nowhere);
    offline.send(call(1));
    const unreachable = (await offline.next()).error.message;
    expect(unreachable).toContain('つながりませんでした（ECONNREFUSED）');
    expect(unreachable).toContain('トークンではなく、ネットワークの問題です');

    const { url } = await serve((_, response) => json(response, { code: 'UNAUTHORIZED' }, 401));
    const expired = start(url);
    expired.send(call(1));
    const unauthorized = (await expired.next()).error.message;
    expect(unauthorized).toContain('トークンが無効か、期限が切れています');
    expect(unreachable + unauthorized).not.toContain(token);

    const english = start(nowhere, token, 'en');
    english.send(call(1));
    expect((await english.next()).error.message).toContain("Couldn't reach knowledge");
  });

  it.each<[string, Handler, string]>([
    ['要求が多すぎる', (_, response) => json(response, {}, 429), '少し待ってから'],
    ['knowledge が落ちている', (_, response) => response.writeHead(502).end(), 'HTTP 502'],
    [
      '画面のアドレスを入れた',
      (_, response) => response.writeHead(200, { 'content-type': 'text/html' }).end('<html>'),
      '返事がありませんでした',
    ],
    [
      // 送った要求は、もう処理されているかもしれない
      '要求を受け取ったあと、返事の前に切れた',
      (request) => request.socket.destroy(),
      '変更は済んでいるかもしれません',
    ],
    [
      '返事の途中で切れた',
      (_, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: {"jsonrpc"', () => response.destroy());
      },
      '変更は済んでいるかもしれません',
    ],
  ])('%sときは、要求のエラーとして理由を返し、次の要求も受ける', async (_, handler, reason) => {
    const { url } = await serve(handler);
    const relay = start(url);
    for (const id of [1, 2]) {
      relay.send(call(id));
      const reply = await relay.next();
      expect(reply.id).toBe(id);
      expect(reply.error.message).toContain(reason);
    }
  });

  it('状態・本文の形・要求か知らせかのどの組み合わせでも、要求には返事を 1 つだけ返し、知らせには返さない', async () => {
    type Params = { status: number; form: keyof typeof forms };
    const result = (id: unknown) => JSON.stringify({ jsonrpc: '2.0', id, result: {} });
    const error = (id: unknown) =>
      JSON.stringify({ jsonrpc: '2.0', id, error: { code: 1, message: 'knowledge の理由' } });
    const forms = {
      結果: ['application/json', result],
      エラー: ['application/json', error],
      少しずつ届く結果: ['text/event-stream', (id: unknown) => `data: ${result(id)}\n\n`],
      'JSON-RPC でない JSON': ['application/json', () => '{"code":"X"}'],
      画面: ['text/html', () => '<html>'],
      空: ['text/plain', () => ''],
    } as const;
    const { url } = await serve((_, response, body) => {
      const { id, params }: { id: unknown; params: Params } = JSON.parse(body);
      const [type, text] = forms[params.form];
      response.writeHead(params.status, { 'content-type': type }).end(text(id));
    });
    const relay = start(url);
    const reasons: Record<number, string> = {
      200: '返事がありませんでした',
      401: 'トークンが無効',
      429: '要求が多すぎます',
    };
    let id = 0;
    for (const status of [200, 307, 400, 401, 403, 404, 429, 500, 503]) {
      for (const form of Object.keys(forms) as Params['form'][]) {
        const label = `${status}・${form}`;
        // 余計な返事が出れば、次の要求の返事の ID がずれる
        if (!/結果|エラー/.test(form)) {
          relay.send({ jsonrpc: '2.0', method: 'notifications/x', params: { status, form } });
        }
        id += 1;
        relay.send({ jsonrpc: '2.0', id, method: 'x', params: { status, form } });
        const reply = await relay.next();
        expect(reply.id, label).toBe(id);
        if (form.includes('結果')) expect(reply.result, label).toEqual({});
        else {
          expect(reply.error.message, label).toContain(
            form === 'エラー' ? 'knowledge の理由' : (reasons[status] ?? `HTTP ${status}`),
          );
        }
      }
    }
    expect(await relay.rest()).toEqual([]);
  });

  it('断られた理由が JSON-RPC のエラーなら、そのまま渡す', async () => {
    const error = { jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found' } };
    const { url } = await serve((_, response) => json(response, error, 400));
    const relay = start(url);
    relay.send(call(1));
    expect(await relay.next()).toEqual(error);
  });

  it('返事を渡したあとに接続が切れても、同じ要求のエラーを足さない', async () => {
    let cut = () => {};
    const { url } = await serve((_, response, body) => {
      const { id } = JSON.parse(body);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id, result: {} })}\n\n`);
      cut = () => response.destroy();
    });
    const relay = start(url);
    relay.send(call(1));
    expect(await relay.next()).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    cut();
    expect(await relay.rest()).toEqual([]);
  });

  it('ほかの所へ送り直すよう言われても、送り直さない', async () => {
    let visited = false;
    const other = await serve((_, response) => {
      visited = true;
      response.end();
    });
    const { url } = await serve((_, response) =>
      response.writeHead(307, { location: other.url }).end(),
    );
    const relay = start(url);
    relay.send(call(1));
    expect((await relay.next()).error.message).toContain('HTTP 307');
    expect(visited).toBe(false);
  });

  it('答えを待つ間に次の要求を送れる。取り消した要求は接続を切り、返事をしない', async () => {
    let closed: () => void;
    const aborted = new Promise<void>((resolve) => {
      closed = resolve;
    });
    let arrived: () => void;
    const waiting = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const { url } = await serve((_, response, body) => {
      const { id } = JSON.parse(body);
      if (id === undefined) return response.writeHead(202).end();
      if (id !== 1) return json(response, { jsonrpc: '2.0', id, result: {} });
      response.on('close', () => closed());
      arrived();
    });
    const relay = start(url);
    relay.send(call(1));
    await waiting;
    relay.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } });
    await aborted;
    relay.send(call(2));
    expect(await relay.next()).toMatchObject({ id: 2 });
  });

  it('JSON でない行や、メッセージでない値の行があっても止まらない', async () => {
    const { url } = await serve((_, response, body) =>
      json(response, { jsonrpc: '2.0', id: JSON.parse(body).id, result: {} }),
    );
    const relay = start(url);
    relay.send('{');
    expect(await relay.next()).toMatchObject({ id: null, error: { code: -32700 } });
    for (const line of ['null', '1', '"x"']) {
      relay.send(line);
      expect(await relay.next()).toMatchObject({ id: null, error: { code: -32600 } });
    }
    relay.send('');
    relay.send(call(2));
    expect(await relay.next()).toMatchObject({ id: 2, result: {} });
  });

  it('標準入力が閉じたら、待っている返事を出してから終わる', async () => {
    const { url } = await serve((_, response) =>
      json(response, { jsonrpc: '2.0', id: 1, result: {} }),
    );
    const relay = start(url);
    relay.send(call(1));
    relay.end();
    expect(await relay.next()).toMatchObject({ id: 1 });
    expect((await relay.exited()).code).toBe(0);
  });

  it.each([
    ['暗号化しない URL', 'http://knowledge.example.com/mcp', token, 'https://'],
    ['URL でない文字', 'knowledge', token, 'https://'],
    ['空のトークン', 'https://knowledge.example.com/mcp', '', 'トークンを入力してください'],
    // そのまま送ろうとすると、fetch の例外の文にトークンが載る
    [
      '途中で改行したトークン',
      'https://knowledge.example.com/mcp',
      `${token}\nab`,
      'トークンを入力',
    ],
    [
      '画面の例のままのトークン',
      'https://knowledge.example.com/mcp',
      '<トークン>',
      'トークンを入力',
    ],
  ])('設定が%sなら、理由をログに書いて始めない', async (_, url, secret, reason) => {
    const { code, errors } = await start(url, secret).exited();
    expect(code).toBe(1);
    expect(errors).toContain(reason);
    expect(errors).not.toContain(token);
  });
});
