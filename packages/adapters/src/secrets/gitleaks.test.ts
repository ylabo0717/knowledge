import type { Worker } from 'node:worker_threads';
import { afterAll, describe, expect, it } from 'vitest';
import { ManualTimers } from '../testing/manual-timers.js';
import { CachedSecretScanner } from './cached.js';
import { describeSecretScanner } from './contract.js';
import { GitleaksSecretScanner } from './gitleaks.js';

// コミット前の gitleaks が、このテストの値を本物の秘密情報として止めないよう、文字列をつないで作る
const awsKey = ['AKIA', 'Z3MHXQ2RTY7KUBWD'].join('');
const githubToken = ['ghp_', 'k3Jd9QwX2mZp7LrT5vB8nY4cF6hS1aE0uGiO'].join('');
const genericKey = ['f3a9c1e7', 'b2d84a6c', '9e0f1b2c', '3d4e5f60'].join('');

/** 検査の代わりに、本文が BLOCK なら止められるまで返さないスレッド */
const blockingWorker = new URL('../testing/blocking-worker.ts', import.meta.url);

describe('GitleaksSecretScanner', async () => {
  // 時間の上限は鳴らさない（検査の速さに左右されないよう、時間切れは下の別の組で確かめる）
  const scanner = new GitleaksSecretScanner({ timers: new ManualTimers() });
  afterAll(() => scanner.close());
  describeSecretScanner('gitleaks', () => scanner);
  describeSecretScanner('覚えるもの', () => new CachedSecretScanner(scanner));

  const findings = async (text: string) => {
    const scan = await scanner.scan(text, 'u1');
    expect(scan.complete).toBe(true);
    return scan.findings;
  };

  it('ふつうの文章からは何も見つけない', async () => {
    const text = [
      '# 障害対応の手順',
      '',
      'パスワードを忘れたら、社内ポータルの「パスワードの再設定」から変える。',
      'API の鍵は Vault に置き、ノートには書かない。',
      '```ts',
      'const token = process.env.API_TOKEN;',
      '```',
    ].join('\n');
    expect(await findings(text)).toEqual([]);
  });

  it('AWS のアクセスキーと GitHub のトークンを、行と伏せた抜粋と一緒に返す', async () => {
    const text = ['設定のメモ', `aws の鍵: ${awsKey}`, '', `GITHUB_TOKEN=${githubToken}`].join(
      '\n',
    );
    expect(await findings(text)).toEqual([
      {
        ruleId: 'aws-access-token',
        description: expect.any(String),
        line: 2,
        excerpt: 'aws の鍵: AKIA****',
      },
      {
        ruleId: 'github-pat',
        description: expect.any(String),
        line: 4,
        excerpt: 'GITHUB_TOKEN=ghp_****',
      },
    ]);
  });

  it('代入の形で書いた、ばらつきの大きい鍵を見つける', async () => {
    expect(await findings(`api_key = "${genericKey}"`)).toEqual([
      expect.objectContaining({
        ruleId: 'generic-api-key',
        line: 1,
        excerpt: 'api_key = "f3a9****"',
      }),
    ]);
  });

  it('Gitleaks の許可リストに当たるもの（例の値や、ばらつきの小さい値）は見つけない', async () => {
    const text = [
      // AWS の説明書にある例の値
      `aws_access_key_id = ${['AKIA', 'IOSFODNN7EXAMPLE'].join('')}`,
      // ばらつきが小さい
      'api_key = "aaaaaaaaaaaaaaaaaaaaaaaa"',
    ].join('\n');
    expect(await findings(text)).toEqual([]);
  });

  it('1 行に値が 2 つあっても、どの抜粋にも伏せていない値を出さない', async () => {
    const line = `GITHUB_TOKEN=${githubToken} AWS=${awsKey} 再掲 ${githubToken}`;
    const found = await findings(line);
    expect(found.map((f) => f.ruleId).sort()).toEqual([
      'aws-access-token',
      'github-pat',
      'github-pat',
    ]);
    for (const f of found) {
      expect(f.excerpt).toBe('GITHUB_TOKEN=ghp_**** AWS=AKIA**** 再掲 ghp_****');
    }
  });

  it('値の中に別の値が入っていても、外側の値を最後まで伏せる', async () => {
    const cases = [
      [`password=Zq9.${awsKey}.Xm3Lp8Rt2Vb7NwQ4kd`, 'password=Zq9.****'],
      [`api_key=Zq81x${githubToken}Tail9876secretXYZ`, 'api_key=Zq81****'],
      [`AWS_CREDS=${awsKey}=Hq8vT2nLx9Rk4PzW7mYc3JbF6sD1gQ5eA0uNiOtV`, 'AWS_CREDS=AKIA****'],
    ];
    for (const [line, excerpt] of cases) {
      const found = await findings(line ?? '');
      expect(found.length).toBeGreaterThan(0);
      for (const f of found) expect(f.excerpt).toBe(excerpt);
    }
  });

  it('長い行の抜粋を短くするとき、サロゲートペアの間では切らない', async () => {
    // 伏せたあとの値は 8 文字。上限（200）の位置が絵文字のペアの間に来るように 1 文字ずらす
    const [found] = await findings(`${awsKey} ${'😀'.repeat(200)}`);
    expect(found?.excerpt).toBe(`AKIA**** ${'😀'.repeat(95)}`);
  });

  it('複数行にまたがる値（秘密鍵）は、2 行目より後ろの抜粋でも伏せる', async () => {
    const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj';
    const text = [
      ['-----BEGIN', ' PRIVATE KEY-----'].join(''),
      `${body} ${awsKey}`,
      body,
      ['-----END', ' PRIVATE KEY-----'].join(''),
    ].join('\n');
    const found = await findings(text);
    expect(found.map((f) => [f.ruleId, f.line])).toEqual([
      ['private-key', 1],
      ['aws-access-token', 2],
    ]);
    expect(found[1]?.excerpt).toBe('****');
    for (const f of found) expect(f.excerpt).not.toContain('MIIEvQ');
  });
});

describe('GitleaksSecretScanner の時間の上限', () => {
  const setup = () => {
    const timers = new ManualTimers();
    const scanner = new GitleaksSecretScanner({
      timeoutMs: 1000,
      timers,
      workerUrl: blockingWorker,
    });
    return { timers, scanner };
  };

  it('時間の上限までに調べきれなければ調べきれなかったと返し、そのあいだもイベントループを止めない', async () => {
    const { timers, scanner } = setup();
    try {
      let heavyDone = false;
      const heavy = scanner.scan('BLOCK', 'u1').then((r) => {
        heavyDone = true;
        return r;
      });
      await timers.armed();
      // 検査のスレッドが止まっているあいだも、この（API の）スレッドの処理は進む
      await new Promise((resolve) => setImmediate(resolve));
      expect(heavyDone).toBe(false);
      timers.advance(1000);
      expect(await heavy).toEqual({ findings: [], complete: false });
      // 止めたスレッドは作り直し、次の検査はふつうに調べきる
      expect(await scanner.scan('ふつうの文章', 'u1')).toEqual({ findings: [], complete: true });
    } finally {
      await scanner.close();
    }
  });

  it('前の検査を待つ時間も上限に含め、待つうちに上限を過ぎた検査は調べずに調べきれなかったと返す', async () => {
    const { timers, scanner } = setup();
    try {
      const scans = [
        scanner.scan('BLOCK', 'u1'),
        scanner.scan('BLOCK', 'u1'),
        scanner.scan('ふつうの文章', 'u1'),
      ];
      await timers.armed();
      timers.advance(1000);
      expect(await Promise.all(scans)).toEqual([
        { findings: [], complete: false },
        { findings: [], complete: false },
        { findings: [], complete: false },
      ]);
    } finally {
      await scanner.close();
    }
  });

  it('上限の残りがあるうちに順番が来た検査は、残りの時間で調べる', async () => {
    const { timers, scanner } = setup();
    try {
      const heavy = scanner.scan('BLOCK', 'u1');
      await timers.armed();
      timers.advance(600);
      const light = scanner.scan('ふつうの文章', 'u1');
      timers.advance(400);
      expect(await heavy).toEqual({ findings: [], complete: false });
      // 頼んだのは 600 ミリ秒の時点なので、上限まで 600 ミリ秒残っている
      expect(await light).toEqual({ findings: [], complete: true });
    } finally {
      await scanner.close();
    }
  });

  it('1 人が終わらない検査をいくつ頼んでも、ほかの人の検査は待たずに調べきる', async () => {
    const { timers, scanner } = setup();
    try {
      const heavy = Array.from({ length: 6 }, () => scanner.scan('BLOCK', 'u1'));
      await timers.armed();
      expect(await scanner.scan('ふつうの文章', 'u2')).toEqual({ findings: [], complete: true });
      timers.advance(1000);
      expect(await Promise.all(heavy)).toEqual(Array(6).fill({ findings: [], complete: false }));
    } finally {
      await scanner.close();
    }
  });

  it('close は、検査中のスレッドも止め、そのあとの時間切れや順番待ちでも作り直さない', async () => {
    const { timers, scanner } = setup();
    let started = 0;
    let exited = Promise.resolve();
    const onWorker = (worker: Worker) => {
      started++;
      exited = new Promise((resolve) => worker.once('exit', () => resolve()));
    };
    process.on('worker', onWorker);
    const running = scanner.scan('BLOCK', 'u1');
    await timers.armed();
    timers.advance(600);
    const waiting = scanner.scan('ふつうの文章', 'u1');
    await scanner.close();
    await exited;
    timers.advance(400);
    expect(await Promise.all([running, waiting])).toEqual(
      Array(2).fill({ findings: [], complete: false }),
    );
    // worker のイベントは次の周で届く
    await new Promise((resolve) => setImmediate(resolve));
    process.off('worker', onWorker);
    expect(started).toBe(1);
  });
});
