import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { type AddressInfo, createServer as createSocketServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** CLI の代わりが記録したもの。動かすたびに 1 つ増える */
export type Run = {
  args: string[];
  env: Record<string, string>;
  cwd: string;
  input: string;
  /** 依頼ごとの置き場所にあったファイル */
  files: Record<string, string>;
};

/**
 * 利用者の PC の代わり。HOME・一時フォルダー・PATH をテストごとに作る。
 * 本物の CLI は要らない。CLI の代わりは、受けたものを記録し、決めた出力を書いて終わる
 */
export function reviewerPc() {
  const root = mkdtempSync(join(tmpdir(), 'ai-review-test-'));
  const [home, temp, bin] = ['ho me', 'temp', 'bin'].map((name) => {
    mkdirSync(join(root, name));
    return join(root, name);
  }) as [string, string, string];
  const log = join(root, 'runs.jsonl');
  writeFileSync(log, '');
  const env = { HOME: home, TMPDIR: temp, PATH: bin };
  return {
    root,
    temp,
    env,
    runs: () =>
      readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line): Run => JSON.parse(line)),
    /** CLI の代わりを PATH に置く。body では、引数 args と標準入力 input を使える */
    addCli(name: string, body: string) {
      const file = join(bin, name);
      writeFileSync(
        file,
        `#!${process.execPath}
const { appendFileSync, readdirSync, readFileSync, statSync } = require('node:fs');
const { connect } = require('node:net');
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
const input = readFileSync(0, 'utf8');
const files = Object.fromEntries(readdirSync('.', { recursive: true })
  .filter((name) => statSync(name, { throwIfNoEntry: false })?.isFile())
  .map((name) => [name, readFileSync(name, 'utf8')]));
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, env: process.env, cwd: process.cwd(), input, files }) + '\\n');
${body}
`,
      );
      chmodSync(file, 0o755);
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

type Call = { method: string; path: string; authorization: string | undefined; body: unknown };

/** 依頼の原稿を返し、結果を受け取る knowledge の代わり。reply で答えを差し替える。certificate を渡すと HTTPS で動かす */
export async function fakeKnowledge(
  manuscript: unknown,
  reply: (call: Call, response: ServerResponse) => unknown = () => false,
  certificate?: { key: Buffer; cert: Buffer },
) {
  const calls: Call[] = [];
  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const call = {
      method: request.method ?? '',
      path: request.url ?? '',
      authorization: request.headers.authorization,
      body: text ? JSON.parse(text) : null,
    };
    calls.push(call);
    if (reply(call, response) !== false) return;
    const body = call.path.endsWith('/manuscript') ? manuscript : { state: { kind: 'done' } };
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  };
  const server = certificate ? createTlsServer(certificate, answer) : createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `${certificate ? 'https' : 'http'}://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    results: () => calls.filter(({ path }) => path.endsWith('/result')).map(({ body }) => body),
    close: () =>
      new Promise<unknown>((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

/**
 * 答えない CLI と、CLI が動かしたものが、いつ始まっていつ止まったかを知る口。
 * それぞれが接続し、止められるまで切らない。時間では待たない
 */
export async function lifeline(count: number) {
  const sockets: Socket[] = [];
  let started = () => {};
  const all = new Promise<void>((resolve) => {
    started = resolve;
  });
  const server = createSocketServer((socket) => {
    socket.on('error', () => {});
    sockets.push(socket);
    if (sockets.length === count) started();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    /** CLI の代わりに書く中身。自分と、自分が動かしたものの 2 つが接続したまま、答えずに残る */
    body: `connect(${port}, '127.0.0.1');
spawn(process.execPath, ['-e', "require('node:net').connect(${port}, '127.0.0.1')"], { stdio: 'ignore' });`,
    started: all,
    stopped: () =>
      Promise.all(
        sockets.map(
          (socket) =>
            socket.closed || new Promise((resolve) => socket.resume().on('close', resolve)),
        ),
      ),
    close: () => new Promise<unknown>((resolve) => server.close(resolve)),
  };
}
