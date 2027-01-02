import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { createHash, createPublicKey } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiReviewKit } from './ai-review-kit';
import { fakeKnowledge, lifeline, reviewerPc } from './testing/ai-review-world';
import { unzip } from './testing/unzip';

/** 利用者の PC で ZIP を展開して node install.mjs を動かすところから、ブラウザーが連携プログラムを起動するところまでを確かめる */
const origin = 'https://knowledge.example.com';
const closers: (() => unknown)[] = [];
let pc: ReturnType<typeof reviewerPc>;
beforeEach(() => {
  pc = reviewerPc();
  vi.stubGlobal(
    'fetch',
    async (path: string) =>
      new Response(readFileSync(`${import.meta.dirname}/../public${path}`, 'utf8')),
  );
});
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  pc.remove();
});

const home = () => join(pc.env.HOME, '.knowledge-ai-review');
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

/** ZIP を展開したフォルダー。ほかのファイルもあるフォルダーに展開したことにする */
async function unpacked(site = origin, locale = 'ja') {
  const folder = join(pc.root, `ダウン ロード ${locale}`);
  for (const [name, text] of await unzip(await aiReviewKit(site, locale))) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  writeFileSync(join(folder, '関係のないファイル'), '');
  return folder;
}
const run = (folder: string, ...args: string[]) =>
  execFileSync(process.execPath, [join(folder, 'install.mjs'), ...args], {
    env: { ...pc.env, NODE_ENV: 'test' },
    encoding: 'utf8',
  });
/** HOME にあるすべてのファイルの、中身と実行できるか */
const placed = () =>
  Object.fromEntries(
    readdirSync(pc.env.HOME, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map(({ parentPath, name }) => join(parentPath, name))
      .map((path) => [
        path.slice(pc.env.HOME.length + 1),
        [readFileSync(path, 'utf8'), statSync(path).mode % 0o1000],
      ]),
  );

/** ブラウザーの代わりに、登録したものを起動して 1 件頼む */
function connect(message: unknown) {
  const registered = read(
    join(pc.env.HOME, '.config/google-chrome/NativeMessagingHosts/knowledge.ai_review.json'),
  );
  // 画面から起動したブラウザーの PATH には、CLI も Node.js もない
  const host: ChildProcess = spawn(registered.path, [registered.allowed_origins[0]], {
    env: { NODE_ENV: 'test', HOME: pc.env.HOME, TMPDIR: pc.env.TMPDIR, PATH: '/usr/bin:/bin' },
  });
  closers.push(() => host.kill());
  let errors = '';
  let output = Buffer.alloc(0);
  host.stderr?.on('data', (chunk) => {
    errors += chunk;
  });
  host.stdout?.on('data', (chunk) => {
    output = Buffer.concat([output, chunk]);
  });
  const body = Buffer.from(JSON.stringify(message));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(body.length);
  // 文字の途中で切れて届いても、つなげて読む
  const bytes = Buffer.concat([length, body]);
  host.stdin?.write(bytes.subarray(0, 3));
  host.stdin?.write(bytes.subarray(3));
  return {
    leave: () => host.stdin?.end(),
    answer: new Promise((resolve) =>
      host.on('close', () => {
        const size = output.length >= 4 ? output.readUInt32LE(0) : -1;
        resolve({
          answer: output.length === size + 4 ? JSON.parse(output.toString('utf8', 4)) : null,
          errors,
        });
      }),
    ),
  };
}

it('入れると、ブラウザーから起動でき、入れたときの PATH で CLI を見つける', async () => {
  pc.addCli('claude', '');
  run(await unpacked());
  expect(await connect({ protocol: 1, origin, ask: { type: 'agents' } }).answer).toEqual({
    answer: {
      ok: true,
      agents: [
        { agent: 'claude_code', name: 'Claude Code', installed: true },
        { agent: 'codex', name: 'Codex CLI', installed: false },
        { agent: 'copilot', name: 'GitHub Copilot CLI', installed: false },
      ],
    },
    errors: '',
  });
  // 入れていない knowledge からの頼みは断る
  const other = { protocol: 1, origin: 'https://evil.example', ask: { type: 'agents' } };
  expect(await connect(other).answer).toEqual({
    answer: { ok: false, trouble: 'origin_refused' },
    errors: '',
  });
});

it('CLI の設定の置き場所とプロキシーも、入れたときのものを使う。API キーは写さない', async () => {
  const given = { CLAUDE_CONFIG_DIR: '/設定', HTTPS_PROXY: 'http://proxy.example:8080' };
  pc.addCli('claude', '');
  const server = await fakeKnowledge({
    agent: 'claude_code',
    focus: [],
    instruction: null,
    text: '本文',
  });
  closers.push(server.close);
  const folder = await unpacked(server.origin);
  Object.assign(pc.env, given, { ANTHROPIC_API_KEY: 'sk-secret' });
  run(folder);
  const ask = { type: 'review', reviewId: 'r1', secret: 's1' };
  await connect({ protocol: 1, origin: server.origin, ask }).answer;
  expect(pc.runs()[0]?.env).toMatchObject(given);
  expect(JSON.stringify(placed())).not.toContain('sk-secret');
  expect(statSync(join(home(), 'config.json')).mode % 0o1000).toBe(0o600);
});

it('入れたときの NODE_EXTRA_CA_CERTS の認証局を、knowledge との通信でも信用する', async () => {
  const [key, cert] = [join(pc.root, 'key.pem'), join(pc.root, '認証局.pem')];
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
      ...['-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
      ...['-keyout', key, '-out', cert],
    ],
    { stdio: 'ignore' },
  );
  pc.addCli('claude', '');
  const server = await fakeKnowledge(
    { agent: 'claude_code', focus: [], instruction: null, text: '本文' },
    undefined,
    { key: readFileSync(key), cert: readFileSync(cert) },
  );
  closers.push(server.close);
  const folder = await unpacked(server.origin);
  const ask = { type: 'review', reviewId: 'r1', secret: 's1' };
  const review = () => connect({ protocol: 1, origin: server.origin, ask }).answer;
  run(folder);
  expect(await review()).toEqual({ answer: { ok: false, trouble: 'host_failed' }, errors: '' });
  Object.assign(pc.env, { NODE_EXTRA_CA_CERTS: cert });
  run(folder);
  expect(await review()).toEqual({ answer: { ok: true }, errors: '' });
  // ファイルがなくなっても、ほかの証明書のサイトのために動く
  rmSync(cert);
  expect(await review()).toEqual({ answer: { ok: false, trouble: 'host_failed' }, errors: '' });
});

it('レビューの間にブラウザーが終わったら、CLI を止めて、そのことを knowledge に届けて終わる', async () => {
  const line = await lifeline(2);
  closers.push(line.close);
  pc.addCli('claude', line.body);
  const server = await fakeKnowledge({
    agent: 'claude_code',
    focus: [],
    instruction: null,
    text: '本文',
  });
  closers.push(server.close);
  run(await unpacked(server.origin));
  const host = connect({
    protocol: 1,
    origin: server.origin,
    ask: { type: 'review', reviewId: 'r1', secret: 's1' },
  });
  await line.started;
  host.leave();
  await line.stopped();
  expect(await host.answer).toEqual({ answer: { ok: true }, errors: '' });
  expect(server.results()).toEqual([{ kind: 'failed', failure: 'failed' }]);
  expect(readdirSync(pc.temp)).toEqual([]);
});

describe('入れ直しと取り外し', () => {
  it('2 度動かしても、入れたあとのフォルダーから動かしても、同じ結果になる', async () => {
    const folder = await unpacked();
    run(folder);
    const first = placed();
    expect(Object.keys(first).some((path) => path.includes('関係のない'))).toBe(false);
    // 前に入れたものが実行できなくなっていても直る
    chmodSync(join(home(), 'host.sh'), 0o600);
    run(folder);
    expect(placed()).toEqual(first);
    run(home());
    expect(placed()).toEqual(first);
  });

  it('HOME がリンクでも、入れたあとのフォルダーから動かせる', async () => {
    const link = join(pc.root, 'link');
    symlinkSync(pc.env.HOME, link);
    pc.env.HOME = link;
    run(await unpacked());
    run(home());
    expect(await connect({ protocol: 1, origin, ask: { type: 'agents' } }).answer).toMatchObject({
      answer: { ok: true },
    });
  });

  it('別の knowledge の ZIP で動かすと、前の knowledge も使えるまま足す', async () => {
    run(await unpacked());
    run(await unpacked('https://another.example.com', 'en'));
    expect(read(join(home(), 'config.json')).origins).toEqual([
      origin,
      'https://another.example.com',
    ]);
  });

  it('取り外すと、置いたものも登録も残さない。もう一度動かしても失敗しない', async () => {
    const folder = await unpacked();
    run(folder);
    run(home(), '--uninstall');
    expect(placed()).toEqual({});
    run(folder, '--uninstall');
  });
});

describe('拡張の ID', () => {
  const keyOf = () => read(join(home(), 'extension', 'manifest.json')).key;
  const allowed = () =>
    new Set(
      ['google-chrome', 'chromium', 'microsoft-edge'].map((browser) =>
        String(
          read(
            join(pc.env.HOME, `.config/${browser}/NativeMessagingHosts/knowledge.ai_review.json`),
          ).allowed_origins,
        ),
      ),
    );
  /** ブラウザーが鍵から決める ID。公開鍵の SHA-256 の先頭を、0〜f の代わりに a〜p で書いたもの */
  const idOf = (key: string) =>
    createHash('sha256')
      .update(Buffer.from(key, 'base64'))
      .digest('hex')
      .slice(0, 32)
      .replaceAll(/./g, (digit) => 'abcdefghijklmnop'[Number.parseInt(digit, 16)] ?? '');

  it('この PC に入れた拡張だけが、連携プログラムを起動できる', async () => {
    run(await unpacked());
    expect(allowed()).toEqual(new Set([`chrome-extension://${idOf(keyOf())}/`]));
    // 公開鍵として読める
    expect(
      createPublicKey({ key: Buffer.from(keyOf(), 'base64'), format: 'der', type: 'spki' })
        .asymmetricKeyType,
    ).toBe('rsa');
  });

  it('新しい ZIP を入れても ID は変わらず、ブラウザーに追加し直さずに済む', async () => {
    run(await unpacked());
    const [key, before] = [keyOf(), allowed()];
    run(await unpacked('https://another.example.com', 'en'));
    expect([keyOf(), allowed()]).toEqual([key, before]);
  });

  it('ほかの PC に入れた拡張とは、ID が違う', async () => {
    run(await unpacked());
    const key = keyOf();
    run(home(), '--uninstall');
    run(await unpacked());
    expect(keyOf()).not.toBe(key);
  });
});

it.each([
  ['ja', /見つかった AI の CLI: Codex CLI\n/, /なし。Claude Code/],
  ['en', /^AI CLIs found: Codex CLI$/m, /none\. Install Claude Code/],
])('見つけた CLI と拡張の入れ方を、画面の言語（%s）で伝える', async (locale, some, none) => {
  const folder = await unpacked(origin, locale);
  expect(run(folder)).toMatch(none);
  pc.addCli('codex', '');
  const output = run(folder);
  expect(output).toMatch(some);
  expect(output).toContain(join(home(), 'extension'));
  expect(existsSync(join(home(), 'extension', 'manifest.json'))).toBe(true);
  // 英語の画面に日本語を混ぜない
  expect(/[ぁ-ん]/.test(output)).toBe(locale === 'ja');
  expect(read(join(home(), 'extension', 'config.json'))).toEqual({ locale });
});

describe('OS ごとの登録', () => {
  // macOS と Windows では動かしていない。書く場所と中身を、ブラウザーの資料のとおりに固定する
  type Registration = {
    files: { path: string; text: string; mode?: number }[];
    commands: string[][];
    undo: string[][];
  };
  const load = async (): Promise<{
    registration(platform: string, env: object, given: object): Registration;
    homeOf(platform: string, env: object): string;
  }> => {
    const script = '../public/ai-review/browsers.mjs';
    return import(script);
  };
  const key = Buffer.from('鍵').toString('base64');

  it('Windows では、利用者ごとのレジストリーに書き、バッチファイルから Node.js を起動する', async () => {
    const { registration } = await load();
    const env = { LOCALAPPDATA: 'C:\\Users\\山田 100%\\AppData\\Local', SystemRoot: 'C:\\Windows' };
    const home = `${env.LOCALAPPDATA}\\knowledge-ai-review`;
    const { files, commands, undo } = registration('win32', env, {
      node: 'C:\\Users\\山田 100%\\node\\node.exe',
      key,
    });
    expect(files.map(({ path }) => path)).toEqual([`${home}\\host.bat`, `${home}\\host.json`]);
    expect(files[0]?.text).toBe(
      '@echo off\r\nchcp 65001 >nul\r\n"C:\\Users\\山田 100%%\\node\\node.exe" "%~dp0host.mjs"\r\n',
    );
    expect(JSON.parse(files[1]?.text ?? '').path).toBe(`${home}\\host.bat`);
    const places = ['Google\\Chrome', 'Microsoft\\Edge'].map(
      (browser) => `HKCU\\Software\\${browser}\\NativeMessagingHosts\\knowledge.ai_review`,
    );
    const reg = 'C:\\Windows\\System32\\reg.exe';
    expect(commands).toEqual(
      places.map((place) => [
        // 名前だけにすると、ZIP を展開したフォルダーの reg.exe が先に選ばれる
        reg,
        'add',
        place,
        '/ve',
        '/t',
        'REG_SZ',
        '/d',
        `${home}\\host.json`,
        '/f',
      ]),
    );
    expect(undo).toEqual(places.map((place) => [reg, 'delete', place, '/f']));
  });

  it('macOS では、Chrome と Edge の決まった場所に書く', async () => {
    const { registration } = await load();
    const { files, commands } = registration(
      'darwin',
      { HOME: '/Users/a' },
      { node: "/opt/it's/node", key },
    );
    expect(files.map(({ path }) => path)).toEqual([
      '/Users/a/.knowledge-ai-review/host.sh',
      '/Users/a/Library/Application Support/Google/Chrome/NativeMessagingHosts/knowledge.ai_review.json',
      '/Users/a/Library/Application Support/Microsoft Edge/NativeMessagingHosts/knowledge.ai_review.json',
    ]);
    expect(files[0]?.text).toBe(
      "#!/bin/sh\nexec '/opt/it'\\''s/node' '/Users/a/.knowledge-ai-review/host.mjs'\n",
    );
    expect(commands).toEqual([]);
  });
});

describe('Windows の .cmd の中身から、シェルを通さずに動かすものを探す', () => {
  const load = async (): Promise<{
    shimTarget(shim: string, folder: string): { file: string; args: string[] } | null;
  }> => {
    const script = '../public/ai-review/cli.mjs';
    return import(script);
  };
  const npm = (run: string) =>
    `@ECHO off\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & ${run} %*\r\n`;

  it.each([
    [
      'npm が置く .js',
      npm('"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js"'),
      { file: process.execPath, args: ['/npm/node_modules/@openai/codex/bin/codex.js'] },
    ],
    [
      'npm が置く .exe',
      '@ECHO off\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n',
      { file: '/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe', args: [] },
    ],
    [
      'pnpm が置く .js',
      '@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\global\\5\\copilot\\index.js" %*\r\n) ELSE (\r\n  node  "%~dp0\\global\\5\\copilot\\index.js" %*\r\n)\r\n',
      { file: process.execPath, args: ['/npm/global/5/copilot/index.js'] },
    ],
    ['知らない形', '@echo off\r\ncall something.bat %*\r\n', null],
  ])('%s', async (_, shim, expected) => {
    const { shimTarget } = await load();
    expect(shimTarget(shim, '/npm')).toEqual(expected);
  });
});
